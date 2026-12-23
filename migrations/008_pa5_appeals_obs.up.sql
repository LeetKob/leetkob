-- PA#5: appeals (FAQ-12, FAQ-13, FAQ-14) and what the system records about itself (logs, spans, alerts).

-- One appeal per deduction (FAQ-13: per deduction; FAQ-14: once). The UNIQUE key enforces "once".
CREATE TABLE appeals (
  id              INTEGER PRIMARY KEY,
  lab_id          INTEGER NOT NULL REFERENCES labs(id),
  submission_id   INTEGER NOT NULL REFERENCES submissions(id),
  student_id      INTEGER NOT NULL REFERENCES users(id),
  constraint_id   TEXT    NOT NULL,
  reason          TEXT    NOT NULL,                 -- the student's explanation (FAQ-13: at least one sentence)
  status          TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  created_at      TEXT    NOT NULL,
  decided_by      INTEGER REFERENCES users(id),
  decided_at      TEXT,
  decision_reason TEXT,                             -- FAQ-13: the TA always gives a reason
  UNIQUE (submission_id, constraint_id)
);
CREATE INDEX appeals_lab ON appeals (lab_id, status);

-- The record of every step of an appeal: who, when, why, and the mark before and after (FAQ-12: the
-- log keeps the old mark). Rows are only ever inserted.
CREATE TABLE appeal_events (
  id          INTEGER PRIMARY KEY,
  appeal_id   INTEGER NOT NULL REFERENCES appeals(id),
  action      TEXT    NOT NULL CHECK (action IN ('submitted', 'accepted', 'rejected', 'reopened')),
  actor_id    INTEGER NOT NULL REFERENCES users(id),
  at          TEXT    NOT NULL,
  reason      TEXT,
  mark_before INTEGER,
  mark_after  INTEGER
);
CREATE INDEX appeal_events_appeal ON appeal_events (appeal_id);

-- The trace a submission's job belongs to: the HTTP request that created it starts the trace, the
-- worker continues it.
ALTER TABLE jobs ADD COLUMN trace_id TEXT;

-- Structured log lines (also written to stdout as JSON). Never code, prompts, names or student ids.
CREATE TABLE obs_logs (
  id            INTEGER PRIMARY KEY,
  time          TEXT    NOT NULL,
  level         TEXT    NOT NULL,
  service       TEXT    NOT NULL,
  msg           TEXT    NOT NULL,
  trace_id      TEXT,
  submission_id INTEGER,
  fields_json   TEXT    NOT NULL DEFAULT '{}'
);
CREATE INDEX obs_logs_submission ON obs_logs (submission_id);
CREATE INDEX obs_logs_trace ON obs_logs (trace_id);
CREATE INDEX obs_logs_time ON obs_logs (time);

-- Spans of a trace: HTTP request → enqueue → queue wait → worker job → sandbox → hard rules → model → store.
CREATE TABLE obs_spans (
  id            INTEGER PRIMARY KEY,
  trace_id      TEXT    NOT NULL,
  span_id       TEXT    NOT NULL,
  parent_id     TEXT,
  name          TEXT    NOT NULL,
  service       TEXT    NOT NULL,
  start_ms      INTEGER NOT NULL,                   -- epoch ms
  duration_ms   INTEGER NOT NULL,
  status        TEXT    NOT NULL DEFAULT 'ok',      -- ok | error
  submission_id INTEGER,
  attrs_json    TEXT    NOT NULL DEFAULT '{}'
);
CREATE INDEX obs_spans_trace ON obs_spans (trace_id);
CREATE INDEX obs_spans_name_start ON obs_spans (name, start_ms);
CREATE INDEX obs_spans_submission ON obs_spans (submission_id);

-- Alert history: a row each time a rule starts or stops firing.
CREATE TABLE obs_alerts (
  id       INTEGER PRIMARY KEY,
  rule     TEXT    NOT NULL,
  state    TEXT    NOT NULL CHECK (state IN ('firing', 'resolved')),
  at       TEXT    NOT NULL,
  value    REAL,
  detail   TEXT    NOT NULL,
  notified TEXT                                     -- 'webhook 200', 'webhook failed: …', or NULL (no webhook)
);
