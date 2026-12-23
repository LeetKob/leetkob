// LeeTKOB load test (PA#5 criterion 4): 80 different students each submit once to the same lab, all 80
// sent within SPREAD_MS (default 5 s, the rubric allows 10 s). Then it waits for every judge result and
// reports what the rubric asks for. No dependencies: Node 22 only. Runs in load/Dockerfile.
//
// Environment (only the base URL and credentials):
//   BASE_URL            e.g. https://20.44.181.81.sslip.io
//   TA_USERNAME / TA_PASSWORD     a TA of CLASS_ID (creates the lab)
//   CLASS_ID            the class the load students are enrolled in
//   STUDENT_PREFIX      usernames are <prefix>01 … <prefix>80 (default loadstudent)
//   STUDENT_PASSWORD    the password the 80 load students share
//   OPS_USER / OPS_PASSWORD       optional: read-only ops account, to read model calls and cost
//   STUDENTS=80  SPREAD_MS=5000  TIMEOUT_MIN=14  POLL_MS=1000
const env = process.env;
const BASE = (env.BASE_URL || '').replace(/\/$/, '');
const N = Number(env.STUDENTS || 80);
const SPREAD_MS = Number(env.SPREAD_MS || 5000);
const TIMEOUT_MS = Number(env.TIMEOUT_MIN || 14) * 60_000;
const POLL_MS = Number(env.POLL_MS || 1000);
const PREFIX = env.STUDENT_PREFIX || 'loadstudent';
for (const k of ['BASE_URL', 'TA_USERNAME', 'TA_PASSWORD', 'CLASS_ID', 'STUDENT_PASSWORD']) {
  if (!env[k]) {
    console.error(`missing ${k}`);
    process.exit(2);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const sec = (ms) => (ms == null ? 'n/a' : `${(ms / 1000).toFixed(2)} s`);

async function api(method, path, { token, body, headers = {} } = {}) {
  const started = Date.now();
  try {
    const res = await fetch(BASE + path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    return {
      status: res.status,
      body: json,
      ms: Date.now() - started,
      traceId: res.headers.get('x-trace-id'),
    };
  } catch (err) {
    return { status: 0, body: { detail: err.name }, ms: Date.now() - started };
  }
}

async function login(username, password) {
  const r = await api('POST', '/auth/login', { body: { username, password } });
  if (r.status !== 200) throw new Error(`login ${username}: HTTP ${r.status} ${r.body?.detail ?? ''}`);
  return r.body.token;
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k], k);
      }
    }),
  );
  return out;
}

// The lab: sum of n numbers. C1 is decided by a hard rule (ban list), C2 by the model.
const LAB = {
  statement: 'Read n, then n integers. Print their sum.',
  tests: [
    { input: '3\n1 2 3\n', output: '6\n' },
    { input: '5\n10 -2 7 0 5\n', output: '20\n' },
  ],
  constraints: [
    { id: 'C1', text: 'Do not use `std::accumulate`.', deduction: 3 },
    { id: 'C2', text: 'Add the numbers with a loop you wrote yourself.', deduction: 2 },
  ],
};
const solution = (i) => `#include <iostream>
// load test submission ${i}
int main() {
  int n;
  std::cin >> n;
  long long sum = 0;
  for (int k = 0; k < n; ++k) {
    long long x;
    std::cin >> x;
    sum += x;
  }
  std::cout << sum << "\\n";
  return 0;
}
`;

