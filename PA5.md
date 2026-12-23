# PA#5 — Final build, running and observed · LeeTKOB

Team: Trần Thanh An (23120017) · Nguyễn Viết Toàn (23120096) · Nguyễn Thanh Phong (23120154).

| What | Where |
|---|---|
| Repository (public) and tag | https://github.com/LeetKob/leetkob · tag **`pa5`** |
| Public URL | **https://20.44.181.81.sslip.io** |
| Version endpoint | **https://20.44.181.81.sslip.io/version** → `{ "commit": "<sha of pa5>", "tags": ["pa5"], … }`; every page also shows the commit in its footer |
| Observability (read-only) | **https://20.44.181.81.sslip.io/ops** — HTTP Basic, account in `ACCESS.md` |
| Walkthrough recording (≤ 10 min, after tagging `pa5`) | https://drive.google.com/drive/folders/1VvPXPGt2owqbZP_i2uk6XjDA3KaVOoGA (shared folder; the recording is the video file in it) |
| Load test | [`load/`](load/) · result: [`load/RESULT.md`](load/RESULT.md) |
| Post-mortem | [`docs/postmortem/2026-12-23-model-errors-and-single-worker.md`](docs/postmortem/2026-12-23-model-errors-and-single-worker.md) |
| Accounts for marking | `ACCESS.md` in the zip (never committed; listed in `.gitignore`) |

## 1. Deployment

One Ubuntu 24.04 VM (Azure, 20.44.181.81): Caddy (HTTPS, certificate for `20.44.181.81.sslip.io`) →
`leetkob-api` (systemd, 127.0.0.1:3000) and `leetkob-worker` (systemd, Docker sandbox per submission),
SQLite at `/var/lib/leetkob/leetkob.db`. Details: [`docs/deploy.md`](docs/deploy.md).

**Deploy a release (one command, on the VM):**

```bash
sudo bash /opt/leetkob/deploy/update.sh pa5
```

It fetches tags, checks out the ref, runs `npm ci`, rebuilds the sandbox image, restarts both services, and
writes `/opt/leetkob/REVISION` (the commit and its tags, which `GET /version` serves) and
`/opt/leetkob/PREVIOUS_REVISION`. Migrations run when the API starts (`src/db.ts`); PA#5 adds
`migrations/008_pa5_appeals_obs.up.sql` (new tables and one new column only, so the previous release keeps
working against the migrated database).

**Go back to the previous release:**

```bash
sudo bash /opt/leetkob/deploy/update.sh "$(cat /opt/leetkob/PREVIOUS_REVISION)"   # or: … update.sh pa4
```

`update.sh` prints the previous commit at the end of every deploy, so the way back is in the deploy output too.

**Where each environment's configuration lives**

