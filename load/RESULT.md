# Load test result — 80 submissions at once

> TODO (team): fill every TODO from your own runs. Paste the script output exactly as printed. Do not
> write a number you did not see. Delete this note when done.

Command (values in `ACCESS.md`; see `PA5.md` §4):

```bash
docker build -t leetkob-load load
docker run --rm -e BASE_URL=https://20.44.181.81.sslip.io -e TA_USERNAME=… -e TA_PASSWORD=… \
  -e CLASS_ID=… -e STUDENT_PREFIX=loadstudent -e STUDENT_PASSWORD=… -e OPS_USER=ops -e OPS_PASSWORD=… \
  leetkob-load
```

## Run 1 — before the change

| | |
|---|---|
| Date and time | TODO (e.g. 2026-12-23 20:10 +07:00) |
| URL | https://20.44.181.81.sslip.io |
| Commit (from `/version`) | TODO |
| Worker | 1 worker process, one job at a time; sandbox minimums on (`src/sandbox/runner.ts`) |
| Model | `gemini-3.5-flash-lite`, lab cost cap TODO USD |

Script output:

```
TODO: paste everything the script printed, from "# LeeTKOB load test" to the JSON line
```

Dashboard during the run (`/ops`, window 15 min): TODO `load/run1-dashboard.png`

## What saturated first

TODO: read it from the dashboard and the script output, e.g. "the judge worker: queue depth rose to 80 and
fell by about N per minute; the oldest queued job reached N s; CPU on the VM stayed at N% (`top`), memory
N GB of 2 GB; model calls had 0 errors/timeouts (no 429 from the provider). With one job at a time, judge
time (p50 N s) × 80 = the drain time we saw." Also: did the alert `judge-slo` fire (time)?
If the lab cost cap turned reviews into `unsure` (`unsure` reason `cost-cap`), say so here.

## What we changed because of it

TODO: e.g. "Applied commit <sha> (worker judges `WORKER_CONCURRENCY` jobs at once) and set
`WORKER_CONCURRENCY=2` in `/etc/leetkob/worker.env` — link: https://github.com/LeetKob/leetkob/commit/<sha>"

## Run 2 — after the change

| | |
|---|---|
| Date and time | TODO |
| Commit (from `/version`) | TODO (this is `pa5`) |

```
TODO: script output
```

Dashboard during the run: TODO `load/run2-dashboard.png`

| | Run 1 | Run 2 |
|---|---|---|
| Accepted / reached a final result | TODO | TODO |
| Failed (status) / created twice | TODO | TODO |
| Submit → result p50 / p95 | TODO | TODO |
| Queue drained after | TODO | TODO |
| Reached the model / model calls / cost USD | TODO | TODO |
