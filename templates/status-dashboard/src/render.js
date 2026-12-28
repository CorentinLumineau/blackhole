const CARDS_SHOWN = 4;
const STATES = { running: 'running', waiting_on_you: 'waiting on you', idle: 'idle', done: 'done', stale: 'stale' };
const COLUMNS = [
  { key: 'review', label: 'in review', tone: 't-info', stages: ['ready', 'review', 'active'] },
  { key: 'blocked', label: 'blocked', tone: '', stages: ['blocked'] },
  { key: 'todo', label: 'not started', tone: '', stages: ['you', 'todo'] },
  { key: 'parked', label: 'parked', tone: '', stages: ['parked'] },
  { key: 'done', label: 'done', tone: 't-ok', stages: ['done'] },
];
const SEGMENTS = [
  { field: 'done', label: 'done', bg: 'bg-ok', tone: 't-ok' },
  { field: 'in_review', label: 'in review', bg: 'bg-info', tone: 't-info' },
  { field: 'blocked', label: 'blocked', bg: 'bg-grey', tone: '' },
  { field: 'parked', label: 'parked', bg: 'bg-grey', tone: '' },
  { field: 'not_started', label: 'not started', bg: '', tone: '' },
];
const TONES = { ok: 't-ok', bad: 't-bad', warn: 't-warn', info: 't-info' };
let streamFilter = '';
const openMore = new Set();

const rowsOf = (id) => { const d = dash.data(id); return d.status === 'ok' && Array.isArray(d.data) ? d.data : []; };
const firstOf = (id) => rowsOf(id)[0] || null;
const safeUrl = (u) => /^https?:\/\//i.test(String(u || ''));

function mk(tag, cls, text, mark) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  if (mark) { el.dataset.source = mark.source; el.dataset.field = mark.field; el.dataset.row = String(mark.row); }
  return el;
}

function link(url, text, mark) {
  if (!safeUrl(url)) return mk('span', '', text, mark);
  const a = mk('a', '', text, mark);
  a.href = url; a.target = '_blank'; a.rel = 'noopener';
  return a;
}

// Fills a list, or shows its empty line (data-empty="<draw name>") when the dataset has no row
// and its filled line (data-filled="<draw name>") when it has some.
function fill(el, source, build) {
  const st = dash.data(source).status;
  el.classList.toggle('dash-skeleton', st === 'loading');
  const items = st === 'ok' ? build() : [];
  el.replaceChildren(...items);
  const empty = document.querySelector('[data-empty="' + el.dataset.draw + '"]');
  if (empty) empty.hidden = !(st === 'ok' && items.length === 0);
  const filled = document.querySelector('[data-filled="' + el.dataset.draw + '"]');
  if (filled) filled.hidden = !(st === 'ok' && items.length > 0);
}

function card(r, i) {
  const li = mk('li', 'cd-card', '');
  const head = (r.ref != null ? '#' + r.ref + ' ' : '') + String(r.title || '');
  const title = link(r.url, head, { source: 'board', field: 'title', row: i });
  if (!safeUrl(r.url)) title.className = 'cd-card-title';
  li.append(title);
  if (r.status) li.append(mk('span', TONES[r.tone] || 'cd-muted', String(r.status), { source: 'board', field: 'status', row: i }));
  const n = Number(r.decisions) || 0;
  if (n > 0 && r.issue != null) {
    const a = mk('a', 'cd-muted', n + (n === 1 ? ' decision' : ' decisions'), { source: 'board', field: 'decisions', row: i });
    a.href = bhDecisionHref('all', Number(r.issue));
    a.addEventListener('click', (e) => { e.preventDefault(); setDecisionView('all', Number(r.issue), true); const panel = document.getElementById('decisions'); if (panel && panel.scrollIntoView) panel.scrollIntoView(); });
    li.append(a);
  }
  return li;
}

function streamNames() { return rowsOf('streams').map((r) => String(r.stream || '')); }
// The filter, board and streams drawings call this first, so the three agree on the current list.
function syncFilter() { streamFilter = bhFilter(streamFilter, streamNames()); }

// Selecting the shown stream again, or "All streams", clears the filter.
function setFilter(name) {
  streamFilter = streamFilter === name ? '' : name;
  dash.draw('filter'); dash.draw('board'); dash.draw('streams');
}

function filterButton(label, name) {
  const b = mk('button', '', label);
  b.type = 'button';
  b.setAttribute('aria-pressed', String(streamFilter === name));
  b.addEventListener('click', () => setFilter(name));
  return b;
}