async function main() {
  const runStarted = new Date();
  const version = await api('GET', '/version');
  console.log(`# LeeTKOB load test — ${runStarted.toISOString()}`);
  console.log(
    `target ${BASE} · commit ${version.body?.commit ?? 'unknown'} ${(version.body?.tags ?? []).join(',')}`,
  );

  const taToken = await login(env.TA_USERNAME, env.TA_PASSWORD);
  const deadlineAt = new Date(Date.now() + 60 * 60_000).toISOString();
  const lab = await api('POST', `/classes/${env.CLASS_ID}/labs`, {
    token: taToken,
    body: { title: `Load test ${runStarted.toISOString()}`, deadlineAt, ...LAB },
  });
  if (lab.status !== 201) throw new Error(`create lab: HTTP ${lab.status} ${JSON.stringify(lab.body)}`);
  const labId = lab.body.id;
  console.log(`lab ${labId} created (deadline ${deadlineAt})`);

  const students = Array.from({ length: N }, (_, i) => `${PREFIX}${String(i + 1).padStart(2, '0')}`);
  const tokens = await pool(students, 10, (u) => login(u, env.STUDENT_PASSWORD));
  console.log(`${tokens.length} students signed in`);

  // The burst: student i sends at start + i * SPREAD_MS / N. A 429, a 409 in-flight, a 5xx or a network
  // error is retried with the SAME Idempotency-Key, so a retry can never create a second submission.
  const burstStart = Date.now();
  const results = await Promise.all(
    tokens.map(async (token, i) => {
      await sleep(Math.round((i * SPREAD_MS) / N));
      const key = `load-${runStarted.getTime()}-${i}`;
      const sentAt = Date.now();
      const statuses = [];
      for (let attempt = 1; attempt <= 12; attempt++) {
        const r = await api('POST', `/labs/${labId}/submissions`, {
          token,
          body: { language: 'cpp', code: solution(i) },
          headers: { 'idempotency-key': key },
        });
        statuses.push(r.status);
        if (r.status === 201) return { i, token, sentAt, statuses, id: r.body.id, traceId: r.traceId };
        if (![0, 409, 429, 500, 502, 503, 504].includes(r.status)) break;
        await sleep(Math.min(8000, 500 * 2 ** (attempt - 1)));
      }
      return { i, token, sentAt, statuses, id: null };
    }),
  );
  const lastSent = Math.max(...results.map((r) => r.sentAt));
  console.log(`all ${N} sent within ${((lastSent - burstStart) / 1000).toFixed(2)} s`);

  // Wait for every judge result.
  const accepted = results.filter((r) => r.id);
  const pending = new Set(accepted);
  const deadline = burstStart + TIMEOUT_MS;
  while (pending.size && Date.now() < deadline) {
    await pool([...pending], 20, async (r) => {
      const s = await api('GET', `/submissions/${r.id}`, { token: r.token });
      if (s.status === 200 && !['queued', 'judging'].includes(s.body.status)) {
        r.final = s.body.status;
        r.resultAt = Date.now();
        pending.delete(r);
      }
    });
    if (pending.size) await sleep(POLL_MS);
  }

  // Created twice? Each student lists their own submissions in this lab.
  const counts = await pool(results, 10, async (r) => {
    const l = await api('GET', `/labs/${labId}`, { token: r.token });
    return l.status === 200 ? l.body.mySubmissions.length : null;
  });
  const duplicates = counts.filter((c) => c !== null && c > 1).length;

  let model = null;
  if (env.OPS_PASSWORD) {
    const auth = 'Basic ' + Buffer.from(`${env.OPS_USER || 'ops'}:${env.OPS_PASSWORD}`).toString('base64');
    const m = await api('GET', `/ops/api/labs/${labId}`, { headers: { authorization: auth } });
    if (m.status === 200) model = m.body;
  }

  const done = accepted.filter((r) => r.final);
  const latencies = done.map((r) => r.resultAt - r.sentAt);
  const finalStatuses = done.reduce((a, r) => ((a[r.final] = (a[r.final] ?? 0) + 1), a), {});
  const refused = results.filter((r) => !r.id);
  const httpSeen = results.flatMap((r) => r.statuses).reduce((a, s) => ((a[s] = (a[s] ?? 0) + 1), a), {});
  const drainMs = done.length ? Math.max(...done.map((r) => r.resultAt)) - burstStart : null;
  const report = {
    startedAt: runStarted.toISOString(),
    baseUrl: BASE,
    commit: version.body?.commit ?? null,
    labId,
    students: N,
    sentWithinSec: (lastSent - burstStart) / 1000,
    accepted: accepted.length,
    reachedFinalResult: done.length,
    stillWaitingAtTimeout: pending.size,
    failed: refused.length + done.filter((r) => r.final === 'system_error').length,
    failedDetail: {
      refusedByServer: refused.map((r) => ({ student: r.i + 1, statuses: r.statuses })),
      systemError: done.filter((r) => r.final === 'system_error').map((r) => r.id),
    },
    httpStatusesSeen: httpSeen,
    retried: results.filter((r) => r.statuses.length > 1).length,
    createdTwice: duplicates,
    finalStatuses,
    submitToResultP50Sec: pct(latencies, 50) / 1000,
    submitToResultP95Sec: pct(latencies, 95) / 1000,
    queueDrainSec: drainMs == null ? null : drainMs / 1000,
    reachedModel: model ? model.submissionsReachedModel : 'n/a (no OPS_PASSWORD)',
    modelCalls: model ? model.modelCalls : 'n/a',
    modelCallsByOutcome: model ? model.modelCallsByOutcome : 'n/a',
    modelCostUsd: model ? model.spentUsd : 'n/a',
    labCostCapUsd: model ? model.capUsd : 'n/a',
    unsureVerdicts: model ? `${model.unsure}/${model.verdicts}` : 'n/a',
    sampleTraceIds: accepted.slice(0, 3).map((r) => ({ submission: r.id, traceId: r.traceId })),
    finishedAt: new Date().toISOString(),
  };

  console.log('');
  console.log(`accepted (201)            ${report.accepted}/${N}`);
  console.log(
    `reached a final result    ${report.reachedFinalResult}/${report.accepted}  ${JSON.stringify(finalStatuses)}`,
  );
  console.log(`still waiting at timeout  ${report.stillWaitingAtTimeout}`);
  console.log(`failed                    ${report.failed}  ${JSON.stringify(report.failedDetail)}`);
  console.log(`HTTP statuses seen        ${JSON.stringify(httpSeen)} (retried: ${report.retried})`);
  console.log(`created twice             ${duplicates}`);
  console.log(`submit → result           p50 ${sec(pct(latencies, 50))} · p95 ${sec(pct(latencies, 95))}`);
  console.log(`queue drained after       ${sec(drainMs)} (from the first send)`);
  console.log(`reached the model         ${report.reachedModel}`);
  console.log(
    `model calls               ${JSON.stringify(report.modelCalls)} ${JSON.stringify(report.modelCallsByOutcome)}`,
  );
  console.log(`model cost (this lab)     ${report.modelCostUsd} USD of cap ${report.labCostCapUsd} USD`);
  console.log(`unsure verdicts           ${report.unsureVerdicts}`);
  console.log('');
  console.log('JSON ' + JSON.stringify(report));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