| Environment | Configuration |
|---|---|
| Production (the VM) | `/etc/leetkob/api.env` (API: `HOST`, `PORT`, `DATABASE_PATH`, `OPS_USER`, `OPS_PASSWORD`, `LAB_COST_CAP_USD`) and `/etc/leetkob/worker.env` (worker: `DATABASE_PATH`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_TIMEOUT_MS`, `LAB_COST_CAP_USD`, `ALERT_WEBHOOK_URL`), root-owned, `chmod 600`, never in git. Templates: [`deploy/api.env.example`](deploy/api.env.example), [`deploy/worker.env.example`](deploy/worker.env.example). Accounts: `/etc/leetkob/accounts.json` → `npm run accounts`. |
| CI | `.github/workflows/ci.yml`; the model key is the repository secret `LLM_API_KEY`. |
| Local development | `.env` (from `.env.example`, git-ignored). |

## 2. Publishing, appeals and real-time results

- **Real-time judge status:** the student's submission view asks `GET /submissions/{id}` every 2 s while
  the status is `queued` or `judging` and redraws the status and the test table, so it goes from `queued`
  to the final result without a reload (`public/student.js`, `openSubmission`).
- **Publish:** `POST /labs/{labId}/publish` (PA#4 human gate) — refused with `409 reviews-pending` while
  anything is unreviewed.
- **Appeals:** contract [`docs/contract/appeals.md`](docs/contract/appeals.md), code `src/appeals.ts`,
  tests `test/contract/appeals.test.ts` (walkthrough steps 2, 5 and 6 in one test). Student screen: the
  "Appeals" block under a submission; TA screen: the "Appeals" section under a lab's review queue.

**FAQ entries we rely on**

| FAQ | What it decides | How the deployment follows it |
|---|---|---|
| [FAQ-08](https://github.com/tkob-team/LeeTKOB-FAQ/blob/main/FAQ.md#faq-08) | A student sees no constraint result before Publish | `GET /submissions/{id}` has no `review` for a student; the student sees "Marks not published yet" |
| [FAQ-11](https://github.com/tkob-team/LeeTKOB-FAQ/blob/main/FAQ.md#faq-11) | Mark = 10 − the TA's deductions of violated constraints | `published_marks`, computed at Publish |
| [FAQ-12](https://github.com/tkob-team/LeeTKOB-FAQ/blob/main/FAQ.md#faq-12) | After Publish the TA may still correct one student's mark, with a reason; the log keeps the old mark | appeal decisions update `published_marks`; `appeal_events` keeps who, when, why, mark before and after; the TA's **reopen** |
| [FAQ-13](https://github.com/tkob-team/LeeTKOB-FAQ/blob/main/FAQ.md#faq-13) | Appeal one deduction, after Publish, within 7 days, with a reason; TA accepts (deduction removed, mark updated) or rejects, with a reason | `409 not-published` before Publish; `409 appeal-window-closed`; `422 not-a-deduction`; reason required on both sides |
| [FAQ-14](https://github.com/tkob-team/LeeTKOB-FAQ/blob/main/FAQ.md#faq-14) | A student cannot reopen: one appeal per deduction | `409 appeal-exists`; only a TA can reopen a **rejected** appeal |

**Errors the walkthrough expects:** step 2 (appeal before Publish) → `409`
`https://leetkob.example/problems/not-published`; step 6 (student 1 appeals student 2's submission) →
`404 …/not-found`, the same answer as for a submission that does not exist (as `GET /submissions/{id}`).
Step 6 can be done from the student screen: the appeal form has a "Submission #" field.

## 3. Logs, metrics and traces

Everything is built into the product and kept in the same SQLite database (`migrations/008…`), so it needs
no other service; pages at **`/ops`** (read-only, HTTP Basic, `ACCESS.md`). Code: `src/obs.ts`,
`src/ops.ts`, `src/alerts.ts`, `ops/`.

- **Logs:** one JSON line per event on stdout (journald: `journalctl -u leetkob-api -u leetkob-worker -o cat`)
  and in `obs_logs`, with `time`, `level`, `service` (`api` / `worker`), `msg`, `submissionId`, `traceId`.
  Find every line of a submission: `/ops` → "Find a submission", or `GET /ops/api/logs?submission=<id>`.
  Never logged: code, prompts, names, student ids, passwords, tokens, the API key (`log()` drops such
  fields; the code is never passed to it; `test/unit/trace.test.ts` checks a submission's source is not in
  any line).
- **Trace:** every API response carries `X-Trace-Id`. `POST /labs/{id}/submissions` starts the trace; the
  job row keeps its `trace_id`, so the worker continues it. Spans: `http` → `queue.enqueue` →
  `queue.wait` (time in the queue) → `worker.job` → `judge.sandbox` → `checker.review` →
  `checker.hard-rules` → `checker.model` (model, prompt/output tokens, cost, outcome) → `db.store-verdicts`.
  `/ops` → "Find a submission" draws it as a waterfall with each step's duration;
  `GET /ops/api/trace?submission=<id>`.
- **Dashboard** (`/ops`, refreshes every 10 s, window 15 min to 24 h): request rate and 4xx/5xx, queue depth
  and age of the oldest queued job, judge time (p50/p95), submit → result (p50/p95), model calls (count,
  p50/p95 latency, errors, timeouts, skipped by the cost cap), share of `unsure` (with reasons), model spend
  in the window and per lab against its cap, per-minute charts.
- **SLO:** **95% of submissions get a judge result within 60 seconds** of being submitted.
- **Alert `judge-slo`:** evaluated by the worker every 30 s; fires when, over the last 15 minutes, fewer than
  95% of at least 5 eligible submissions (judged, or waiting more than 60 s) were judged within 60 s; resolves
  when the ratio is back. Each change is a row in the alert history (`/ops`, "SLO and alert"), an `error`
  log line `alert firing` with the same time, and a notification to `ALERT_WEBHOOK_URL`, an ntfy topic (URL in
  `ACCESS.md`; anyone with it can read the history). **It fired on production** during load test run 1 at
  2026-12-23 20:19:34 +07:00 (13:19:34Z), resolved at 20:33:52, and fired again during run 2 at 20:45:33:
  `/ops` → "SLO and alert" (history), `/ops` → "Latest errors and warnings" (the `alert firing` lines), and
  the notifications in [`load/alerts-ntfy.png`](load/alerts-ntfy.png).

## 4. Load test

```bash
docker build -t leetkob-load load
docker run --rm \
  -e BASE_URL=https://20.44.181.81.sslip.io \
  -e TA_USERNAME=<ta> -e TA_PASSWORD=<…> -e CLASS_ID=<id> \
  -e STUDENT_PREFIX=loadstudent -e STUDENT_PASSWORD=<…> \
  -e OPS_USER=ops -e OPS_PASSWORD=<…> \
  leetkob-load
```

The values are in `ACCESS.md`. The script creates one lab as the TA (tests + a hard-rule constraint + a
model constraint), signs in 80 different students (`loadstudent01`…`loadstudent80`), sends one submission
per student, all 80 within 5 s, retries a `429`/`409 in-flight`/`5xx`/network error **with the same
Idempotency-Key** (so a retry can never create a second submission), waits for every judge result (stops at
14 min), and prints: accepted, reached a final result, failed and with what status, created twice,
submit → result p50/p95, queue drain time, submissions that reached the model, model calls and cost
(from `/ops/api/labs/{labId}`). The sandbox minimums stay on: the worker judges every submission in its
usual container. Result: [`load/RESULT.md`](load/RESULT.md).

## 5. Post-mortem

[`docs/postmortem/2026-12-23-model-errors-and-single-worker.md`](docs/postmortem/2026-12-23-model-errors-and-single-worker.md) —
under an 80-submission burst, judge results took up to 4 minutes (one worker, one job at a time) and model
calls answered HTTP 503/429 turned 14 reviews into `unsure`; the same errors failed the CI `eval` gate twice.
Fix: PR #31 (retry with a test first, two jobs at once), checked by load test run 2 — which also showed the
next limit, the provider's rate limit.