dash.draw('ov', (el) => {
  const o = firstOf('overview');
  el.textContent = o && o[el.dataset.field] != null ? String(o[el.dataset.field]) : '—';
});
dash.draw('forge', (el) => {
  const o = firstOf('overview');
  el.textContent = o && o.forge_checked === false ? ' · forge not checked' : '';
});
// The state word and the age re-draw every minute, so a page left open turns stale by itself.
const tick = { mount: () => setInterval(() => { dash.draw('state'); dash.draw('activity'); dash.draw('refreshed'); }, 60000), unmount: (el, t) => clearInterval(t) };
dash.draw('state', Object.assign({}, tick, { update: (el) => {
  const o = firstOf('overview');
  const note = document.querySelector('.cd-stale');
  if (!o) { el.textContent = '—'; if (note) note.hidden = true; return; }
  const s = bhState(o, Date.now());
  el.textContent = STATES[s.kind] || s.kind;
  el.className = 'cd-strong ' + (s.kind === 'stale' ? 't-bad' : s.kind === 'waiting_on_you' ? 't-warn' : 't-info');
  if (note) note.hidden = !s.stale;
} }));
dash.draw('activity', Object.assign({}, tick, { update: (el) => {
  el.textContent = bhFreshness(firstOf('overview'), Date.now()).changed;
} }));
dash.draw('refreshed', Object.assign({}, tick, { update: (el) => {
  el.textContent = bhFreshness(firstOf('overview'), Date.now()).refreshed;
} }));

dash.draw('bar', (el) => {
  const o = firstOf('overview');
  if (!o) { el.replaceChildren(); return; }
  el.replaceChildren(...SEGMENTS.filter((s) => s.bg && Number(o[s.field]) > 0).map((s) => {
    const seg = mk('span', s.bg, '');
    seg.style.flex = String(Number(o[s.field]));
    if (s.field === 'parked') seg.style.opacity = '.55';
    return seg;
  }), (() => { const rest = mk('span', '', ''); rest.style.flex = String(Number(o.not_started) || 0); return rest; })());
  el.setAttribute('aria-label', 'Campaign progress: ' + SEGMENTS.map((s) => o[s.field] + ' ' + s.label).join(', '));
});
dash.draw('counts', (el) => {
  const o = firstOf('overview');
  if (!o) { el.textContent = '—'; return; }
  const parts = SEGMENTS.map((s) => {
    const w = mk('span', '', '');
    w.append(mk('b', s.tone, String(o[s.field]), { source: 'overview', field: s.field, row: 0 }), document.createTextNode(' ' + s.label));
    return w;
  });
  const you = mk('span', '', '');
  you.append(mk('b', 't-warn', String(o.on_you), { source: 'overview', field: 'on_you', row: 0 }), document.createTextNode(' on you'));
  parts.splice(2, 0, you);
  el.replaceChildren(...parts);
});

dash.draw('links', (ul) => fill(ul, 'links', () => rowsOf('links').map((r, i) => {
  const li = document.createElement('li');
  li.append(link(r.url, String(r.label || '') + ' ↗', { source: 'links', field: 'label', row: i }));
  return li;
})));

dash.draw('moves', (ol) => fill(ol, 'moves', () => rowsOf('moves').map((r, i) => {
  const li = document.createElement('li');
  if (r.kind === 'concept_head') {
    li.className = 'cd-concept-head';
    li.append(mk('span', '', String(r.text || ''), { source: 'moves', field: 'text', row: i }));
    return li;
  }
  if (r.kind === 'concept') li.className = 'cd-concept';
  li.append(link(r.url, String(r.text || ''), { source: 'moves', field: 'text', row: i }));
  return li;
})));
dash.draw('blockers', (ul) => fill(ul, 'blockers', () => rowsOf('blockers').map((r, i) => {
  const li = document.createElement('li');
  li.append(mk('span', TONES[r.tone] ? TONES[r.tone] + ' cd-strong' : '', String(r.text || ''), { source: 'blockers', field: 'text', row: i }));
  return li;
})));

dash.draw('filter', (el) => {
  syncFilter();
  const names = streamNames();
  el.replaceChildren(...(names.length > 1 ? [filterButton('All streams', ''), ...names.map((n) => filterButton(n, n))] : []));
});

