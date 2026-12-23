// /ops — read-only observability pages for the team and the markers (PA#5 criterion 3).
// Protected by HTTP Basic auth with OPS_USER / OPS_PASSWORD (set in deploy/api.env; ACCESS.md gives the
// markers a read-only pair). Without OPS_PASSWORD the whole /ops tree answers 404.
//
//   GET /ops                         dashboard (ops/index.html + ops/ops.js)
//   GET /ops/api/metrics?minutes=15  request rate and errors, queue, judge time, model calls, unsure, spend, SLO
//   GET /ops/api/logs?submission=ID | trace=ID | level=error   log lines, newest last
//   GET /ops/api/trace?submission=ID | trace=ID                the spans of one trace
//   GET /ops/api/alerts              alert history
//   GET /ops/api/labs/{labId}        one lab: submissions, model calls, spend against its cap (the load test reads it)
import { timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { RULE, SLO, sloWindow } from './alerts.ts';
import { sendProblem } from './problem.ts';
import { VERSION } from './version.ts';

const OPS_STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'ops');
const DEFAULT_LAB_CAP = Number(process.env.LAB_COST_CAP_USD || 0.5);

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] ?? null;
}

export function opsRouter(db: DatabaseSync) {
  const router = Router();

  function basic(req: Request, res: Response, next: NextFunction) {
    const user = process.env.OPS_USER || 'ops';
    const pass = process.env.OPS_PASSWORD;
    if (!pass) return sendProblem(res, 'not-found', `No endpoint for ${req.method} ${req.path}`);
    const m = /^Basic (\S+)$/.exec(req.get('authorization') ?? '');
    const [u, p] = m
      ? Buffer.from(m[1] as string, 'base64')
          .toString('utf8')
          .split(/:(.*)/s)
      : [];
    if (!u || p === undefined || !same(u, user) || !same(p, pass)) {
      res.set('WWW-Authenticate', 'Basic realm="LeeTKOB ops", charset="UTF-8"');
      return sendProblem(res, 'unauthenticated', 'Sign in with the read-only ops account.');
    }
    res.set('Cache-Control', 'no-store');
    next();
  }

  function metrics(req: Request, res: Response) {
    const minutes = Math.min(24 * 60, Math.max(1, Number(req.query.minutes) || 15));
    const now = Date.now();
    const fromMs = now - minutes * 60_000;
    const fromIso = new Date(fromMs).toISOString();

    const http = db
      .prepare(
        "SELECT start_ms, duration_ms, attrs_json FROM obs_spans WHERE name = 'http' AND start_ms >= ?",
      )
      .all(fromMs)
      .map((r) => ({
        start: Number(r.start_ms),
        ms: Number(r.duration_ms),
        status: Number(JSON.parse(String(r.attrs_json)).status),
      }));
    const spanDurations = (name: string) =>
      db
        .prepare('SELECT duration_ms, attrs_json, status FROM obs_spans WHERE name = ? AND start_ms >= ?')
        .all(name, fromMs)
        .map((r) => ({
          ms: Number(r.duration_ms),
          attrs: JSON.parse(String(r.attrs_json)) as Record<string, unknown>,
          status: String(r.status),
        }));
    const judge = spanDurations('judge.sandbox');
    const model = spanDurations('checker.model');
    const e2e = db
      .prepare(
        `SELECT s.submitted_at, j.judged_at FROM submissions s JOIN judge_results j ON j.submission_id = s.id
          WHERE s.submitted_at >= ?`,
      )
      .all(fromIso)
      .map((r) => Date.parse(String(r.judged_at)) - Date.parse(String(r.submitted_at)));

    const queue = db
      .prepare(
        `SELECT SUM(status = 'queued') AS queued, SUM(status = 'running') AS running,
                MIN(CASE WHEN status = 'queued' THEN created_at END) AS oldest
           FROM jobs`,
      )
      .get() as { queued: number | null; running: number | null; oldest: string | null };

    const verdicts = db
      .prepare(
        `SELECT verdict, unsure_reason, COUNT(*) AS n FROM constraint_verdicts WHERE created_at >= ? GROUP BY verdict, unsure_reason`,
      )
      .all(fromIso) as { verdict: string; unsure_reason: string | null; n: number }[];
    const vTotal = verdicts.reduce((s, v) => s + Number(v.n), 0);
    const vUnsure = verdicts.filter((v) => v.verdict === 'unsure').reduce((s, v) => s + Number(v.n), 0);
    const unsureReasons: Record<string, number> = {};
    for (const v of verdicts)
      if (v.verdict === 'unsure') unsureReasons[v.unsure_reason ?? 'unknown'] = Number(v.n);

    const labs = db
      .prepare('SELECT id, title, spent_usd, cost_cap_usd FROM labs ORDER BY id DESC LIMIT 20')
      .all()
      .map((l) => ({
        labId: Number(l.id),
        title: String(l.title),
        spentUsd: Number(l.spent_usd),
        capUsd: l.cost_cap_usd === null ? DEFAULT_LAB_CAP : Number(l.cost_cap_usd),
      }));
    const totalSpent = (
      db.prepare('SELECT COALESCE(SUM(spent_usd), 0) AS s FROM labs').get() as { s: number }
    ).s;

    // One point per minute: requests, 5xx, submissions, judge results, queue depth at the end of the minute.
    const bucket = (ms: number) => Math.floor((ms - fromMs) / 60_000);
    const series = Array.from({ length: minutes }, (_, i) => ({
      t: new Date(fromMs + (i + 1) * 60_000).toISOString(),
      requests: 0,
      errors5xx: 0,
      submitted: 0,
      judged: 0,
      queueDepth: 0,
    }));
    for (const h of http) {
      const p = series[bucket(h.start)];
      if (p) {
        p.requests++;
        if (h.status >= 500) p.errors5xx++;
      }
    }
    const jobs = db
      .prepare('SELECT created_at, finished_at FROM jobs WHERE finished_at IS NULL OR finished_at >= ?')
      .all(fromIso)
      .map((j) => ({
        c: Date.parse(String(j.created_at)),
        f: j.finished_at ? Date.parse(String(j.finished_at)) : Infinity,
      }));
    for (const [i, p] of series.entries()) {
      const end = fromMs + (i + 1) * 60_000;
      p.queueDepth = jobs.filter((j) => j.c <= end && j.f > end).length;
    }
    for (const r of db
      .prepare(
        'SELECT s.submitted_at, j.judged_at FROM submissions s LEFT JOIN judge_results j ON j.submission_id = s.id WHERE s.submitted_at >= ? OR j.judged_at >= ?',
      )
      .all(fromIso, fromIso)) {
      const sp = series[bucket(Date.parse(String(r.submitted_at)))];
      if (sp) sp.submitted++;
      if (r.judged_at) {
        const jp = series[bucket(Date.parse(String(r.judged_at)))];
        if (jp) jp.judged++;
      }
    }

    const slo = (ms: number) => {
      const w = sloWindow(db, ms, now);
      return { windowMinutes: ms / 60_000, eligible: w.eligible, good: w.good, ratio: w.ratio };
    };
    const lastAlert = db
      .prepare('SELECT state, at, detail FROM obs_alerts WHERE rule = ? ORDER BY id DESC LIMIT 1')
      .get(RULE) as { state: string; at: string; detail: string } | undefined;

    res.json({
      generatedAt: new Date(now).toISOString(),
      version: VERSION,
      windowMinutes: minutes,
      http: {
        requests: http.length,
        perMinute: Math.round((http.length / minutes) * 10) / 10,
        errors5xx: http.filter((h) => h.status >= 500).length,
        errors4xx: http.filter((h) => h.status >= 400 && h.status < 500).length,
        p95Ms: percentile(
          http.map((h) => h.ms),
          95,
        ),
      },
      queue: {
        depth: Number(queue.queued ?? 0) + Number(queue.running ?? 0),
        queued: Number(queue.queued ?? 0),
        running: Number(queue.running ?? 0),
        oldestQueuedAgeSec: queue.oldest ? Math.round((now - Date.parse(queue.oldest)) / 1000) : 0,
      },
      judge: {
        count: judge.length,
        p50Ms: percentile(
          judge.map((j) => j.ms),
          50,
        ),
        p95Ms: percentile(
          judge.map((j) => j.ms),
          95,
        ),
      },
      submitToResult: { count: e2e.length, p50Ms: percentile(e2e, 50), p95Ms: percentile(e2e, 95) },
      model: {
        calls: model.filter((m) => m.attrs.outcome !== 'cost-cap').length,
        ok: model.filter((m) => m.attrs.outcome === 'ok').length,
        errors: model.filter((m) => m.attrs.outcome === 'error').length,
        timeouts: model.filter((m) => m.attrs.outcome === 'timeout').length,
        skippedByCostCap: model.filter((m) => m.attrs.outcome === 'cost-cap').length,
        p50Ms: percentile(
          model.filter((m) => m.attrs.outcome === 'ok').map((m) => m.ms),
          50,
        ),
        p95Ms: percentile(
          model.filter((m) => m.attrs.outcome === 'ok').map((m) => m.ms),
          95,
        ),
        costUsd: Math.round(model.reduce((s, m) => s + Number(m.attrs.costUsd ?? 0), 0) * 1e6) / 1e6,
      },
      verdicts: {
        total: vTotal,
        unsure: vUnsure,
        unsureShare: vTotal ? vUnsure / vTotal : null,
        unsureReasons,
      },
      spend: {
        totalSpentUsd: Math.round(Number(totalSpent) * 1e6) / 1e6,
        monthlyCapUsd: process.env.LLM_MONTHLY_CAP_USD ? Number(process.env.LLM_MONTHLY_CAP_USD) : null,
        labs,
      },
      slo: {
        objective: '95% of submissions get a judge result within 60 seconds',
        windows: [slo(SLO.windowMs), slo(60 * 60_000), slo(24 * 60 * 60_000)],
        alert: {
          rule: RULE,
          state: lastAlert?.state === 'firing' ? 'firing' : 'ok',
          last: lastAlert ?? null,
        },
      },
      series,
    });
  }

  function logs(req: Request, res: Response) {
    const limit = Math.min(2000, Math.max(1, Number(req.query.limit) || 500));
    const sub = /^\d+$/.test(String(req.query.submission ?? '')) ? Number(req.query.submission) : null;
    const trace = /^[0-9a-f]{32}$/.test(String(req.query.trace ?? '')) ? String(req.query.trace) : null;
    const level = ['debug', 'info', 'warn', 'error'].includes(String(req.query.level))
      ? String(req.query.level)
      : null;
    let rows;
    if (sub !== null) {
      // Every line with this submission id, and every line of its trace (the HTTP request that created it).
      const traceOf = db.prepare('SELECT trace_id FROM jobs WHERE submission_id = ?').get(sub) as
        { trace_id: string | null } | undefined;
      rows = db
        .prepare(
          'SELECT * FROM obs_logs WHERE submission_id = ? OR (trace_id IS NOT NULL AND trace_id = ?) ORDER BY id LIMIT ?',
        )
        .all(sub, traceOf?.trace_id ?? '', limit);
    } else if (trace) {
      rows = db.prepare('SELECT * FROM obs_logs WHERE trace_id = ? ORDER BY id LIMIT ?').all(trace, limit);
    } else if (level) {
      rows = db
        .prepare(
          'SELECT * FROM (SELECT * FROM obs_logs WHERE level = ? ORDER BY id DESC LIMIT ?) ORDER BY id',
        )
        .all(level, limit);
    } else {
      rows = db
        .prepare('SELECT * FROM (SELECT * FROM obs_logs ORDER BY id DESC LIMIT ?) ORDER BY id')
        .all(limit);
    }
    res.json({
      logs: rows.map((r) => ({
        time: r.time,
        level: r.level,
        service: r.service,
        msg: r.msg,
        traceId: r.trace_id ?? null,
        submissionId: r.submission_id ?? null,
        ...(JSON.parse(String(r.fields_json)) as Record<string, unknown>),
      })),
    });
  }

  function trace(req: Request, res: Response) {
    let traceId = /^[0-9a-f]{32}$/.test(String(req.query.trace ?? '')) ? String(req.query.trace) : null;
    if (!traceId && /^\d+$/.test(String(req.query.submission ?? ''))) {
      const row = db
        .prepare('SELECT trace_id FROM jobs WHERE submission_id = ?')
        .get(Number(req.query.submission)) as { trace_id: string | null } | undefined;
      traceId = row?.trace_id ?? null;
    }
    if (!traceId) return sendProblem(res, 'not-found', 'No trace for that submission or trace id.');
    const spans = db
      .prepare('SELECT * FROM obs_spans WHERE trace_id = ? ORDER BY start_ms, id')
      .all(traceId)
      .map((s) => ({
        spanId: s.span_id,
        parentId: s.parent_id ?? null,
        name: s.name,
        service: s.service,
        start: new Date(Number(s.start_ms)).toISOString(),
        startMs: Number(s.start_ms),
        durationMs: Number(s.duration_ms),
        status: s.status,
        submissionId: s.submission_id ?? null,
        attrs: JSON.parse(String(s.attrs_json)) as unknown,
      }));
    res.json({ traceId, spans });
  }

  function alerts(_req: Request, res: Response) {
    res.json({
      rule: RULE,
      objective: '95% of submissions get a judge result within 60 seconds',
      condition:
        'over the last 15 minutes, fewer than 95% of at least 5 eligible submissions judged within 60 s',
      webhookConfigured: Boolean(process.env.ALERT_WEBHOOK_URL),
      history: db.prepare('SELECT * FROM obs_alerts ORDER BY id DESC LIMIT 100').all(),
    });
  }

  function lab(req: Request, res: Response) {
    const id = /^[1-9]\d{0,15}$/.test(String(req.params.labId)) ? Number(req.params.labId) : null;
    const row = id
      ? (db.prepare('SELECT id, title, spent_usd, cost_cap_usd FROM labs WHERE id = ?').get(id) as
          { id: number; title: string; spent_usd: number; cost_cap_usd: number | null } | undefined)
      : undefined;
    if (!row) return sendProblem(res, 'not-found', `Lab ${req.params.labId} does not exist.`);
    const model = db
      .prepare(
        `SELECT sp.attrs_json FROM obs_spans sp JOIN submissions s ON s.id = sp.submission_id
          WHERE sp.name = 'checker.model' AND s.lab_id = ?`,
      )
      .all(row.id)
      .map((r) => JSON.parse(String(r.attrs_json)) as Record<string, unknown>);
    const subs = db
      .prepare('SELECT status, COUNT(*) AS n FROM submissions WHERE lab_id = ? GROUP BY status')
      .all(row.id) as { status: string; n: number }[];
    const reachedModel = db
      .prepare(
        `SELECT COUNT(DISTINCT sp.submission_id) AS n FROM obs_spans sp JOIN submissions s ON s.id = sp.submission_id
          WHERE sp.name = 'checker.model' AND s.lab_id = ? AND sp.attrs_json NOT LIKE '%"outcome":"cost-cap"%'`,
      )
      .get(row.id) as { n: number };
    const unsure = db
      .prepare(
        `SELECT COUNT(*) AS n, SUM(v.verdict = 'unsure') AS u FROM constraint_verdicts v JOIN submissions s ON s.id = v.submission_id WHERE s.lab_id = ?`,
      )
      .get(row.id) as { n: number; u: number | null };
    res.json({
      labId: Number(row.id),
      title: row.title,
      submissionsByStatus: Object.fromEntries(subs.map((s) => [s.status, Number(s.n)])),
      submissionsReachedModel: Number(reachedModel.n),
      modelCalls: model.filter((m) => m.outcome !== 'cost-cap').length,
      modelCallsByOutcome: model.reduce<Record<string, number>>((acc, m) => {
        const k = String(m.outcome);
        acc[k] = (acc[k] ?? 0) + 1;
        return acc;
      }, {}),
      spentUsd: Number(row.spent_usd),
      capUsd: row.cost_cap_usd === null ? DEFAULT_LAB_CAP : Number(row.cost_cap_usd),
      verdicts: Number(unsure.n),
      unsure: Number(unsure.u ?? 0),
    });
  }

  router.use('/ops', basic);
  router.get('/ops/api/metrics', metrics);
  router.get('/ops/api/logs', logs);
  router.get('/ops/api/trace', trace);
  router.get('/ops/api/alerts', alerts);
  router.get('/ops/api/labs/:labId', lab);
  router.use('/ops', express.static(OPS_STATIC, { index: 'index.html' }));
  return router;
}
