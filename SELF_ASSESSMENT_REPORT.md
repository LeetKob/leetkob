# Self-assessment — PA#5

Earlier reports: PA#2 in tag `pa2`, PA#3 in tag `pa3`, PA#4 in tag `pa4`.

Submitted by: 23120017 — Trần Thanh An · 23120096 — Nguyễn Viết Toàn · 23120154 — Nguyễn Thanh Phong

Total we claim: **87** / 100

| # | Criterion | Max | We claim | Evidence |
|---|---|---|---|---|
| 1 | A public deployment of `pa5` | 10 | 9 | https://20.44.181.81.sslip.io (Caddy, HTTPS); https://20.44.181.81.sslip.io/version → the commit tagged `pa5`, `"tags":["pa5"]`; commit in every page footer (`public/common.js`). Deploy and roll back: `PA5.md` §1 (`deploy/update.sh <ref>`, which writes `REVISION` and `PREVIOUS_REVISION` and prints the way back — e.g. "previous release: 5ef40e7…" in the deploy of 2026-12-23 20:42). Configuration per environment: `PA5.md` §1 table. Accounts for every role and a second student: `ACCESS.md`. |
| 2 | Publishing, appeals and real-time results | 20 | 17 | Appeals: `docs/contract/appeals.md`, `src/appeals.ts`, `migrations/008_pa5_appeals_obs.up.sql`, screens in `public/student.js` / `public/ta.js`; `test/contract/appeals.test.ts` covers steps 2, 5 and 6 (`409 not-published`, reject with reason, TA reopen, accept → mark 7 → 10 with who/when/why, `404 not-found` for another student's submission). FAQ-08/11/12/13/14 cited in `PA5.md` §2; deductions after Publish show evidence lines and reason (FAQ-08). Status without reload: `public/student.js` `openSubmission` (2 s refresh while queued/judging). Recording: `PA5.md` (Drive folder). We claim 17, not 18+: "reopen" is our reading of FAQ-12 + FAQ-14 (TA-only), and the status refresh is polling. |
| 3 | Logs, metrics and traces | 20 | 18 | `/ops` (`src/ops.ts`, `ops/`), read-only account in `ACCESS.md`. Structured logs with level, time, service, submissionId, traceId (`src/obs.ts`; every line of a submission by one id: `/ops` → Find a submission). Trace HTTP → `queue.enqueue` → `queue.wait` → `worker.job` → `judge.sandbox` → `checker.review` → `checker.hard-rules` → `checker.model` (model, tokens, cost, retries) → `db.store-verdicts` (`src/worker.ts`; `test/unit/trace.test.ts`). Dashboard: request rate/errors, queue depth and oldest job, judge time, model calls/latency/errors/timeouts, unsure share, spend vs cap ([`load/run1-dashboard.png`](load/run1-dashboard.png)). SLO + alert `judge-slo` (`src/alerts.ts`, `PA5.md` §3) **fired on production** 2026-12-23 20:19:34 +07:00, resolved 20:33:52, fired 20:45:33 — `/ops` alert history, `alert firing` log lines, ntfy [`load/alerts-ntfy.png`](load/alerts-ntfy.png). |
| 4 | Load test: 80 submissions at once | 20 | 17 | `load/loadtest.mjs` (80 different students, one lab, all sent within 4.94 s, retries with the same Idempotency-Key), `load/Dockerfile`, command in `PA5.md` §4. [`load/RESULT.md`](load/RESULT.md): run 1 (`5ef40e7`) and run 2 (`9f405cb`) both 80/80 final, 0 failed, 0 created twice, no 5xx; p50/p95 144/256 s → 110/215 s; what saturated first (the single worker), then the model's rate limit, with screenshots; commits made because of it: PR #31 (`b6c3d08`, `7a40bf0`, `78faf77`). We claim 17: the SLO is still not met under the burst, and run 2 had more `unsure` (23) than run 1 (14). |
| 5 | One incident post-mortem | 20 | 17 | [`docs/postmortem/2026-12-23-model-errors-and-single-worker.md`](docs/postmortem/2026-12-23-model-errors-and-single-worker.md): all seven sections; every timeline entry points at a CI run, PR, commit, log line, `/ops` row, ntfy notification or script output; root cause followed past the first "why"; fix PR #31 with its check (run 2), including what did not work; follow-ups with owner and status, done ones linked, two that change detection (regression test `b6c3d08`, retries per call `7a40bf0`). We claim 17 because two timeline times (≈19:34, ≈19:36) are read from the CI page, not from a log line. |
| 6 | AI-LOG.md | 10 | 9 | [`AI-LOG.md`](AI-LOG.md) § PA#5: entries for appeals, observability, the load script, the deployment and the post-mortem; Changed / Rejected; things the assistant got wrong and what caught each (log-field filter, `/version` under the service user, shared model-call variable, rehearsal harness, lint, the "halve the drain time" prediction caught by run 2, the misleading `n/a (no OPS_PASSWORD)` message); production model `gemini-3.5-flash-lite`; measured cost of one lab: 0.0205 USD (80 calls) and 0.0175 USD (79 calls). |
|  | **Total** | **100** | **87** |  |

## What we did not manage

- **The SLO under a burst.** 95% of submissions judged within 60 s is not met for 80 submissions at once:
  p95 was 215 s after our fix. The next steps (store the judge result before the model review; pace model
  calls to the provider's rate limit) are open follow-ups in the post-mortem.
- **Model errors under load.** With two jobs at once the free-tier key answered HTTP 429 to 23 of 79 calls;
  those reviews are `unsure` and go to the TA. No mark is wrong, but the TA has more to review.
- **CI `eval` is sensitive to provider errors.** It failed twice on 2026-12-23 before the retry fix; the CI
  artifact still does not keep the call outcomes (open follow-up).
- **Secrets were pasted into the assistant chat** during deployment (SSH key, model key); they are rotated
  after the marking window (AI-LOG).