dash.draw('board', (el) => {
  syncFilter();
  const st = dash.data('board').status;
  el.classList.toggle('dash-skeleton', st === 'loading');
  if (st !== 'ok') { el.replaceChildren(); return; }
  const all = rowsOf('board').map((r, i) => ({ r: r, i: i })).filter((x) => !streamFilter || x.r.stream === streamFilter);
  el.replaceChildren(...COLUMNS.map((col) => {
    const items = all.filter((x) => col.stages.includes(x.r.stage));
    const box = mk('section', 'cd-col' + (col.key === 'done' ? ' is-done' : ''), '');
    box.setAttribute('aria-label', items.length + ' ' + col.label);
    const h = document.createElement('h3');
    h.append(mk('b', col.tone, String(items.length)), document.createTextNode(' ' + col.label));
    box.append(h);
    const first = mk('ul', 'cd-cards', '');
    items.slice(0, CARDS_SHOWN).forEach((x) => first.append(card(x.r, x.i)));
    box.append(first);
    if (items.length > CARDS_SHOWN) {
      const d = mk('details', 'cd-more', '');
      d.open = openMore.has(col.key);
      d.addEventListener('toggle', () => { if (d.open) openMore.add(col.key); else openMore.delete(col.key); });
      d.append(mk('summary', '', (items.length - CARDS_SHOWN) + ' more'));
      const rest = mk('ul', 'cd-cards', '');
      items.slice(CARDS_SHOWN).forEach((x) => rest.append(card(x.r, x.i)));
      d.append(rest);
      box.append(d);
    }
    if (items.length === 0) box.append(mk('p', 'cd-muted', 'Nothing here.'));
    return box;
  }));
});

// A row selects its stream with the mouse; the button in its first cell does it from the keyboard.
dash.draw('streams', (tb) => { syncFilter(); fill(tb, 'streams', () => rowsOf('streams').map((r, i) => {
  const tr = mk('tr', 'is-row', '');
  const name = document.createElement('td');
  const b = mk('button', '', String(r.stream || ''), { source: 'streams', field: 'stream', row: i });
  b.type = 'button';
  b.setAttribute('aria-pressed', String(streamFilter === r.stream));
  b.addEventListener('click', (e) => { e.stopPropagation(); setFilter(r.stream); });
  name.append(b);
  const cell = (f, tone) => mk('td', 'n' + (tone ? ' ' + tone + ' cd-strong' : ''), String(r[f] ?? '—'), { source: 'streams', field: f, row: i });
  tr.append(name, cell('done', 't-ok'), cell('in_review', 't-info'), cell('left', ''), mk('td', 'cd-next', String(r.next || ''), { source: 'streams', field: 'next', row: i }));
  tr.addEventListener('click', () => setFilter(r.stream));
  return tr;
})); });

dash.draw('scope', (dl) => fill(dl, 'scope', () => {
  const out = [];
  let last = null;
  rowsOf('scope').forEach((r, i) => {
    out.push(mk('dt', r.kind === 'In' ? 't-ok' : '', r.kind === last ? '' : String(r.kind || '')));
    last = r.kind;
    const dd = mk('dd', '', '');
    dd.append(mk('span', '', String(r.text || ''), { source: 'scope', field: 'text', row: i }));
    if (r.reason) dd.append(document.createTextNode(' — '), mk('span', '', String(r.reason), { source: 'scope', field: 'reason', row: i }));
    if (r.date) dd.append(mk('span', 'cd-muted', ' · since ' + String(r.date)));
    out.push(dd);
  });
  return out;
}));
dash.draw('config', (dl) => fill(dl, 'config', () => rowsOf('config').flatMap((r, i) => [
  mk('dt', '', String(r.key || '')),
  mk('dd', '', String(r.value || ''), { source: 'config', field: 'value', row: i }),
])));
dash.draw('budget', (dl) => fill(dl, 'budget', () => rowsOf('budget').flatMap((r, i) => [
  mk('dt', '', String(r.key || '')),
  mk('dd', '', String(r.value || ''), { source: 'budget', field: 'value', row: i }),
])));
dash.draw('run', (dl) => fill(dl, 'run', () => rowsOf('run').flatMap((r, i) => [
  mk('dt', '', String(r.key || '')),
  mk('dd', '', String(r.value || ''), { source: 'run', field: 'value', row: i }),
])));
dash.draw('pending_count', (el) => {
  const st = dash.data('pending').status;
  const n = rowsOf('pending').length;
  el.textContent = st === 'ok' ? n + (n === 1 ? ' decision waiting' : ' decisions waiting') : '—';
});
dash.draw('pending', (ol) => fill(ol, 'pending', () => rowsOf('pending').map((r, i) => {
  const li = document.createElement('li');
  const waits = Number(r.waiting_items) || 0;
  li.append(mk('span', 'cd-strong', String(r.question || ''), { source: 'pending', field: 'question', row: i }),
    mk('span', 'cd-muted', ' recommended: ' + String(r.recommended || '—') + ' \u00b7 holds ' + waits + (waits === 1 ? ' item' : ' items')));
  return li;
})));
