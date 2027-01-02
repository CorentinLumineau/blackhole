import { ROUTE_KIND } from '../decision-journal.ts';
import { BOARD_COLUMNS } from './board.ts';
import { conceptHeadText, conceptRowText } from './concept-rows.ts';
import {
  budgetSection,
  doneSection,
  elseSection,
  empty,
  escapeHtml,
  eventsSection,
  findingsSection,
  hostSection,
  isHttpUrl,
  lineList,
  link,
  ownerSection,
  pendingSection,
  progressSection,
  prSizingEscapeSection,
  runSection,
  section,
  upNextSection,
} from './html-details.ts';
import { STATUS_HTML_STYLE } from './html-styles.ts';
import { SCOPE_LABELS } from './record.ts';
import { campaignName } from './report.ts';
import { formatScopeLabel } from './scope-label.ts';
import { STALE_AFTER_HOURS } from './staleness.ts';
import type { BoardItem, DecisionRow, StatusReport, StatusStateKind, Tone } from './types.ts';

export { escapeHtml };

/** Cards shown per board column before the rest fold into "N more". */
const BOARD_CARDS_SHOWN = 4;

/** Journal rows the page shows before the rest fold into "N more". */
const DECISIONS_SHOWN = 10;

const STATE_LABEL: Record<StatusStateKind, { mark: string; label: string }> = {
  running: { mark: '●', label: 'RUNNING' },
  waiting_on_you: { mark: '■', label: 'WAITING ON YOU' },
  idle: { mark: '◐', label: 'IDLE' },
  done: { mark: '✓', label: 'DONE' },
  stale: { mark: '!', label: 'STALE' },
};

