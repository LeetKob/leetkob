// The worker: a process of its own (`npm run worker`), separate from the API. It claims jobs from the
// queue, judges each submission in the sandbox, and reviews the constraints of an Accepted submission
// that is still its student's latest (FAQ-02). docs/decisions/pa3-architecture.md §1, §2, §9.
//
// Exactly once: results are written with INSERT … ON CONFLICT DO NOTHING on keys that allow one result
// per submission (and one verdict per constraint), and a stored judge result is reused, not re-judged.
//
//   npm run worker                       MODEL_OFF=1 → hard rules only; otherwise LLM_API_KEY is required
//   Environment: DATABASE_PATH, MODEL_OFF, LLM_API_KEY, LLM_MODEL, LLM_TIMEOUT_MS, CALLS_LOG
import { AsyncLocalStorage } from 'node:async_hooks';
import { hostname } from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { appendCall, costUsd, DEFAULT_MODEL } from './checker/call-log.ts';
import { createGeminiClient } from './checker/gemini.ts';
import { createReview } from './checker/review.ts';
import { createSemanticReview } from './checker/semantic.ts';
import { openDb } from './db.ts';
import { evaluateAlerts } from './alerts.ts';
import { initObs, log, newSpanId, newTraceId, recordSpan, withSpan, type TraceCtx } from './obs.ts';
import { claimJob, finishJob, noteFailure, type Job } from './queue.ts';
import { judge as sandboxJudge } from './sandbox/runner.ts';
import type { JudgeFn, ReviewBudget, ReviewFn } from './types.ts';

export const DEFAULT_LAB_COST_CAP_USD = 0.5;

/** Which submission a model call belongs to, per async context: correct with WORKER_CONCURRENCY > 1. */
const reviewContext = new AsyncLocalStorage<{ submissionId: number; ctx: TraceCtx; labId: number }>();

export interface WorkerDeps {
  judge: JudgeFn;
  review: ReviewFn;
  modelOff: boolean;
  labCostCapUsd?: number;
  /** Told which submission is about to be reviewed, and under which span (for the call log and the trace). */
  reviewing?: (submissionId: number, ctx?: TraceCtx, labId?: number) => void;
}

interface SubmissionRow {
  id: number;
  lab_id: number;
  student_id: number;
  code: string;
  status: string;
  statement: string;
  cpu_ms: number;
  memory_mb: number;
  cost_cap_usd: number | null;
}

