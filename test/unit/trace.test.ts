// PA#5 criterion 3: one submission's trace runs from the HTTP request through the queue into the worker,
// the sandbox, the hard rules and the stored verdicts; every log line can be found by its submission id;
// the SLO alert fires and resolves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../helpers/server.ts';
import { seed, TOKENS, LAB } from '../helpers/seed.ts';
import { fakeJudge } from '../helpers/fakes.ts';
import { initObs } from '../../src/obs.ts';
import { runOnce } from '../../src/worker.ts';
import { createReview } from '../../src/checker/review.ts';
import { evaluateAlerts } from '../../src/alerts.ts';

test('a submission is one trace from POST to stored verdict, and its log lines share its id', async () => {
  const srv = await startServer();
  try {
    seed(srv.db);
    initObs(srv.db, 'test');
    srv.db.exec(`
      INSERT INTO lab_tests (lab_id, idx, input, expected_output) VALUES (${LAB.open}, 0, '1', '1');
      INSERT INTO lab_constraints (lab_id, constraint_id, position, text, deduction) VALUES
        (${LAB.open}, 'C1', 0, 'Do not call \`std::sort\`.', 3);
    `);
    const r = await fetch(`${srv.base}/labs/${LAB.open}/submissions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TOKENS.alice}`,
        'idempotency-key': 'trace-1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ language: 'cpp', code: '#include <algorithm>\nint main(){}' }),
    });
    assert.equal(r.status, 201);
    const { id } = await r.json();
    const traceId = r.headers.get('x-trace-id');
    await new Promise((res) => setTimeout(res, 50)); // the http span is written on 'finish'

    const deps = { judge: fakeJudge(), review: createReview(), modelOff: true };
    assert.equal(await runOnce(srv.db, deps, 'w-test'), true);

    const spans = srv.db
      .prepare('SELECT name, parent_id, span_id FROM obs_spans WHERE trace_id = ?')
      .all(traceId) as { name: string; parent_id: string | null; span_id: string }[];
    const names = spans.map((s) => s.name);
    for (const n of [
      'http',
      'queue.enqueue',
      'queue.wait',
      'worker.job',
      'judge.sandbox',
      'checker.review',
      'checker.hard-rules',
      'db.store-verdicts',
    ]) {
      assert.ok(names.includes(n), `missing span ${n} in ${names.join(',')}`);
    }
    const byId = new Map(spans.map((s) => [s.span_id, s]));
    const http = spans.find((s) => s.name === 'http')!;
    assert.equal(byId.get(spans.find((s) => s.name === 'queue.enqueue')!.parent_id!)?.name, 'http');
    assert.equal(
      byId.get(spans.find((s) => s.name === 'checker.hard-rules')!.parent_id!)?.name,
      'checker.review',
    );
    assert.equal(http.parent_id, null);

    const msgs = (
      srv.db.prepare('SELECT msg FROM obs_logs WHERE submission_id = ?').all(id) as { msg: string }[]
    ).map((l) => l.msg);
    for (const m of ['submission created', 'http request', 'job claimed', 'judged', 'verdicts stored']) {
      assert.ok(msgs.includes(m), `missing log "${m}" in ${msgs.join(',')}`);
    }
    // No line carries the source code.
    const all = srv.db
      .prepare('SELECT fields_json FROM obs_logs')
      .all()
      .map((l) => String(l.fields_json))
      .join('\n');
    assert.ok(!all.includes('#include'));
  } finally {
    await srv.close();
  }
});

test('the SLO alert fires when fewer than 95% are judged within 60 s, and resolves after', async () => {
  const srv = await startServer();
  try {
    seed(srv.db);
    initObs(srv.db, 'test');
    const now = Date.now();
    const ins = srv.db.prepare(
      `INSERT INTO submissions (id, lab_id, student_id, language, code, code_bytes, status, submitted_at) VALUES (?, ${LAB.open}, 1001, 'cpp', 'x', 1, 'queued', ?)`,
    );
    for (let i = 0; i < 6; i++) ins.run(8000 + i, new Date(now - 120_000).toISOString()); // waited 2 min, not judged
    assert.equal(await evaluateAlerts(srv.db, now), 'firing');
    assert.equal(await evaluateAlerts(srv.db, now), 'firing'); // no second row while still firing
    const j = srv.db.prepare(
      `INSERT INTO judge_results (submission_id, status, tests_json, judged_at) VALUES (?, 'accepted', '[]', ?)`,
    );
    for (let i = 0; i < 6; i++) j.run(8000 + i, new Date(now - 119_000).toISOString());
    assert.equal(await evaluateAlerts(srv.db, now), 'ok');
    const states = srv.db
      .prepare('SELECT state FROM obs_alerts ORDER BY id')
      .all()
      .map((a) => a.state);
    assert.deepEqual(states, ['firing', 'resolved']);
  } finally {
    await srv.close();
  }
});
