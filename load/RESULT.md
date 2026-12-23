# Load test result — 80 submissions at once

Command (values in `ACCESS.md`; `PA5.md` §4), run on the VM itself:

```bash
sudo docker build -t leetkob-load load
sudo docker run --rm -e BASE_URL=https://20.44.181.81.sslip.io -e TA_USERNAME=ta1 -e TA_PASSWORD=… \
  -e CLASS_ID=1 -e STUDENT_PREFIX=loadstudent -e STUDENT_PASSWORD=… -e OPS_USER=ops -e OPS_PASSWORD=… \
  leetkob-load | tee ~/run1.txt
```

## Run 1 — before the change

| | |
|---|---|
| Date and time | 2026-12-23 20:18:25 +07:00 (13:18:25Z) → 20:23:04 +07:00 |
| URL | https://20.44.181.81.sslip.io |
| Commit (from `/version`) | `5ef40e7d2d895811784665b9d6f2cbc5d7d7f488` (merge of PR #30) |
| Worker | 1 worker process, one job at a time; sandbox minimums on (`src/sandbox/runner.ts`, unchanged) |
| VM | Azure Standard B2ls v2, 2 vCPU, 4 GiB, Japan East |
| Model | `gemini-3.5-flash-lite` (free tier), lab cost cap 0.50 USD |

Script output (exactly as printed):

```
# LeeTKOB load test — 2026-12-23T13:18:25.282Z
target https://20.44.181.81.sslip.io · commit 5ef40e7d2d895811784665b9d6f2cbc5d7d7f488
lab 12 created (deadline 2026-12-23T14:18:26.030Z)
80 students signed in
all 80 sent within 4.94 s

accepted (201)            80/80
reached a final result    80/80  {"accepted":80}
still waiting at timeout  0
failed                    0  {"refusedByServer":[],"systemError":[]}
HTTP statuses seen        {"201":80} (retried: 0)
created twice             0
submit → result           p50 143.95 s · p95 255.58 s
queue drained after       272.45 s (from the first send)
reached the model         n/a (no OPS_PASSWORD)
model calls               "n/a" "n/a"
model cost (this lab)     n/a USD of cap n/a USD
unsure verdicts           n/a
```

The model lines say `n/a` because we passed the ops password with extra `<` `>` around it, so the script's
call to `/ops/api/labs/12` was refused (see `AI-LOG.md`: the message should have said "refused", not "no
OPS_PASSWORD"). The same numbers, read from `GET /ops/api/labs/12` right after the run:

```json
{"labId":12,"submissionsByStatus":{"accepted":80},"submissionsReachedModel":80,"modelCalls":80,
 "modelCallsByOutcome":{"ok":66,"error":14},"spentUsd":0.0205483,"capUsd":0.5,"verdicts":160,"unsure":14}
```

Why the 14 model calls failed (`/var/lib/leetkob/calls.jsonl`, all calls so far):

```
$ sudo grep '"outcome":"error"' /var/lib/leetkob/calls.jsonl | grep -o '"error":"[^"]*"' | sort | uniq -c
      6 "error":"the model provider answered HTTP 429"
      9 "error":"the model provider answered HTTP 503"
```

Dashboard during the run (`/ops`, 20:22:44): [`run1-dashboard.png`](run1-dashboard.png) — queue depth 7 (falling from 77),
oldest queued job 250 s, judge time p50 1.03 s / p95 1.15 s, submit → result p50 133.6 s / p95 232.5 s,
73 model calls with 14 errors, model latency p50 2.15 s / p95 6.59 s, unsure 9.6% (14/146, all
`model-error`), SLO 20.0% (16/80 within 60 s), alert `judge-slo` FIRING since 20:19:34.
Alert notification (ntfy, 20:19): [`run1-alert.png`](run1-alert.png) — "[LeeTKOB FIRING] judge-slo: SLO breach: 16/72
submissions (22.2%) got a judge result within 60 s in the last 15 min (target 95%); oldest waiting 63 s."

VM during the run (`top`, 20:19–20:23; [`run1-top.png`](run1-top.png)): CPU at most ~53% busy (lowest idle 46.8%), I/O wait 11–25%,
memory at most 930 MiB used of 3906 MiB (≈2975 MiB available). No swap.

## What saturated first

**The single judging worker.** It takes one job at a time, and one job is the sandbox judge (p50 1.03 s)
plus one model call (p50 2.15 s): about 3.4 s. 80 jobs × 3.4 s ≈ 272 s, which is the drain time we measured
(272.45 s); the queue fell by about 17–21 per minute ("Judge results per minute" on the dashboard). The
machine was not the limit: CPU stayed around half busy and memory under a quarter used. I/O wait of up to
25% comes from Docker creating a container per submission and SQLite writes; it slowed each job but did not
stop the CPU from having spare capacity.

**Then the model provider.** 14 of 80 calls (17.5%) failed with HTTP 503 (overloaded) or 429 (rate limit),
and our client turned each failure straight into `unsure` (`model-error`). No mark was wrong — an `unsure`
goes to the TA's review queue — but 14 extra reviews is work the checker should have done. The lab cost cap
was not reached (0.0205 of 0.50 USD).

## What we changed because of it

PR [#31](https://github.com/LeetKob/leetkob/pull/31), merged as `9f405cb`, deployed at 20:42 +07:00:

1. [`b6c3d08`](https://github.com/LeetKob/leetkob/commit/b6c3d08) `test(model): retry HTTP 503/429 within the timeout` — three tests, red on the old client.
2. [`7a40bf0`](https://github.com/LeetKob/leetkob/commit/7a40bf0) `fix(model): retry HTTP 429/5xx with backoff inside the call's timeout; log retries per call` — up to 2 retries (`Retry-After`, else 2 s then 4 s), never past `LLM_TIMEOUT_MS`.
3. [`78faf77`](https://github.com/LeetKob/leetkob/commit/78faf77) `Worker: judge up to WORKER_CONCURRENCY jobs at once` — and `WORKER_CONCURRENCY=2` in `/etc/leetkob/worker.env` (the worker logs `"concurrency":2` at start, 13:42:23Z).

## Run 2 — after the change

| | |
|---|---|
| Date and time | 2026-12-23 20:44:02 +07:00 (13:44:02Z) → 20:47:58 +07:00 |
| Commit (from `/version`) | `9f405cb21db65802a6583e0da2428f8ce047fc98` (merge of PR #31) |
| Worker | 1 process, `WORKER_CONCURRENCY=2`; sandbox minimums on |

Script output (exactly as printed):

```
# LeeTKOB load test — 2026-12-23T13:44:02.952Z
target https://20.44.181.81.sslip.io · commit 9f405cb21db65802a6583e0da2428f8ce047fc98
lab 13 created (deadline 2026-12-23T14:44:03.630Z)
80 students signed in
all 80 sent within 4.94 s

accepted (201)            80/80
reached a final result    80/80  {"accepted":80}
still waiting at timeout  0
failed                    0  {"refusedByServer":[],"systemError":[]}
HTTP statuses seen        {"201":80} (retried: 0)
created twice             0
submit → result           p50 109.72 s · p95 215.49 s
queue drained after       229.31 s (from the first send)
reached the model         79
model calls               79 {"ok":56,"error":23}
model cost (this lab)     0.017472800000000004 USD of cap 0.5 USD
unsure verdicts           23/158
```

Model calls of run 2 (`calls.jsonl`, lines from 13:44Z on):

```
$ sudo awk -F'"at":"' '$2 >= "2026-12-23T13:44"' /var/lib/leetkob/calls.jsonl | grep -o '"error":"[^"]*"' | sort | uniq -c
     23 "error":"the model provider answered HTTP 429"
$ sudo awk -F'"at":"' '$2 >= "2026-12-23T13:44"' /var/lib/leetkob/calls.jsonl | grep -o '"retries":[0-9]*' | sort | uniq -c
     38 "retries":0
     14 "retries":1
      5 "retries":2
```

Dashboard during the run: [`run2-dashboard-mid.png`](run2-dashboard-mid.png) (20:46:04: queue 38, 2 running,
oldest job 114 s) and [`run2-dashboard.png`](run2-dashboard.png) (20:47:59: queue 1, judge p50 1.07 s,
submit → result p50 108.9 s / p95 214.8 s, 79 model calls / 23 errors, model latency p50 2.97 s /
p95 11.18 s, unsure 14.6% all `model-error`, SLO 26.3%, alert FIRING since 20:45:33). VM: CPU at most
~45% busy, I/O wait up to 17%, memory at most 954 MiB ([`run2-top.png`](run2-top.png)).
Alert history (ntfy): [`alerts-ntfy.png`](alerts-ntfy.png) — FIRING 20:19, RESOLVED 20:33, FIRING 20:45.

| | Run 1 | Run 2 |
|---|---|---|
| Accepted / reached a final result | 80/80 · 80/80 | 80/80 · 80/80 |
| Failed / created twice / 5xx | 0 / 0 / 0 | 0 / 0 / 0 |
| Submit → result p50 / p95 | 143.95 s / 255.58 s | 109.72 s / 215.49 s |
| Queue drained after | 272.45 s | 229.31 s |
| Model calls ok / error | 66 / 14 (503 and 429) | 56 / 23 (all 429) |
| Calls saved by a retry | — (no retry) | 19 (14 after 1 retry, 5 after 2) |
| Unsure verdicts | 14 / 160 | 23 / 158 |
| Model cost (this lab) | 0.0205 USD | 0.0175 USD |

## What run 2 tells us

- The change helped less than we expected. We expected the drain time to roughly halve with two jobs at
  once; it went from 272 s to 229 s (−16%), and p50 from 144 s to 110 s (−24%).
- **The retries worked for 503**: run 2 had no 503 left, and 19 calls answered only after a retry. **They
  did not fix 429**: with two jobs at once the worker called the model about twice as often, the free tier's
  rate limit answered 429 more often (23 calls still failed after their retries), and a job waiting between
  retries keeps its worker slot (model latency p95 rose from 6.6 s to 11.2 s).
- So after the single worker, **the next limit is the model provider's rate limit**, not the machine (CPU
  about half busy, memory under a quarter). The SLO (95% judged within 60 s) is still not met under an
  80-submission burst; the alert fired again at 20:45:33, as it should.
- Not done (see the post-mortem's follow-ups): store the judge result and free the worker before the model
  review (the SLO is about the judge result, which does not need the model), and pace model calls to the
  provider's rate limit instead of retrying blindly.
