# 2026-12-23 — Under an 80-submission burst, judge results took up to 4 minutes and 14 reviews became unsure

Real event, not rehearsed: the first production load test of PA#5, plus the CI runs the same evening that
showed the same model errors. Times are UTC+07:00; the server logs and `/ops` are in UTC (Z).

## 1. Summary

During the first production load test (80 submissions in 5 s), the judge-time SLO alert fired: only 20% of
submissions got their judge result within 60 s, because one worker judged one job at a time. In the same
run, 14 of 80 model calls failed with HTTP 503 or 429 and our client turned each into `unsure`; the same
errors had already made the CI `eval` gate fail twice that evening.

## 2. Impact

- **Who:** the 80 load-test accounts (`loadstudent01`–`80`, no real students) in lab 12; and the team, whose
  PR #30 was held by a red `eval` check and whose `main` showed a red check after the merge.
- **How long:** 20:18:30 – 20:23:04 +07:00 for the burst (queue drained after 272 s); p50 144 s and p95
  256 s from submit to judge result, against an SLO of 60 s. CI: about 10 minutes of delay on PR #30.
- **Marks:** no mark was wrong at any point. An `unsure` verdict only adds the item to the TA's review queue
  (PA#4 human gate) and nothing is published before Publish. 14 of 160 constraint verdicts (8.8%) needed a
  TA review that the checker should have done.

## 3. Timeline (+07:00)

| Time | Event | Evidence |
|---|---|---|
| ≈19:34 | CI run of PR #30, attempt 1: `eval` FAIL, recall 86.5% (32/37); all 5 misses are C2 `predicted unsure; evidence (none)` | https://github.com/LeetKob/leetkob/actions/runs/51331768505/attempts/1 |
| ≈19:36 | Re-run of the failed job | https://github.com/LeetKob/leetkob/actions/runs/51331768505 (attempt 2) |
| ≈19:44 | Attempt 2: all jobs green (eval 7 m 29 s); PR #30 merged as `5ef40e7` | same run; https://github.com/LeetKob/leetkob/pull/30 |
| 19:58:03 | `5ef40e7` deployed; API and worker restarted | log `{"time":"2026-12-23T12:58:03.564Z",…,"msg":"api started",…,"commit":"5ef40e7d…"}` |
| ≈20:04 | CI on `main` after the merge: `eval` FAIL, recall 83.8% (31/37), 5 of 6 misses `unsure` | https://github.com/LeetKob/leetkob/actions/runs/51337108971/job/158598922184 |
| 20:18:25 | Load test run 1 starts: lab 12 created, 80 students signed in | `load/RESULT.md` run 1 (`startedAt 2026-12-23T13:18:25.282Z`) |
| 20:18:30 | All 80 submissions accepted (201), sent within 4.94 s | `load/RESULT.md` run 1 |
| 20:19:34 | Alert `judge-slo` fires; ntfy notification "16/72 submissions (22.2%) … within 60 s" | `/ops` → SLO and alert (row `firing`, `2026-12-23T13:19:34…Z`); [`load/run1-alert.png`](../../load/run1-alert.png); log line `"msg":"alert firing"` |
| 20:22:44 | Dashboard: queue depth 7, oldest job 250 s, judge p50 1.03 s, 73 model calls / 14 errors, unsure 9.6% (all `model-error`) | [`load/run1-dashboard.png`](../../load/run1-dashboard.png) |
| 20:23:04 | Queue drained (272.45 s after the first send); 80/80 final, 0 failed, 0 duplicates | `load/RESULT.md` run 1 (`finishedAt 13:23:04.341Z`) |
| ≈20:26 | Diagnosis: the failed calls were `HTTP 503` ×9 and `HTTP 429` ×6; lab 12: 66 ok / 14 error | `calls.jsonl` grep and `GET /ops/api/labs/12` in `load/RESULT.md` |
| ≈20:35 | Test committed first (fails on the old client), then the fix and the worker change | [`b6c3d08`](https://github.com/LeetKob/leetkob/commit/b6c3d08), [`7a40bf0`](https://github.com/LeetKob/leetkob/commit/7a40bf0), [`78faf77`](https://github.com/LeetKob/leetkob/commit/78faf77) |
| 20:33:52 | Alert `judge-slo` resolves (no breach in the last 15 min) | `/ops` alert history; ntfy "[LeeTKOB RESOLVED]" 20:33 ([`load/alerts-ntfy.png`](../../load/alerts-ntfy.png)) |
| 20:42:23 | PR #31 merged as `9f405cb` (CI green on the first try, `eval` included) and deployed with `WORKER_CONCURRENCY=2` | https://github.com/LeetKob/leetkob/pull/31; log `"msg":"worker started",…,"concurrency":2` at 13:42:23Z; `/version` → `9f405cb…` |
| 20:44:02 – 20:47:58 | Load test run 2: 80/80, 0 failed, 0 duplicates; p50 110 s / p95 215 s; drain 229 s; 503 gone, 19 calls saved by a retry, but 23 calls still 429 | [`load/RESULT.md`](../../load/RESULT.md) run 2; [`load/run2-dashboard.png`](../../load/run2-dashboard.png) |
| 20:45:33 | Alert `judge-slo` fires again (21/80 within 60 s): the fix did not make the burst meet the SLO | ntfy 20:45 ([`load/alerts-ntfy.png`](../../load/alerts-ntfy.png)); `/ops` alert history |
| ≈20:52 | Run 2 diagnosed: all 23 errors `HTTP 429`; retries 0/1/2 on 38/14/5 answered calls | `calls.jsonl` greps in [`load/RESULT.md`](../../load/RESULT.md) |

## 4. Detection

- **The slow judge results:** the `judge-slo` alert (criterion 3) fired 69 s after the burst started
  (20:18:25 → 20:19:34) and sent the ntfy notification. It worked as designed; it would catch this today.
- **The model errors:** we saw them on the dashboard (the "Model calls" tile turned red: 14 errors), not
  through an alert. In CI they first looked like a drop in recall; the CI artifact holds only the summaries,
  not the call log, so the cause (503/429) was not visible there. Found 52 minutes after the first red
  CI run (19:34 → 20:26), by reading `calls.jsonl` on the server. The `judge-slo` alert would **not** catch model errors on
  their own (a fast `unsure` is still a fast result) — see follow-up 4.

## 5. Root cause

1. **Why did judge results take minutes?** The worker loop (`src/worker.ts`, `main`) claims one job, judges
   it, reviews it, and only then claims the next. One job ≈ 1.03 s judge + 2.15 s model ≈ 3.4 s; 80 jobs ≈
   272 s — the measured drain time. CPU was about half used and memory under a quarter (`load/RESULT.md`),
   so the machine had room for more than one job at a time.
2. **Why only one job at a time?** PA#3 chose one worker process (`docs/decisions/pa3-architecture.md`), and
   nothing had measured a burst of 80 before this run.
3. **Why did 14 reviews become `unsure`?** `src/checker/gemini.ts` threw on any non-2xx answer, and
   `src/checker/semantic.ts` maps any thrown error to `unsure` (`model-error`). HTTP 503 ("overloaded") and
   429 ("rate limit") mean "try again later", but the client treated them like a permanent failure.
4. **Why so many 503/429?** The worker sent calls back-to-back (about 18 per minute) on a free-tier key,
   and CI was calling the same model that evening (we have not checked whether the CI secret is the same key);
   9 of the 15 errors were 503, Google's own "overloaded" answer.
5. **Why had we not seen it?** The only test of an HTTP error (`test/unit/model-call.test.ts`, "an HTTP error
   is an error whose message never contains the key") checked that a 429 *fails* — it encoded the behaviour
   instead of questioning it — and earlier runs were small enough to get lucky.

## 6. Fix

PR [#31](https://github.com/LeetKob/leetkob/pull/31), merged as `9f405cb`:
- [`b6c3d08`](https://github.com/LeetKob/leetkob/commit/b6c3d08) — three tests, red on the old client: a
  503-then-429-then-200 sequence must answer; a 400 must not be retried; a retry never waits past the timeout.
- [`7a40bf0`](https://github.com/LeetKob/leetkob/commit/7a40bf0) — retry 429/5xx up to 2 times (`Retry-After`,
  else 2 s then 4 s), never past `LLM_TIMEOUT_MS`; other errors are not retried; each call's `retries` is in
  the call log, the `model call` log line and the model span.
- [`78faf77`](https://github.com/LeetKob/leetkob/commit/78faf77) — the worker judges `WORKER_CONCURRENCY` jobs
  at once; set to 2 on the VM.

**Check — what worked and what did not** (load test run 2, [`load/RESULT.md`](../../load/RESULT.md)):
- Worked: CI on PR #31 green on the first attempt, `eval` included. In run 2 no call failed with 503, and 19
  calls answered only after a retry (14 after one, 5 after two) — each of those would have been `unsure`
  before. Still 80/80 judged, 0 failed, 0 duplicates, no 5xx.
- Partly worked: drain time 272 s → 229 s, p50 144 s → 110 s.
- Did not work: 429s rose from 6 to 23 — two jobs at once call the free-tier model twice as often — and the
  SLO alert fired again at 20:45:33. The fix removed the first bottleneck and exposed the next one: the
  provider's rate limit. The remaining follow-ups below are what would address it; they are not done.

## 7. Follow-up

| Action | Owner | Status | Link |
|---|---|---|---|
| Retry 429/5xx in the model client, test first | Toàn | done | [#31](https://github.com/LeetKob/leetkob/pull/31) |
| Judge two jobs at once (`WORKER_CONCURRENCY=2`) | Toàn | done | [`78faf77`](https://github.com/LeetKob/leetkob/commit/78faf77) |
| **Detection:** a regression test that fails if 503/429 become `unsure` again | Toàn | done | [`b6c3d08`](https://github.com/LeetKob/leetkob/commit/b6c3d08) |
| **Detection:** record retries per model call (log line, span, call log) so provider trouble shows before it turns into `unsure` | Toàn | done | [`7a40bf0`](https://github.com/LeetKob/leetkob/commit/7a40bf0) |
| Store the judge result and free the worker before the model review (the SLO measures the judge result, which does not need the model) | Phong | open | — |
| Pace model calls to the provider's rate limit (like the checker CLI's `LLM_MIN_INTERVAL_MS`) instead of only retrying | Toàn | open | — |
| Upload the CI call log's outcomes (not the prompts) as an artifact, so a red `eval` shows why pairs were `unsure` | An | open | — |
| An alert on the share of model calls that fail (e.g. > 10% in 15 min) | Phong | open | — |
| Separate model keys for CI and production; rotate both after the marking window | An | open | — |