function agoText(lastIso: string, nowIso: string): string {
  const minutes = Math.max(0, Math.round((Date.parse(nowIso) - Date.parse(lastIso)) / 60_000));
  if (Number.isNaN(minutes)) return lastIso;
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} d ago`;
}

// "2026-11-12 11:56 UTC" from an ISO timestamp.
const utcText = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
};

// The text always carries the meaning; the class only repeats it in colour.
const toneClass = (tone: Tone): string => (tone ? ` class="t-${tone}"` : '');

// Header facts: headline, one progress bar (done vs total scope), six counts, and quick links.
function overview(r: StatusReport): string {
  const c = r.stage_counts;
  const pct = c.total > 0 ? Math.round((c.done / c.total) * 100) : 0;
  const plainCounts = `${c.done} done · ${c.in_review} in review · ${c.on_you} on you · ${c.blocked} blocked · ${c.parked} parked · ${c.not_started} not started`;
  const counts = [
    `<span><b class="t-ok">${escapeHtml(c.done)}</b> done</span>`,
    `<span><b class="t-info">${escapeHtml(c.in_review)}</b> in review</span>`,
    `<span><b class="t-warn">${escapeHtml(c.on_you)}</b> on you</span>`,
    `<span><b>${escapeHtml(c.blocked)}</b> blocked</span>`,
    `<span><b>${escapeHtml(c.parked)}</b> parked</span>`,
    `<span><b>${escapeHtml(c.not_started)}</b> not started</span>`,
  ].join('<span aria-hidden="true">·</span>');
  const bar = `<div class="progress" role="img" aria-label="Campaign progress: ${escapeHtml(plainCounts)} (${pct}% done)"><span class="progress-fill" style="width:${pct}%"></span></div>`;
  const links = r.links.filter((l) => isHttpUrl(l.url)).map((l) => link(l.url, `${l.label} ↗`)).join(' ');
  return [
    '<div class="overview">',
    `<p class="headline">${escapeHtml(r.headline.text)}</p>`,
    bar,
    `<p class="counts">${counts}${r.forge_checked ? '' : '<span>· forge not checked</span>'}</p>`,
    links ? `<p class="links">${links}</p>` : '',
    '</div>',
  ].join('');
}

function headerPanel(r: StatusReport, name: string): string {
  const { state } = r;
  const { mark, label } = STATE_LABEL[state.kind];
  const activity = state.last_activity_at
    ? `Last activity: ${agoText(state.last_activity_at, r.generated_at)} (${utcText(state.last_activity_at)})`
    : 'Last activity: unknown';
  const rendered = `Rendered: ${utcText(r.generated_at)} (stale after ${STALE_AFTER_HOURS}h)`;
  return [
    `<header class="banner state-${state.kind.replaceAll('_', '-')}">`,
    `<h1>Blackhole — ${escapeHtml(name)} · Turn ${escapeHtml(r.checkpoint.turn ?? '—')}</h1>`,
    `<p class="state"><span class="mark" aria-hidden="true">${mark}</span> ${label} — ${escapeHtml(state.reason)}</p>`,
    `<p class="meta">${escapeHtml(activity)} · ${escapeHtml(rendered)}</p>`,
    `<p>Your next action: ${escapeHtml(state.next_action)}</p>`,
    overview(r),
    '</header>',
  ].join('');
}

function movesSection(r: StatusReport): string {
  const concepts = r.concept_approvals;
  if (r.moves.length === 0 && concepts.length === 0) return section('Your move', empty('Nothing is waiting on you.'), 0, 'panel-move');
  const rows = r.moves.map((m) => `<li>${m.url && isHttpUrl(m.url) ? link(m.url, m.text) : escapeHtml(m.text)}</li>`);
  const conceptRows = concepts.map((c) => `<li class="concept">${c.url && isHttpUrl(c.url) ? link(c.url, conceptRowText(c)) : escapeHtml(conceptRowText(c))}</li>`);
  const conceptBlock = concepts.length ? `<p class="concept-head">${escapeHtml(conceptHeadText(concepts.length))}</p><ul class="concepts">${conceptRows.join('')}</ul>` : '';
  return section('Your move', `${rows.length ? `<ol class="moves">${rows.join('')}</ol>` : ''}${conceptBlock}`, r.moves.length || undefined, 'panel-move');
}

function blockersSection(r: StatusReport): string {
  if (r.blockers.length === 0) return section('Blocking the run', empty('Nothing blocks the run.'));
  return section('Blocking the run', `<ul class="lines">${r.blockers.map((b) => `<li${toneClass(b.tone)}>${escapeHtml(b.text)}</li>`).join('')}</ul>`);
}

function boardCard(c: BoardItem): string {
  const head = `#${c.ref} ${c.title}`;
  const title = c.url && isHttpUrl(c.url) ? link(c.url, head) : `<span class="num">${escapeHtml(head)}</span>`;
  const status = c.status ? `<div${toneClass(c.tone) || ' class="meta"'}>${escapeHtml(c.status)}</div>` : '';
  const decisions = c.decisions > 0 ? `<div class="meta"><a href="#decisions">${escapeHtml(c.decisions)} decision${c.decisions === 1 ? '' : 's'}</a></div>` : '';
  return `<li>${title}${status}${decisions}</li>`;
}

function boardSection(r: StatusReport): string {
  const cols = BOARD_COLUMNS.map((col) => {
    const cards = r.board.filter((c) => col.stages.includes(c.stage));
    const shown = cards.slice(0, BOARD_CARDS_SHOWN).map(boardCard).join('');
    const rest = cards.slice(BOARD_CARDS_SHOWN);
    const more = rest.length
      ? `<details class="more"><summary>${escapeHtml(rest.length)} more</summary><ul class="cards">${rest.map(boardCard).join('')}</ul></details>`
      : '';
    const body = cards.length ? `<ul class="cards">${shown}</ul>${more}` : empty('Nothing here.');
    return `<div class="col col-${col.key.replaceAll('_', '-')}"><h3><b>${escapeHtml(cards.length)}</b> ${escapeHtml(col.label)}</h3>${body}</div>`;
  });
  return section('Stage board', `<div class="board">${cols.join('')}</div>`, undefined, 'board-section');
}

function streamsSection(r: StatusReport): string {
  if (r.streams.length === 0) return section('Workstreams', empty('No workstream yet: the queue is empty.'));
  const head = '<tr><th scope="col">Stream</th><th scope="col">Done</th><th scope="col">In review</th><th scope="col">Left</th><th scope="col">Next</th></tr>';
  const rows = r.streams.map(
    (s) => `<tr><th scope="row">${escapeHtml(s.stream)}</th><td>${escapeHtml(s.done)}</td><td>${escapeHtml(s.in_review)}</td><td>${escapeHtml(s.left)}</td><td>${escapeHtml(s.next)}</td></tr>`,
  );
  return section('Workstreams', `<table class="streams"><thead>${head}</thead><tbody>${rows.join('')}</tbody></table>`);
}

