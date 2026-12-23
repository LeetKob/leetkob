// Contract tests for docs/contract/appeals.md (PA#5 criterion 2, walkthrough steps 2, 5 and 6), the
// version endpoint and the ops pages' access rule (criterion 1 and 3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../helpers/server.ts';
import { seed, TOKENS, LAB } from '../helpers/seed.ts';

const PROBLEM = 'https://leetkob.example/problems/';
type Srv = Awaited<ReturnType<typeof startServer>>;

const ALICE_SUB = 7001; // C1 violation (deduction 3) → mark 7
const BOB_SUB = 7002; // compliant → mark 10

function setup(srv: Srv) {
  seed(srv.db);
  const at = new Date().toISOString();
  srv.db.exec(`
    INSERT INTO lab_constraints (lab_id, constraint_id, position, text, deduction) VALUES
      (${LAB.open}, 'C1', 0, 'Do not call \`std::sort\`.', 3),
      (${LAB.open}, 'C2', 1, 'Sort with a merge sort you wrote yourself.', 4);
    INSERT INTO submissions (id, lab_id, student_id, language, code, code_bytes, status, submitted_at) VALUES
      (${ALICE_SUB}, ${LAB.open}, 1001, 'cpp', 'int main() {}', 13, 'accepted', '${at}'),
      (${BOB_SUB},   ${LAB.open}, 1002, 'cpp', 'int main() {}', 13, 'accepted', '${at}');
  `);
  const v = srv.db.prepare(
    `INSERT INTO constraint_verdicts (submission_id, constraint_id, verdict, evidence_json, source, created_at,
       reviewed_verdict, reviewed_by, reviewed_at)
     VALUES (?, ?, ?, '[]', 'model', ?, ?, 2001, ?)`,
  );
  v.run(ALICE_SUB, 'C1', 'violation', at, 'violation', at);
  v.run(ALICE_SUB, 'C2', 'pass', at, 'pass', at);
  v.run(BOB_SUB, 'C1', 'pass', at, 'pass', at);
  v.run(BOB_SUB, 'C2', 'pass', at, 'pass', at);
}

