// Observability (PA#5 criterion 3): structured logs, trace spans and alerts, kept in the same SQLite
// database as everything else so that the /ops pages (src/ops.ts) can read them without another service.
//
// Every log line is JSON on stdout (journald keeps it) and a row in obs_logs, with level, time, service,
// the submission id and the trace id. What never goes into a log: source code, prompts, names, student
// ids, passwords, tokens or the model API key. log() drops any field whose name says it might be one.
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type Level = 'debug' | 'info' | 'warn' | 'error';

export interface TraceCtx {
  traceId: string;
  spanId: string;
}

const FORBIDDEN_FIELD =
  /^(code|source|prompt|messages|name|username|student|studentId|password|token|apiKey|key|secret|authorization)$/i;

let db: DatabaseSync | null = null;
let service = 'leetkob';

export function initObs(database: DatabaseSync, serviceName: string): void {
  db = database;
  service = serviceName;
  // Keep a week: the marking window is seven days.
  const cutoff = Date.now() - 8 * 24 * 3600 * 1000;
  db.prepare('DELETE FROM obs_logs WHERE time < ?').run(new Date(cutoff).toISOString());
  db.prepare('DELETE FROM obs_spans WHERE start_ms < ?').run(cutoff);
}

export const newTraceId = () => randomBytes(16).toString('hex');
export const newSpanId = () => randomBytes(8).toString('hex');

export interface LogFields {
  submissionId?: number | null;
  traceId?: string | null;
  [k: string]: unknown;
}

export function log(level: Level, msg: string, fields: LogFields = {}): void {
  const { submissionId, traceId, ...rest } = fields;
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) if (!FORBIDDEN_FIELD.test(k)) safe[k] = v;
  const time = new Date().toISOString();
  const line = {
    time,
    level,
    service,
    msg,
    ...(submissionId != null ? { submissionId } : {}),
    ...(traceId ? { traceId } : {}),
    ...safe,
  };
  const text = JSON.stringify(line);
  if (level === 'error' || level === 'warn') process.stderr.write(text + '\n');
  else process.stdout.write(text + '\n');
  if (!db) return;
  try {
    db.prepare(
      `INSERT INTO obs_logs (time, level, service, msg, trace_id, submission_id, fields_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(time, level, service, msg, traceId ?? null, submissionId ?? null, JSON.stringify(safe));
  } catch {
    // A full or locked disk must not take the request down with it: stdout still has the line.
  }
}

export interface SpanRecord {
  traceId: string;
  spanId?: string;
  parentId?: string | null;
  name: string;
  startMs: number;
  durationMs: number;
  status?: 'ok' | 'error';
  submissionId?: number | null;
  attrs?: Record<string, unknown>;
}

export function recordSpan(s: SpanRecord): string {
  const spanId = s.spanId ?? newSpanId();
  if (!db) return spanId;
  try {
    db.prepare(
      `INSERT INTO obs_spans (trace_id, span_id, parent_id, name, service, start_ms, duration_ms, status, submission_id, attrs_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      s.traceId,
      spanId,
      s.parentId ?? null,
      s.name,
      service,
      Math.round(s.startMs),
      Math.max(0, Math.round(s.durationMs)),
      s.status ?? 'ok',
      s.submissionId ?? null,
      JSON.stringify(s.attrs ?? {}),
    );
  } catch {
    // as for log()
  }
  return spanId;
}

/** Runs fn inside a span; the span records how long fn took and whether it threw. */
export async function withSpan<T>(
  name: string,
  parent: TraceCtx,
  submissionId: number | null,
  fn: (ctx: TraceCtx, attrs: Record<string, unknown>) => Promise<T> | T,
): Promise<T> {
  const ctx = { traceId: parent.traceId, spanId: newSpanId() };
  const attrs: Record<string, unknown> = {};
  const start = Date.now();
  try {
    const out = await fn(ctx, attrs);
    recordSpan({
      ...ctx,
      parentId: parent.spanId,
      name,
      startMs: start,
      durationMs: Date.now() - start,
      submissionId,
      attrs,
    });
    return out;
  } catch (err) {
    recordSpan({
      ...ctx,
      parentId: parent.spanId,
      name,
      startMs: start,
      durationMs: Date.now() - start,
      status: 'error',
      submissionId,
      attrs: { ...attrs, error: (err as Error).name },
    });
    throw err;
  }
}
