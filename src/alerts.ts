// The SLO and the alert that watches it (PA#5 criterion 3).
//
// SLO: 95% of submissions get a judge result within 60 seconds of being submitted.
// Alert `judge-slo`: over the last 15 minutes, among submissions that are judged or have waited at least
// 60 s, fewer than 95% got their result within 60 s (at least 5 such submissions). It fires once when the
// condition starts and resolves once when it ends; each change is a row in obs_alerts, a log line at
// level error/info, and a POST to ALERT_WEBHOOK_URL when that is set (ntfy.sh, Discord or Slack).
import type { DatabaseSync } from 'node:sqlite';
import { log } from './obs.ts';

export const SLO = { targetRatio: 0.95, thresholdMs: 60_000, windowMs: 15 * 60_000, minSamples: 5 };
export const RULE = 'judge-slo';

export interface SloWindow {
  eligible: number;
  good: number;
  ratio: number | null;
  oldestWaitingMs: number;
}

/** Submissions in [now - windowMs, now]: judged, or still waiting after the threshold. */
export function sloWindow(db: DatabaseSync, windowMs: number, now = Date.now()): SloWindow {
  const from = new Date(now - windowMs).toISOString();
  const rows = db
    .prepare(
      `SELECT s.submitted_at, j.judged_at FROM submissions s
         LEFT JOIN judge_results j ON j.submission_id = s.id
        WHERE s.submitted_at >= ?`,
    )
    .all(from) as { submitted_at: string; judged_at: string | null }[];
  let eligible = 0;
  let good = 0;
  let oldestWaitingMs = 0;
  for (const r of rows) {
    const sent = Date.parse(r.submitted_at);
    if (r.judged_at) {
      eligible++;
      if (Date.parse(r.judged_at) - sent <= SLO.thresholdMs) good++;
    } else {
      const waited = now - sent;
      oldestWaitingMs = Math.max(oldestWaitingMs, waited);
      if (waited > SLO.thresholdMs) eligible++;
    }
  }
  return { eligible, good, ratio: eligible ? good / eligible : null, oldestWaitingMs };
}

async function notify(text: string): Promise<string | null> {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return null;
  try {
    const ntfy = /ntfy/.test(url);
    const res = await fetch(url, {
      method: 'POST',
      headers: ntfy
        ? { 'content-type': 'text/plain', Title: 'LeeTKOB alert' }
        : { 'content-type': 'application/json' },
      body: ntfy ? text : JSON.stringify({ content: text, text }),
      signal: AbortSignal.timeout(5000),
    });
    return `webhook ${res.status}`;
  } catch (err) {
    return `webhook failed: ${(err as Error).name}`;
  }
}

/** Evaluates the rule once and records a change of state. Returns the state after evaluation. */
export async function evaluateAlerts(db: DatabaseSync, now = Date.now()): Promise<'firing' | 'ok'> {
  const w = sloWindow(db, SLO.windowMs, now);
  const breached = w.eligible >= SLO.minSamples && (w.ratio ?? 1) < SLO.targetRatio;
  const last = db
    .prepare('SELECT state FROM obs_alerts WHERE rule = ? ORDER BY id DESC LIMIT 1')
    .get(RULE) as { state: string } | undefined;
  const wasFiring = last?.state === 'firing';
  if (breached === wasFiring) return breached ? 'firing' : 'ok';

  const pct = w.ratio === null ? 'n/a' : `${(w.ratio * 100).toFixed(1)}%`;
  const detail = breached
    ? `SLO breach: ${w.good}/${w.eligible} submissions (${pct}) got a judge result within 60 s in the last 15 min (target 95%); oldest waiting ${Math.round(w.oldestWaitingMs / 1000)} s.`
    : `Recovered: ${w.good}/${w.eligible} (${pct}) within 60 s in the last 15 min.`;
  const at = new Date(now).toISOString();
  const id = Number(
    db
      .prepare('INSERT INTO obs_alerts (rule, state, at, value, detail) VALUES (?, ?, ?, ?, ?)')
      .run(RULE, breached ? 'firing' : 'resolved', at, w.ratio, detail).lastInsertRowid,
  );
  log(breached ? 'error' : 'info', breached ? 'alert firing' : 'alert resolved', {
    rule: RULE,
    alertId: id,
    ratio: w.ratio,
    eligible: w.eligible,
    oldestWaitingMs: w.oldestWaitingMs,
  });
  const notified = await notify(`[LeeTKOB ${breached ? 'FIRING' : 'RESOLVED'}] ${RULE}: ${detail}`);
  db.prepare('UPDATE obs_alerts SET notified = ? WHERE id = ?').run(notified, id);
  return breached ? 'firing' : 'ok';
}
