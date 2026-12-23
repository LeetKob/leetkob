# Post-mortems

> TODO (team): write ONE real incident as `docs/postmortem/<YYYY-MM-DD>-<slug>.md` using the sections below,
> then delete this README's TODO lines and link the file from `PA5.md`. Every timeline entry needs evidence
> that a marker can open: a log line (`/ops` → "Find a submission" / "Latest errors and warnings", or
> `journalctl`), an alert row (`/ops` → "SLO and alert"), a commit, a CI run, a PR or a chat message.
> Times with time zone (+07:00). Commits rewritten after the event do not count. Do not invent anything.
>
> Candidates we have evidence for:
> - The first production load test, if the alert `judge-slo` fires because one worker judges one job at a
>   time (queue depth, oldest-job age and the `alert firing` line are all recorded by `/ops`).
> - PA#4: PR #27 blocked by a red `eval` gate, fixed by `51281c8` (CI run, PR, commits on GitHub).

## Template

```markdown
# <title>

<If you caused it on purpose to rehearse, say so on this first line.>

## 1. Summary
Two or three sentences.

## 2. Impact
Who was affected, how many, for how long; was any mark wrong at any point?

## 3. Timeline (+07:00)
| Time | Event | Evidence |
|---|---|---|
| HH:MM | first sign | log line / alert / CI run link |
| … | … | … |
| HH:MM | resolved | … |

## 4. Detection
How we found out, how long after it started, and whether the `judge-slo` alert would catch it today.

## 5. Root cause
The mechanism, with evidence (keep asking "why" past "human error").

## 6. Fix
The commit or PR, and the check that shows it worked (e.g. run 2 of the load test, alert resolved at …).

## 7. Follow-up
| Action | Owner | Status | Link |
|---|---|---|---|
| … | An / Toàn / Phong | done / open | … |
(At least one done and linked; at least one that changes how we would detect it: an alert, a metric, a test.)
```