const call = (srv: Srv, method: string, path: string, token?: string, body?: unknown) =>
  fetch(srv.base + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const REASON = 'I sorted with my own merge function; line 12 is a comment, not a call.';

test('appeals follow FAQ-12/13/14: refused before Publish, once per deduction, decided with a reason, reopened by the TA', async () => {
  const srv = await startServer();
  try {
    setup(srv);

    // Step 2: an appeal before Publish is refused.
    let r = await call(srv, 'POST', `/submissions/${ALICE_SUB}/appeals`, TOKENS.alice, {
      constraint: 'C1',
      reason: REASON,
    });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).type, PROBLEM + 'not-published');

    // Step 3: the TA publishes.
    r = await call(srv, 'POST', `/labs/${LAB.open}/publish`, TOKENS.tara);
    assert.equal(r.status, 200, await r.text());

    // Step 6: a student appealing another student's submission gets the same answer as "does not exist".
    r = await call(srv, 'POST', `/submissions/${ALICE_SUB}/appeals`, TOKENS.bob, {
      constraint: 'C1',
      reason: REASON,
    });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).type, PROBLEM + 'not-found');

    // Only a published deduction can be appealed, with a real reason.
    r = await call(srv, 'POST', `/submissions/${ALICE_SUB}/appeals`, TOKENS.alice, {
      constraint: 'C2',
      reason: REASON,
    });
    assert.equal(r.status, 422);
    assert.equal((await r.json()).type, PROBLEM + 'not-a-deduction');
    r = await call(srv, 'POST', `/submissions/${ALICE_SUB}/appeals`, TOKENS.alice, {
      constraint: 'C1',
      reason: 'no',
    });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).errors[0].pointer, '/reason');

    // Step 5: the student appeals; a second appeal of the same deduction is refused (FAQ-14).
    r = await call(srv, 'POST', `/submissions/${ALICE_SUB}/appeals`, TOKENS.alice, {
      constraint: 'C1',
      reason: REASON,
    });
    assert.equal(r.status, 201);
    const appeal = await r.json();
    assert.equal(appeal.status, 'pending');
    r = await call(srv, 'POST', `/submissions/${ALICE_SUB}/appeals`, TOKENS.alice, {
      constraint: 'C1',
      reason: REASON,
    });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).type, PROBLEM + 'appeal-exists');

    // A student cannot decide; the TA must give a reason.
    r = await call(srv, 'POST', `/appeals/${appeal.id}/decision`, TOKENS.alice, {
      decision: 'accept',
      reason: REASON,
    });
    assert.equal(r.status, 403);
    r = await call(srv, 'POST', `/appeals/${appeal.id}/decision`, TOKENS.tara, { decision: 'reject' });
    assert.equal(r.status, 400);

    // Reject with a reason: the student sees the reason and who decided.
    r = await call(srv, 'POST', `/appeals/${appeal.id}/decision`, TOKENS.tara, {
      decision: 'reject',
      reason: 'Line 12 calls std::sort on the input vector.',
    });
    assert.equal(r.status, 200);
    r = await call(srv, 'GET', `/submissions/${ALICE_SUB}/appeals`, TOKENS.alice);
    const mine = (await r.json()).appeals[0];
    assert.equal(mine.status, 'rejected');
    assert.equal(mine.decision.reason, 'Line 12 calls std::sort on the input vector.');
    assert.equal(mine.decision.by, 'Tara');

    // Deciding again is refused; the TA reopens (FAQ-12) and accepts: the published mark goes 7 → 10.
    r = await call(srv, 'POST', `/appeals/${appeal.id}/decision`, TOKENS.tara, {
      decision: 'accept',
      reason: REASON,
    });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).type, PROBLEM + 'appeal-not-pending');
    r = await call(srv, 'POST', `/appeals/${appeal.id}/reopen`, TOKENS.alice, {
      reason: 'Please look again at it.',
    });
    assert.equal(r.status, 403);
    r = await call(srv, 'POST', `/appeals/${appeal.id}/reopen`, TOKENS.tara, {
      reason: 'Re-read: line 12 is inside a comment.',
    });
    assert.equal(r.status, 200);
    r = await call(srv, 'POST', `/appeals/${appeal.id}/decision`, TOKENS.tara, {
      decision: 'accept',
      reason: 'The call on line 12 is commented out.',
    });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).mark, 10);

    r = await call(srv, 'GET', `/labs/${LAB.open}`, TOKENS.alice);
    const lab = await r.json();
    assert.equal(lab.publishedMark.mark, 10);
    assert.deepEqual(lab.publishedMark.deductions, []);

    r = await call(srv, 'GET', `/labs/${LAB.open}/appeals`, TOKENS.tara);
    const forTa = (await r.json()).appeals[0];
    assert.deepEqual(
      forTa.history.map((h: { action: string }) => h.action),
      ['submitted', 'rejected', 'reopened', 'accepted'],
    );
    const accepted = forTa.history[3];
    assert.equal(accepted.by, 'Tara');
    assert.equal(accepted.markBefore, 7);
    assert.equal(accepted.markAfter, 10);
    assert.ok(accepted.at);

    r = await call(srv, 'GET', `/labs/${LAB.open}/appeals`, TOKENS.alice);
    assert.equal(r.status, 403);
    r = await call(srv, 'GET', `/labs/${LAB.open}/appeals`, TOKENS.carol);
    assert.equal(r.status, 404);
  } finally {
    await srv.close();
  }
});

test('GET /version names the commit, and every API answer carries a trace id', async () => {
  const srv = await startServer();
  try {
    const r = await fetch(srv.base + '/version');
    assert.equal(r.status, 200);
    const v = await r.json();
    assert.equal(typeof v.commit, 'string');
    assert.match(r.headers.get('x-trace-id') ?? '', /^[0-9a-f]{32}$/);
  } finally {
    await srv.close();
  }
});

test('/ops answers only with the read-only Basic credentials', async () => {
  const before = process.env.OPS_PASSWORD;
  const srv = await startServer();
  try {
    delete process.env.OPS_PASSWORD;
    assert.equal((await fetch(srv.base + '/ops/api/metrics')).status, 404);
    process.env.OPS_PASSWORD = 'test-ops-password';
    assert.equal((await fetch(srv.base + '/ops/api/metrics')).status, 401);
    const auth = { authorization: 'Basic ' + Buffer.from('ops:test-ops-password').toString('base64') };
    const m = await fetch(srv.base + '/ops/api/metrics?minutes=5', { headers: auth });
    assert.equal(m.status, 200);
    const body = await m.json();
    assert.equal(body.series.length, 5);
    assert.ok('queue' in body && 'model' in body && 'slo' in body);
  } finally {
    if (before === undefined) delete process.env.OPS_PASSWORD;
    else process.env.OPS_PASSWORD = before;
    await srv.close();
  }
});