export async function processJob(
  db: DatabaseSync,
  job: Job,
  deps: WorkerDeps,
  trace: TraceCtx = { traceId: newTraceId(), spanId: newSpanId() },
): Promise<void> {
  const sub = db
    .prepare(
      `SELECT s.id, s.lab_id, s.student_id, s.code, s.status, l.statement, l.cpu_ms, l.memory_mb, l.cost_cap_usd
         FROM submissions s JOIN labs l ON l.id = s.lab_id WHERE s.id = ?`,
    )
    .get(job.submissionId) as SubmissionRow | undefined;
  if (!sub) {
    finishJob(db, job.id);
    return;
  }
  if (sub.status === 'queued')
    db.prepare("UPDATE submissions SET status = 'judging' WHERE id = ?").run(sub.id);

  // 1. Judge, unless an earlier attempt already stored the result.
  const storedResult = () =>
    db.prepare('SELECT status FROM judge_results WHERE submission_id = ?').get(sub.id) as
      { status: string } | undefined;
  let result = storedResult();
  if (!result) {
    const tests = db
      .prepare('SELECT input, expected_output FROM lab_tests WHERE lab_id = ? ORDER BY idx')
      .all(sub.lab_id)
      .map((t) => ({ input: String(t.input), expected: String(t.expected_output) }));
    const judged = await withSpan('judge.sandbox', trace, sub.id, async (_ctx, attrs) => {
      const r = await deps.judge({
        jobId: `s${sub.id}-a${job.attempt}`,
        source: sub.code,
        tests,
        cpuMs: Number(sub.cpu_ms),
        memoryMb: Number(sub.memory_mb),
      });
      Object.assign(attrs, { status: r.status, tests: tests.length, attempt: job.attempt });
      return r;
    });
    log('info', 'judged', {
      traceId: trace.traceId,
      submissionId: sub.id,
      status: judged.status,
      attempt: job.attempt,
    });
    db.prepare(
      `INSERT INTO judge_results (submission_id, status, compile_stderr, tests_json, judged_at)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT (submission_id) DO NOTHING`,
    ).run(
      sub.id,
      judged.status,
      judged.compileStderr ?? null,
      JSON.stringify(judged.tests),
      new Date().toISOString(),
    );
    result = storedResult();
  }
  db.prepare('UPDATE submissions SET status = ? WHERE id = ?').run(result?.status ?? 'system_error', sub.id);

  // 2. Review the constraints: only an Accepted submission that is still the student's latest.
  const constraints = db
    .prepare('SELECT constraint_id, text FROM lab_constraints WHERE lab_id = ? ORDER BY position')
    .all(sub.lab_id)
    .map((c) => ({ id: String(c.constraint_id), text: String(c.text) }));
  const superseded = db
    .prepare('SELECT 1 FROM submissions WHERE lab_id = ? AND student_id = ? AND id > ? LIMIT 1')
    .get(sub.lab_id, sub.student_id, sub.id);
  const alreadyReviewed = db
    .prepare('SELECT 1 FROM constraint_verdicts WHERE submission_id = ? LIMIT 1')
    .get(sub.id);
  if (result?.status === 'accepted' && constraints.length > 0 && !superseded && !alreadyReviewed) {
    const reviewCtx = { traceId: trace.traceId, spanId: newSpanId() };
    const reviewStart = Date.now();
    deps.reviewing?.(sub.id, reviewCtx, sub.lab_id);
    const capUsd = sub.cost_cap_usd ?? deps.labCostCapUsd ?? DEFAULT_LAB_COST_CAP_USD;
    const budget: ReviewBudget = {
      canSpend: () => {
        const row = db.prepare('SELECT spent_usd FROM labs WHERE id = ?').get(sub.lab_id) as {
          spent_usd: number;
        };
        return Number(row.spent_usd) < capUsd;
      },
      recordSpend: (usd) => {
        db.prepare('UPDATE labs SET spent_usd = spent_usd + ? WHERE id = ?').run(usd, sub.lab_id);
      },
    };
    const verdicts = await reviewContext.run(
      { submissionId: sub.id, ctx: reviewCtx, labId: sub.lab_id },
      () =>
        deps.review(
          { statement: sub.statement, constraints, source: sub.code },
          {
            modelOff: deps.modelOff,
            budget,
            observe: {
              hardRules: (h) =>
                recordSpan({
                  traceId: trace.traceId,
                  parentId: reviewCtx.spanId,
                  name: 'checker.hard-rules',
                  startMs: h.startMs,
                  durationMs: h.durationMs,
                  submissionId: sub.id,
                  attrs: { decided: h.decided, forModel: h.forModel },
                }),
            },
          },
        ),
    );
    recordSpan({
      ...reviewCtx,
      parentId: trace.spanId,
      name: 'checker.review',
      startMs: reviewStart,
      durationMs: Date.now() - reviewStart,
      submissionId: sub.id,
      attrs: {
        constraints: constraints.length,
        verdicts: Object.fromEntries(verdicts.map((v) => [v.constraint, v.verdict])),
        modelOff: deps.modelOff,
      },
    });
    const insert = db.prepare(
      `INSERT INTO constraint_verdicts
         (submission_id, constraint_id, verdict, evidence_json, source, unsure_reason, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (submission_id, constraint_id) DO NOTHING`,
    );
    const at = new Date().toISOString();
    const storeStart = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const v of verdicts) {
        insert.run(
          sub.id,
          v.constraint,
          v.verdict,
          JSON.stringify(v.evidence),
          v.source,
          v.unsureReason ?? null,
          v.reason ?? null,
          at,
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    recordSpan({
      traceId: trace.traceId,
      parentId: trace.spanId,
      name: 'db.store-verdicts',
      startMs: storeStart,
      durationMs: Date.now() - storeStart,
      submissionId: sub.id,
      attrs: { verdicts: verdicts.length },
    });
    log('info', 'verdicts stored', {
      traceId: trace.traceId,
      submissionId: sub.id,
      verdicts: verdicts
        .map((v) => `${v.constraint}:${v.verdict}${v.unsureReason ? `(${v.unsureReason})` : ''}`)
        .join(','),
    });
  }
  finishJob(db, job.id);
}

/** Claims and processes one job. Returns false when there was nothing to do. */
export async function runOnce(db: DatabaseSync, deps: WorkerDeps, worker: string): Promise<boolean> {
  const job = claimJob(db, worker);
  if (!job) return false;
  const claimedAt = Date.now();
  const trace: TraceCtx = { traceId: job.traceId ?? newTraceId(), spanId: newSpanId() };
  if (job.createdAt) {
    const created = Date.parse(job.createdAt);
    recordSpan({
      traceId: trace.traceId,
      parentId: trace.spanId,
      name: 'queue.wait',
      startMs: created,
      durationMs: claimedAt - created,
      submissionId: job.submissionId,
      attrs: { jobId: job.id, attempt: job.attempt },
    });
  }
  log('info', 'job claimed', {
    traceId: trace.traceId,
    submissionId: job.submissionId,
    jobId: job.id,
    attempt: job.attempt,
    worker,
    queueWaitMs: job.createdAt ? claimedAt - Date.parse(job.createdAt) : null,
  });
  let status: 'ok' | 'error' = 'ok';
  try {
    await processJob(db, job, deps, trace);
  } catch (err) {
    status = 'error';
    // The job stays claimed until its lease runs out; then a worker tries again (up to MAX_ATTEMPTS).
    noteFailure(db, job.id, 'the attempt failed; it will be retried');
    log('error', 'job attempt failed', {
      traceId: trace.traceId,
      submissionId: job.submissionId,
      jobId: job.id,
      attempt: job.attempt,
      error: (err as Error)?.name ?? 'Error',
      detail: String((err as Error)?.message ?? '').slice(0, 200),
    });
  }
  recordSpan({
    ...trace,
    name: 'worker.job',
    startMs: claimedAt,
    durationMs: Date.now() - claimedAt,
    status,
    submissionId: job.submissionId,
    attrs: { jobId: job.id, attempt: job.attempt, worker },
  });
  return true;
}

function depsFromEnv(env: NodeJS.ProcessEnv): WorkerDeps {
  const modelOff = env.MODEL_OFF === '1';
  const labCostCapUsd =
    env.LAB_COST_CAP_USD !== undefined && env.LAB_COST_CAP_USD !== ''
      ? Number(env.LAB_COST_CAP_USD)
      : DEFAULT_LAB_COST_CAP_USD;
  if (modelOff) return { judge: sandboxJudge, review: createReview(), modelOff, labCostCapUsd };
  if (!env.LLM_API_KEY) throw new Error('LLM_API_KEY is not set: set it, or run the worker with MODEL_OFF=1');
  const timeoutMs = Number(env.LLM_TIMEOUT_MS) || 60_000;
  const callsLog = env.CALLS_LOG || 'data/calls.jsonl';
  let current = 0; // fallback when a call happens outside reviewContext (it never does in processJob)
  const review = createReview(
    createSemanticReview({
      client: createGeminiClient({
        apiKey: env.LLM_API_KEY,
        model: env.LLM_MODEL || DEFAULT_MODEL,
        timeoutMs,
      }),
      timeoutMs,
      onCall: (entry) => {
        const store = reviewContext.getStore();
        const submissionId = store?.submissionId ?? current;
        const currentCtx = store?.ctx;
        const currentLab = store?.labId;
        appendCall(callsLog, { submission: `submission ${submissionId}`, ...entry });
        const usd = costUsd(entry.promptTokens ?? 0, entry.outputTokens ?? 0);
        if (currentCtx) {
          recordSpan({
            traceId: currentCtx.traceId,
            parentId: currentCtx.spanId,
            name: 'checker.model',
            startMs: Date.now() - entry.ms,
            durationMs: entry.ms,
            status: entry.outcome === 'ok' || entry.outcome === 'cost-cap' ? 'ok' : 'error',
            submissionId,
            attrs: {
              labId: currentLab,
              outcome: entry.outcome,
              model: entry.model ?? env.LLM_MODEL ?? DEFAULT_MODEL,
              promptTokens: entry.promptTokens ?? 0,
              outputTokens: entry.outputTokens ?? 0,
              costUsd: usd,
              requestId: entry.requestId,
              retries: entry.retries ?? 0,
            },
          });
        }
        log(entry.outcome === 'ok' || entry.outcome === 'cost-cap' ? 'info' : 'warn', 'model call', {
          traceId: currentCtx?.traceId,
          submissionId,
          outcome: entry.outcome,
          model: entry.model ?? env.LLM_MODEL ?? DEFAULT_MODEL,
          ms: entry.ms,
          promptTokens: entry.promptTokens ?? 0,
          outputTokens: entry.outputTokens ?? 0,
          costUsd: usd,
          retries: entry.retries ?? 0,
          error: entry.error ? entry.error.slice(0, 120) : undefined,
        });
      },
    }),
  );
  return {
    judge: sandboxJudge,
    review,
    modelOff,
    labCostCapUsd,
    reviewing: (id) => {
      current = id;
    },
  };
}

async function main() {
  const deps = depsFromEnv(process.env);
  const db = openDb();
  initObs(db, 'worker');
  const name = `${hostname()}:${process.pid}`;
  let stopping = false;
  const stop = () => {
    stopping = true; // finish the job in hand, then exit
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  // WORKER_CONCURRENCY loops share this process and its database connection. claimJob is one
  // statement, and no transaction in processJob spans an await, so two loops never get the same job.
  const concurrency = Math.min(4, Math.max(1, Number(process.env.WORKER_CONCURRENCY) || 1));
  log('info', 'worker started', { worker: name, modelOff: deps.modelOff, concurrency });
  let nextAlertCheck = 0;
  const loop = async (slot: number) => {
    while (!stopping) {
      if (slot === 0 && Date.now() >= nextAlertCheck) {
        nextAlertCheck = Date.now() + 30_000; // the SLO alert is evaluated every 30 s (src/alerts.ts)
        await evaluateAlerts(db).catch((err: unknown) =>
          log('error', 'alert evaluation failed', { error: (err as Error).name }),
        );
      }
      const worked = await runOnce(db, deps, `${name}#${slot}`);
      if (!worked && !stopping) await new Promise((r) => setTimeout(r, 500));
    }
  };
  await Promise.all(Array.from({ length: concurrency }, (_, i) => loop(i)));
  db.close();
  log('info', 'worker stopped', { worker: name });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error((err as Error).message);
    process.exitCode = 1;
  });
}