function scopeSection(r: StatusReport): string {
  if (!r.scope_record.recorded) return section('Scope', `<p>${escapeHtml(formatScopeLabel(r.campaign.scope))}</p>`);
  const rows = r.scope_record.entries.map((e) => {
    const refs = e.refs?.length ? ` (${e.refs.map((n) => `#${n}`).join(', ')})` : '';
    const why = e.reason ? ` — ${e.reason}` : '';
    return `<li><span class="wait">${escapeHtml(SCOPE_LABELS[e.kind])}</span> ${escapeHtml(`${e.text}${refs}${why}`)} <span class="meta">since ${escapeHtml(e.set_at)}</span></li>`;
  });
  return section('Scope', `<ul class="lines">${rows.join('')}</ul>`);
}

function decisionLi(d: DecisionRow): string {
  const refs = d.issues.length ? ` ${d.issues.map((n) => `#${n}`).join(' ')}` : '';
  const why = d.reason ? ` — ${d.reason}` : '';
  const outcome = d.outcome ? ` <span class="wait">${escapeHtml(d.outcome)}</span>` : '';
  return `<li><span class="meta">${escapeHtml(d.at.slice(0, 10))} ${escapeHtml(d.kind)} ${escapeHtml(d.actor)}</span>${escapeHtml(refs)} ${escapeHtml(d.text)}${escapeHtml(why)}${outcome}</li>`;
}

function decisionsPanel(r: StatusReport): string {
  const rows = r.decisions.filter((d) => d.kind !== ROUTE_KIND);
  const skipped = r.decisions_skipped > 0 ? `<p class="meta">${escapeHtml(r.decisions_skipped)} record${r.decisions_skipped === 1 ? '' : 's'} skipped: they failed the decision record contract.</p>` : '';
  const note = '<p class="meta">Route records and archives are omitted from this view; run scripts/decision-journal.ts --include-archives for archived decisions, or add --kind route for route records (also supports --since, --issue, --pr, --actor, --text).</p>';
  const rest = rows.slice(DECISIONS_SHOWN);
  const body = rows.length
    ? `<ul class="lines">${rows.slice(0, DECISIONS_SHOWN).map(decisionLi).join('')}</ul>${rest.length ? `<details class="more"><summary>${escapeHtml(rest.length)} more</summary><ul class="lines">${rest.map(decisionLi).join('')}</ul></details>` : ''}`
    : empty('No decision recorded yet.');
  return `<section id="decisions"><h2>Decisions <span class="count">${escapeHtml(rows.length)}</span></h2>${body}${note}${skipped}</section>`;
}

function configSection(r: StatusReport): string {
  return section('Config', lineList(r.config_rows.map((c) => `${c.key}: ${c.value}`)));
}

/** Self-contained status page: inline CSS, no script, nothing loaded from the network; the only links are
 * anchors (`target=_blank rel=noopener`, http(s) only): the quick links, the moves, the board cards and the
 * forge PR links in "Waiting on you". Sections follow `status-page.md` § Page layout (R-006), then the detail sections. */
export function renderStatusHtml(report: StatusReport): string {
  const name = campaignName(report);
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>Blackhole status — ${escapeHtml(name)}</title>`,
    `<style>${STATUS_HTML_STYLE}</style>`,
    '</head>',
    '<body>',
    '<main>',
    headerPanel(report, name),
    `<div class="two-col">${movesSection(report)}${blockersSection(report)}</div>`,
    pendingSection(report),
    boardSection(report),
    decisionsPanel(report),
    streamsSection(report),
    scopeSection(report),
    configSection(report),
    budgetSection(report),
    runSection(report),
    progressSection(report),
    ownerSection(report),
    elseSection(report),
    upNextSection(report),
    doneSection(report),
    '<details><summary>Details</summary>',
    hostSection(report),
    eventsSection(report),
    prSizingEscapeSection(report),
    findingsSection(report),
    '</details>',
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
