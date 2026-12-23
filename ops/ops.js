'use strict';
// The read-only ops dashboard. Data from /ops/api/* (src/ops.ts); text is only set with textContent.
const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) n[k] = v;
  for (const c of kids.flat())
    if (c != null) n.append(typeof c === 'object' ? c : document.createTextNode(String(c)));
  return n;
}
const fmtMs = (v) => (v == null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);
const pct = (v) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);
const usd = (v) => `$${Number(v).toFixed(4)}`;
async function get(path) {
  const r = await fetch(path, { credentials: 'same-origin' });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}
function tile(k, v, s, bad) {
  return el(
    'div',
    { className: 'tile' + (bad ? ' bad' : '') },
    el('div', { className: 'k' }, k),
    el('div', { className: 'v' }, v),
    el('div', { className: 's' }, s || ''),
  );
}
function spark(title, points, key, color) {
  const max = Math.max(1, ...points.map((p) => p[key]));
  const w = 300,
    h = 80,
    bw = w / Math.max(1, points.length);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h + 10}`);
  points.forEach((p, i) => {
    const r = document.createElementNS(ns, 'rect');
    const bh = (p[key] / max) * h;
    r.setAttribute('x', String(i * bw + 1));
    r.setAttribute('width', String(Math.max(1, bw - 2)));
    r.setAttribute('y', String(h - bh));
    r.setAttribute('height', String(bh));
    r.setAttribute('fill', color);
    const t = document.createElementNS(ns, 'title');
    t.textContent = `${new Date(p.t).toLocaleTimeString()}: ${p[key]}`;
    r.append(t);
    svg.append(r);
  });
  const lbl = document.createElementNS(ns, 'text');
  lbl.setAttribute('x', '2');
  lbl.setAttribute('y', String(h + 9));
  lbl.setAttribute('font-size', '9');
  lbl.setAttribute('fill', '#666');
  lbl.textContent = `max ${max} per minute`;
  svg.append(lbl);
  return el('div', { className: 'chart' }, el('h3', {}, title), svg);
}
async function loadMetrics() {
  const m = await get(`/ops/api/metrics?minutes=${$('minutes').value}`);
  $('version').textContent =
    `commit ${m.version.commit.slice(0, 12)}${m.version.tags.length ? ' (' + m.version.tags.join(', ') + ')' : ''} · started ${new Date(m.version.startedAt).toLocaleString()}`;
  $('generated').textContent = `updated ${new Date(m.generatedAt).toLocaleTimeString()} (every 10 s)`;
  const slo15 = m.slo.windows[0];
  $('tiles').replaceChildren(
    tile('Requests', `${m.http.perMinute}/min`, `${m.http.requests} in window · p95 ${fmtMs(m.http.p95Ms)}`),
    tile('Errors', `${m.http.errors5xx} × 5xx`, `${m.http.errors4xx} × 4xx`, m.http.errors5xx > 0),
    tile(
      'Queue depth',
      m.queue.depth,
      `${m.queue.queued} queued · ${m.queue.running} running`,
      m.queue.depth > 20,
    ),
    tile(
      'Oldest queued job',
      `${m.queue.oldestQueuedAgeSec} s`,
      'age of the oldest job not yet claimed',
      m.queue.oldestQueuedAgeSec > 60,
    ),
    tile('Judge time (sandbox)', fmtMs(m.judge.p50Ms), `p95 ${fmtMs(m.judge.p95Ms)} · ${m.judge.count} runs`),
    tile(
      'Submit → judge result',
      fmtMs(m.submitToResult.p50Ms),
      `p95 ${fmtMs(m.submitToResult.p95Ms)} · ${m.submitToResult.count} results`,
    ),
    tile(
      'Model calls',
      m.model.calls,
      `${m.model.errors} errors · ${m.model.timeouts} timeouts · ${m.model.skippedByCostCap} skipped by cap`,
      m.model.errors + m.model.timeouts > 0,
    ),
    tile('Model latency', fmtMs(m.model.p50Ms), `p95 ${fmtMs(m.model.p95Ms)}`),
    tile(
      'Unsure share',
      pct(m.verdicts.unsureShare),
      `${m.verdicts.unsure}/${m.verdicts.total} verdicts · ${Object.entries(m.verdicts.unsureReasons)
        .map(([k, v]) => `${k}:${v}`)
        .join(' ')}`,
    ),
    tile(
      'Model spend',
      usd(m.model.costUsd),
      `in window · total ${usd(m.spend.totalSpentUsd)}${m.spend.monthlyCapUsd != null ? ' of ' + usd(m.spend.monthlyCapUsd) + '/month' : ''}`,
    ),
    tile(
      'SLO (15 min)',
      pct(slo15.ratio),
      `${slo15.good}/${slo15.eligible} judged ≤ 60 s · target 95%`,
      slo15.ratio != null && slo15.ratio < 0.95,
    ),
    tile(
      'Alert judge-slo',
      m.slo.alert.state.toUpperCase(),
      m.slo.alert.last ? `last change ${new Date(m.slo.alert.last.at).toLocaleString()}` : 'never fired',
      m.slo.alert.state === 'firing',
    ),
  );
  $('charts').replaceChildren(
    spark('Requests per minute', m.series, 'requests', '#257de0'),
    spark('5xx per minute', m.series, 'errors5xx', '#c0392b'),
    spark('Queue depth (end of minute)', m.series, 'queueDepth', '#f47230'),
    spark('Submitted per minute', m.series, 'submitted', '#257de0'),
    spark('Judge results per minute', m.series, 'judged', '#2e8b57'),
  );
  $('slo').replaceChildren(
    el('p', {}, `Objective: ${m.slo.objective}.`),
    el(
      'table',
      {},
      el(
        'tr',
        {},
        el('th', {}, 'Window'),
        el('th', {}, 'Within 60 s'),
        el('th', {}, 'Eligible'),
        el('th', {}, 'Ratio'),
      ),
      m.slo.windows.map((w) =>
        el(
          'tr',
          {},
          el('td', {}, `${w.windowMinutes} min`),
          el('td', {}, w.good),
          el('td', {}, w.eligible),
          el('td', {}, pct(w.ratio)),
        ),
      ),
    ),
  );
  $('spend').replaceChildren(
    el(
      'table',
      {},
      el('tr', {}, el('th', {}, 'Lab'), el('th', {}, 'Spent'), el('th', {}, 'Cap'), el('th', {}, 'Used')),
      m.spend.labs.map((l) =>
        el(
          'tr',
          {},
          el('td', {}, `#${l.labId} ${l.title}`),
          el('td', {}, usd(l.spentUsd)),
          el('td', {}, usd(l.capUsd)),
          el('td', {}, pct(l.capUsd ? l.spentUsd / l.capUsd : null)),
        ),
      ),
    ),
  );
  const a = await get('/ops/api/alerts');
  $('alerts').replaceChildren(
    el(
      'p',
      {},
      `Alert ${a.rule}: fires when ${a.condition}. Evaluated by the worker every 30 s. Notification: ${a.webhookConfigured ? 'webhook configured' : 'no webhook (history below and error log line only)'}.`,
    ),
    a.history.length === 0
      ? el('p', { className: 'muted' }, 'No alert history yet.')
      : el(
          'table',
          {},
          el(
            'tr',
            {},
            el('th', {}, 'Time'),
            el('th', {}, 'State'),
            el('th', {}, 'Detail'),
            el('th', {}, 'Notified'),
          ),
          a.history.map((h) =>
            el(
              'tr',
              {},
              el('td', {}, new Date(h.at).toLocaleString() + ` (${h.at})`),
              el('td', { className: h.state === 'firing' ? 'lv-error' : '' }, h.state),
              el('td', {}, h.detail),
              el('td', {}, h.notified || '—'),
            ),
          ),
        ),
  );
}
function renderTrace(t) {
  if (!t.spans.length) return el('p', {}, 'No spans.');
  const t0 = Math.min(...t.spans.map((s) => s.startMs));
  const t1 = Math.max(...t.spans.map((s) => s.startMs + s.durationMs));
  const total = Math.max(1, t1 - t0);
  const depth = new Map();
  const byId = new Map(t.spans.map((s) => [s.spanId, s]));
  const d = (s) => {
    if (depth.has(s.spanId)) return depth.get(s.spanId);
    const p = s.parentId && byId.get(s.parentId);
    const v = p ? d(p) + 1 : 0;
    depth.set(s.spanId, v);
    return v;
  };
  return el(
    'div',
    {},
    el('p', {}, `Trace ${t.traceId} · ${t.spans.length} spans · ${fmtMs(total)} from first to last`),
    el(
      'table',
      { className: 'trace' },
      el(
        'tr',
        {},
        el('th', {}, 'Span'),
        el('th', {}, 'Service'),
        el('th', {}, 'Start'),
        el('th', {}, 'Duration'),
        el('th', { style: 'width:35%' }, 'Timeline'),
        el('th', {}, 'Attributes'),
      ),
      t.spans.map((s) => {
        const bar = el('div', { className: 'wf' });
        const span = el('span', { className: s.status === 'error' ? 'err' : '' });
        span.style.left = `${((s.startMs - t0) / total) * 100}%`;
        span.style.width = `${Math.max(0.5, (s.durationMs / total) * 100)}%`;
        bar.append(span);
        return el(
          'tr',
          {},
          el('td', {}, '\u00a0\u00a0'.repeat(d(s)) + s.name),
          el('td', {}, s.service),
          el(
            'td',
            {},
            new Date(s.startMs).toLocaleTimeString() + '.' + String(s.startMs % 1000).padStart(3, '0'),
          ),
          el('td', {}, fmtMs(s.durationMs)),
          el('td', {}, bar),
          el('td', {}, JSON.stringify(s.attrs)),
        );
      }),
    ),
  );
}
function renderLogs(rows) {
  return el(
    'div',
    {},
    el('h3', {}, `${rows.length} log lines`),
    rows.map((l) => el('div', { className: `logline lv-${l.level}` }, JSON.stringify(l))),
  );
}
$('find-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('find-id').value.trim();
  const tr = $('find-trace').value.trim();
  const q = id ? `submission=${encodeURIComponent(id)}` : `trace=${encodeURIComponent(tr)}`;
  try {
    const t = await get(`/ops/api/trace?${q}`).catch(() => ({ traceId: '', spans: [] }));
    $('trace').replaceChildren(el('h3', {}, 'Trace'), renderTrace(t));
    const l = await get(`/ops/api/logs?${q}`);
    $('logs').replaceChildren(renderLogs(l.logs));
  } catch (err) {
    $('logs').textContent = err.message;
  }
});
$('errors-btn').addEventListener('click', async () => {
  const [e, w] = await Promise.all([
    get('/ops/api/logs?level=error&limit=100'),
    get('/ops/api/logs?level=warn&limit=100'),
  ]);
  $('trace').replaceChildren();
  $('logs').replaceChildren(renderLogs([...e.logs, ...w.logs].sort((a, b) => (a.time < b.time ? -1 : 1))));
});
$('minutes').addEventListener('change', loadMetrics);
loadMetrics().catch((err) => ($('tiles').textContent = err.message));
setInterval(() => loadMetrics().catch(() => {}), 10_000);
