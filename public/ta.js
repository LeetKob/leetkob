'use strict';

const { el, fill } = Lk;
let tests = [];

document.getElementById('constraints').value = JSON.stringify(
  [
    { id: 'C1', text: 'Do not call a library sort function: `std::sort`, `std::stable_sort`.', deduction: 3 },
    { id: 'C2', text: 'Sort with a merge sort you wrote yourself.', deduction: 4 },
  ],
  null,
  2,
);

async function loadLabs() {
  const res = await Lk.api('GET', '/labs');
  if (!res.ok) return Lk.showError('labs', res);
  if (res.body.labs.length === 0) return fill('labs', 'No labs yet. Create one below.');
  const classes = [...new Set(res.body.labs.map((l) => l.classId))];
  if (classes.length > 0 && !document.getElementById('class-id').value) {
    document.getElementById('class-id').value = classes[0];
  }
  fill(
    'labs',
    el(
      'table',
      {},
      el('tr', {}, el('th', {}, 'Lab'), el('th', {}, 'Class'), el('th', {}, 'Deadline'), el('th', {}, '')),
      res.body.labs.map((l) =>
        el(
          'tr',
          {},
          el('td', {}, `#${l.id} ${l.title}`),
          el('td', {}, `${l.className} (id ${l.classId})`),
          el('td', {}, Lk.when(l.deadlineAt)),
          el(
            'td',
            {},
            el(
              'button',
              { type: 'button', className: 'link', on: { click: () => openQueue(l) } },
              'Review queue',
            ),
          ),
        ),
      ),
    ),
  );
}

async function decideItem(lab, item, verdict) {
  const res = await Lk.api('PUT', `/labs/${lab.id}/review-queue/${item.submissionId}/${item.constraint}`, {
    verdict,
  });
  if (!res.ok) return Lk.showError('publish-message', res);
  fill('publish-message', '');
  await openQueue(lab);
}

async function publishLab(lab) {
  const res = await Lk.api('POST', `/labs/${lab.id}/publish`);
  if (!res.ok) return Lk.showError('publish-message', res);
  fill(
    'publish-message',
    el('p', { className: 'v-pass' }, `Published marks for ${res.body.studentCount} student(s).`),
  );
  await openQueue(lab);
}

async function openQueue(lab) {
  const res = await Lk.api('GET', `/labs/${lab.id}/review-queue`);
  document.getElementById('queue-section').hidden = false;
  fill('queue-title', `Review queue — ${lab.title}`);
  if (!res.ok) return Lk.showError('queue', res);
  const q = res.body;
  fill(
    'queue-meta',
    `${q.countedSubmissions} counted submissions (${q.pendingSubmissions} not reviewed yet) · ${q.passVerdicts} pass verdicts, ${q.sampledPass} sampled · ${q.unreviewedCount} unreviewed` +
      (q.publishedAt ? ` · published ${Lk.when(q.publishedAt)}` : ' · not published yet'),
  );
  fill(
    'queue-actions',
    q.publishedAt
      ? el('p', { className: 'v-pass' }, `Marks published at ${Lk.when(q.publishedAt)}.`)
      : el('button', { type: 'button', on: { click: () => publishLab(lab) } }, 'Publish marks'),
  );
  openAppeals(lab);
  if (q.items.length === 0) return fill('queue', el('p', { className: 'muted' }, 'Nothing to review yet.'));
  fill(
    'queue',
    el(
      'table',
      {},
      el(
        'tr',
        {},
        [
          'Student',
          'Submission',
          'Constraint',
          'Deduction',
          'Verdict',
          'Source',
          'Evidence',
          'Why',
          'TA decision',
        ].map((h) => el('th', {}, h)),
      ),
      q.items.map((i) =>
        el(
          'tr',
          {},
          el('td', {}, i.studentName),
          el(
            'td',
            {},
            el(
              'button',
              { type: 'button', className: 'link', on: { click: () => openSubmission(i.submissionId) } },
              `#${i.submissionId}`,
            ),
          ),
          el('td', {}, `${i.constraint}: ${i.text}`),
          el('td', {}, String(i.deduction)),
          el('td', { className: `v-${i.verdict}` }, i.verdict + (i.inSample ? ' (sample)' : '')),
          el('td', {}, i.source),
          el(
            'td',
            {},
            i.evidence.map((e) => el('div', {}, el('code', {}, `${e.line}: ${e.text.trim()}`))),
          ),
          el('td', {}, [i.unsureReason, i.reason].filter(Boolean).join(' — ')),
          el(
            'td',
            {},
            i.reviewedVerdict
              ? el('span', { className: `v-${i.reviewedVerdict}` }, `${i.reviewedVerdict} `)
              : el('span', { className: 'muted' }, 'pending '),
            q.publishedAt
              ? null
              : [
                  el(
                    'button',
                    { type: 'button', className: 'link', on: { click: () => decideItem(lab, i, 'pass') } },
                    'Pass',
                  ),
                  ' / ',
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'link',
                      on: { click: () => decideItem(lab, i, 'violation') },
                    },
                    'Violation',
                  ),
                ],
          ),
        ),
      ),
    ),
  );
}

