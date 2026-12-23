# Self-assessment — PA#5

Earlier reports: PA#2 in tag `pa2`, PA#3 in tag `pa3`, PA#4 in tag `pa4`.

Submitted by: 23120017 — Trần Thanh An · 23120096 — Nguyễn Viết Toàn · 23120154 — Nguyễn Thanh Phong

> TODO (team): change every mark to what you can show, after deploying `pa5`, running the load test and
> recording the walkthrough. The total must equal the number in the zip's file name. Delete this note.

Total we claim: **TODO** / 100

| # | Criterion | Max | We claim | Evidence |
|---|---|---|---|---|
| 1 | A public deployment of `pa5` | 10 | TODO (9–10 if `/version` shows pa5 and every ACCESS.md account works) | https://20.44.181.81.sslip.io/version → commit TODO, tags `["pa5"]`; footer on every page (`public/common.js`); deploy and roll back: `PA5.md` §1, `deploy/update.sh` (writes `REVISION` / `PREVIOUS_REVISION`); configuration per environment: `PA5.md` §1 table; accounts: `ACCESS.md`. |
| 2 | Publishing, appeals and real-time results | 20 | TODO (18–20 if the recording shows all six steps) | Appeals: `docs/contract/appeals.md`, `src/appeals.ts`, `migrations/008_pa5_appeals_obs.up.sql`; `test/contract/appeals.test.ts` (steps 2, 5, 6: `409 not-published`, reject with reason, TA reopen, accept → mark 7 → 10 with who/when/why, `404 not-found` for another student's submission); FAQ-08/11/12/13/14 cited in `PA5.md` §2; live status without reload: `public/student.js` `openSubmission` (2 s refresh while queued/judging); recording: TODO link, steps at TODO mm:ss. |
| 3 | Logs, metrics and traces | 20 | TODO (18–20 only if the alert fired on production) | `/ops` (`src/ops.ts`, `ops/`); structured logs `src/obs.ts` (level, time, service, submissionId, traceId); trace HTTP → queue → worker → sandbox → hard rules → model (model, tokens, cost) → store: `src/worker.ts`, `test/unit/trace.test.ts`; SLO + alert `judge-slo`: `src/alerts.ts`, `PA5.md` §3; fired on production at TODO (+07:00), alert row TODO, matching log line TODO. |
| 4 | Load test: 80 submissions at once | 20 | TODO | `load/loadtest.mjs`, `load/Dockerfile`, command in `PA5.md` §4; result `load/RESULT.md` (run 1 TODO, run 2 TODO); what saturated: TODO; commit made because of it: TODO. |
| 5 | One incident post-mortem | 20 | TODO | `docs/postmortem/TODO.md` |
| 6 | AI-LOG.md | 10 | TODO (9–10 once the cost line is filled) | `AI-LOG.md` § PA#5: entries per part (appeals, observability, load script, post-mortem), Changed/Rejected, things the assistant got wrong and how each was caught (log filter, `/version` under the service user, shared model-call variable, rehearsal harness, lint), model `gemini-3.5-flash-lite`, cost of one lab: TODO. |
|  | **Total** | **100** | **TODO** |  |

## What we did not manage

- TODO (team): be specific — e.g. the alert notification channel, anything in the walkthrough that was rough,
  a load-test number that differs between runs and why.
