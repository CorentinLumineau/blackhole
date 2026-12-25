// The Decisions panel: one view state, redrawn by every control. The hash only mirrors it.
let decView = { kind: 'all', issue: null, limit: BH_DEC_FIRST };
const DEC_DRAWS = ['decisions_count', 'decisions_kinds', 'decisions_issue', 'decisions', 'decisions_more'];
const OUTCOME_TONES = { open: 't-warn', filed: 't-ok', answered: 't-ok' };

function setDecisionView(kind, issue, mirror) {
  decView = { kind: kind, issue: issue, limit: BH_DEC_FIRST };
  DEC_DRAWS.forEach((n) => dash.draw(n));
  if (mirror) { try { history.replaceState(null, '', bhDecisionHref(kind, issue)); } catch (e) { /* a sandboxed frame may refuse; the view is already drawn */ } }
}

function decisionLink(label, kind, issue) {
  const a = mk('a', '', label);
  a.href = bhDecisionHref(kind, issue);
  a.addEventListener('click', (e) => { e.preventDefault(); setDecisionView(kind, issue, true); });
  return a;
}

window.addEventListener('hashchange', () => {
  const v = bhDecisionHash(window.location.hash);
  if (v) setDecisionView(v.kind, v.issue, false);
});
const decisionView = () => bhDecisionView(rowsOf('decisions'), decView);

dash.draw('decisions_count', (el) => {
  el.textContent = dash.data('decisions').status === 'ok' ? String(decisionView().total) : '—';
});
dash.draw('decisions_kinds', (el) => {
  const view = decisionView();
  el.replaceChildren(...BH_DEC_KINDS.map((k) => {
    if (k === view.kind) { const s = mk('span', 'cd-strong', k); s.setAttribute('aria-current', 'true'); return s; }
    return decisionLink(k, k, view.issue);
  }));
});
dash.draw('decisions_issue', (el) => {
  const view = decisionView();
  const input = mk('input', '', '');
  input.type = 'number'; input.min = '1'; input.step = '1';
  input.setAttribute('aria-label', 'Issue number');
  if (view.issue !== null) input.value = String(view.issue);
  const apply = () => { const n = Number(input.value); setDecisionView(view.kind, Number.isInteger(n) && n > 0 ? n : null, true); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') apply(); });
  const b = mk('button', '', 'Apply');
  b.type = 'button';
  b.addEventListener('click', apply);
  el.replaceChildren(mk('span', 'cd-muted', 'Issue'), input, b, ...(view.issue !== null ? [decisionLink('clear', view.kind, null)] : []));
});
dash.draw('decisions', (ul) => fill(ul, 'decisions', () => {
  const rows = rowsOf('decisions');
  if (rows.length === 0) return [];
  const view = bhDecisionView(rows, decView);
  if (view.total === 0) return [mk('li', 'cd-muted', 'No decision matches this filter.')];
  return view.items.map((x) => {
    const r = x.r;
    const li = document.createElement('li');
    const refs = bhIssuesOf(r).map((n) => '#' + n).join(' ');
    li.append(mk('span', 'cd-muted', String(r.at || '').slice(0, 10) + ' ' + String(r.kind || '') + ' ' + String(r.actor || '') + ' '),
      document.createTextNode(refs ? refs + ' ' : ''),
      mk('span', '', String(r.text || ''), { source: 'decisions', field: 'text', row: x.i }));
    if (r.reason) li.append(document.createTextNode(' \u2014 '), mk('span', 'cd-muted', String(r.reason), { source: 'decisions', field: 'reason', row: x.i }));
    if (r.outcome) li.append(document.createTextNode(' '), mk('span', OUTCOME_TONES[r.outcome] || 'cd-muted', String(r.outcome), { source: 'decisions', field: 'outcome', row: x.i }));
    return li;
  });
}));
dash.draw('decisions_more', (el) => {
  const view = decisionView();
  const shown = view.items.length;
  if (dash.data('decisions').status !== 'ok' || shown >= view.total) { el.replaceChildren(); return; }
  const b = mk('button', '', 'Show more (' + (view.total - shown) + ' left)');
  b.type = 'button';
  b.addEventListener('click', () => { decView = { kind: decView.kind, issue: decView.issue, limit: decView.limit + BH_DEC_STEP }; DEC_DRAWS.forEach((n) => dash.draw(n)); });
  el.replaceChildren(b);
});
dash.draw('decisions_skipped', (el) => {
  const o = firstOf('overview');
  const n = o ? Number(o.decisions_skipped) || 0 : 0;
  el.hidden = n === 0;
  el.textContent = n === 0 ? '' : n + (n === 1 ? ' record' : ' records') + ' skipped: they failed the decision record contract.';
});
{ const first = bhDecisionHash(window.location.hash); if (first) decView = { kind: first.kind, issue: first.issue, limit: BH_DEC_FIRST }; }