async function openSubmission(id) {
  const res = await Lk.api('GET', `/submissions/${id}`);
  document.getElementById('submission-section').hidden = false;
  fill('submission-title', `Submission #${id}`);
  if (!res.ok) return Lk.showError('submission', res);
  const s = res.body;
  const evidenceLines = (s.review?.verdicts || []).flatMap((v) => v.evidence.map((e) => e.line));
  fill(
    'submission',
    el(
      'p',
      {},
      `Student ${s.studentId} · ${Lk.when(s.submittedAt)} · status `,
      el('span', { className: `v-${s.status}` }, s.status),
    ),
    s.result?.tests?.length
      ? el(
          'p',
          {},
          'Tests: ',
          s.result.tests.map((t) => el('span', { className: `v-${t.verdict}` }, `${t.verdict} `)),
        )
      : null,
    el('p', { className: 'muted' }, `Review: ${s.review?.state ?? '—'}`),
    Lk.codeBlock(s.code, evidenceLines),
  );
}

document.getElementById('tests').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  const byName = new Map();
  for (const f of files) {
    const m = /^(.*)\.(in|out)$/.exec(f.name);
    if (!m) continue;
    const entry = byName.get(m[1]) || {};
    entry[m[2]] = await f.text();
    byName.set(m[1], entry);
  }
  const names = [...byName.keys()].sort();
  tests = names
    .filter((n) => byName.get(n).in !== undefined && byName.get(n).out !== undefined)
    .map((n) => ({
      input: byName.get(n).in,
      output: byName.get(n).out,
    }));
  const unpaired = names.filter((n) => byName.get(n).in === undefined || byName.get(n).out === undefined);
  fill(
    'tests-info',
    `${tests.length} tests` + (unpaired.length ? ` · without a pair: ${unpaired.join(', ')}` : ''),
  );
});

document.getElementById('create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  let constraints;
  try {
    constraints = JSON.parse(document.getElementById('constraints').value || '[]');
  } catch {
    return fill('create-message', el('div', { className: 'error' }, 'Constraints are not valid JSON.'));
  }
  const local = document.getElementById('deadline').value;
  const res = await Lk.api('POST', `/classes/${document.getElementById('class-id').value}/labs`, {
    title: document.getElementById('title').value,
    statement: document.getElementById('statement').value,
    deadlineAt: local ? new Date(local).toISOString() : '',
    limits: {
      cpuMs: Number(document.getElementById('cpu').value),
      memoryMb: Number(document.getElementById('memory').value),
    },
    tests,
    constraints,
  });
  if (!res.ok) return Lk.showError('create-message', res);
  fill(
    'create-message',
    el(
      'p',
      {},
      `Lab #${res.body.id} created with ${res.body.testCount} tests and ${res.body.constraints.length} constraints.`,
    ),
  );
  await loadLabs();
});

if (Lk.requireRole('ta', 'admin')) loadLabs();

// Appeals (docs/contract/appeals.md): list, accept / reject with a reason, reopen a rejected one.
function appealHistory(a) {
  return el(
    'ul',
    { className: 'muted' },
    a.history.map((h) =>
      el(
        'li',
        {},
        `${Lk.when(h.at)} · ${h.action} by ${h.by} (${h.byRole})` +
          (h.markBefore !== null ? ` · mark ${h.markBefore} → ${h.markAfter}` : '') +
          (h.reason ? ` · “${h.reason}”` : ''),
      ),
    ),
  );
}

async function actOnAppeal(lab, a, path, body) {
  const res = await Lk.api('POST', `/appeals/${a.id}/${path}`, body);
  if (!res.ok) return Lk.showError('appeals-message', res);
  fill('appeals-message', el('p', { className: 'v-pass' }, `Appeal #${a.id} is now ${res.body.status}.`));
  await openAppeals(lab);
}

async function openAppeals(lab) {
  document.getElementById('appeals-section').hidden = false;
  fill('appeals-title', `Appeals — ${lab.title}`);
  const res = await Lk.api('GET', `/labs/${lab.id}/appeals`);
  if (!res.ok) return Lk.showError('appeals', res);
  if (res.body.appeals.length === 0) return fill('appeals', el('p', { className: 'muted' }, 'No appeals.'));
  fill(
    'appeals',
    res.body.appeals.map((a) => {
      const reason = el('textarea', {
        rows: 2,
        placeholder: 'Your reason (required, at least 10 characters)',
      });
      const actions =
        a.status === 'pending'
          ? [
              el(
                'button',
                {
                  type: 'button',
                  on: {
                    click: () =>
                      actOnAppeal(lab, a, 'decision', { decision: 'accept', reason: reason.value }),
                  },
                },
                'Accept',
              ),
              el(
                'button',
                {
                  type: 'button',
                  on: {
                    click: () =>
                      actOnAppeal(lab, a, 'decision', { decision: 'reject', reason: reason.value }),
                  },
                },
                'Reject',
              ),
            ]
          : a.status === 'rejected'
            ? [
                el(
                  'button',
                  {
                    type: 'button',
                    on: { click: () => actOnAppeal(lab, a, 'reopen', { reason: reason.value }) },
                  },
                  'Reopen',
                ),
              ]
            : [];
      return el(
        'div',
        { className: 'notice' },
        el(
          'p',
          {},
          `#${a.id} · ${a.studentName} · submission #${a.submissionId} · constraint ${a.constraint} · `,
          el(
            'b',
            {
              className: `v-${a.status === 'accepted' ? 'pass' : a.status === 'rejected' ? 'violation' : 'unsure'}`,
            },
            a.status,
          ),
        ),
        el('p', {}, `Student: “${a.reason}”`),
        a.decision
          ? el('p', {}, `Decision by ${a.decision.by} at ${Lk.when(a.decision.at)}: “${a.decision.reason}”`)
          : null,
        appealHistory(a),
        actions.length ? reason : null,
        actions,
      );
    }),
  );
}
