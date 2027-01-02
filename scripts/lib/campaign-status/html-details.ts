import { SECTION_CAP } from './dashboard.ts';
import { classPreview } from './blocked-classes.ts';
import { budgetRows } from './budget.ts';
import { ratioLine } from './issues-per-pr.ts';
import { runRows } from './run-state.ts';
import { elseClasses, inProgressItems, ownerDetail, readyToMergeDetail } from './report.ts';
import type { BlockedClass, ReadyToMergeItem, StatusItem, StatusReport } from './types.ts';

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escapes text for HTML element content and quoted attributes. Every value from state goes through this. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

export const empty = (text: string): string => `<p class="empty">${escapeHtml(text)}</p>`;

// The only links on the page. A URL that is not http(s) is dropped, never rendered as an href.
export const isHttpUrl = (url: string): boolean => /^https?:\/\//i.test(url);

export const link = (href: string, label: string): string =>
  `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${escapeHtml(label)}</a>`;

export const lineList = (lines: string[]): string =>
  `<ul class="lines">${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`;

export function section(title: string, body: string, count?: number, className?: string): string {
  const badge = count != null ? ` <span class="count">${escapeHtml(count)}</span>` : '';
  const cls = className ? ` class="${escapeHtml(className)}"` : '';
  return `<section${cls}><h2>${escapeHtml(title)}${badge}</h2>${body}</section>`;
}

function itemLi(item: StatusItem, detail: string = item.next_step): string {
  const meta = [item.phase, item.pr != null ? `PR #${item.pr}` : null].filter(Boolean).join(' · ');
  const open = item.pr_url && isHttpUrl(item.pr_url) ? ` ${link(item.pr_url, 'Open PR ↗')}` : '';
  return [
    '<li>',
    `<span class="num">#${escapeHtml(item.issue)}</span> ${escapeHtml(item.title)}`,
    meta ? ` <span class="meta">${escapeHtml(meta)}</span>` : '',
    open,
    `<div class="next">${escapeHtml(detail)}</div>`,
    '</li>',
  ].join('');
}

const itemList = (items: StatusItem[], none: string, detail?: (i: StatusItem) => string): string =>
  items.length ? `<ul class="items">${items.map((i) => itemLi(i, detail?.(i))).join('')}</ul>` : empty(none);

/** One row per pull request, with every issue it closes. A held issue holds the whole pull request, so its reason is the one shown. */
function readyLi(r: StatusReport, items: ReadyToMergeItem[]): string {
  const item = items.find((i) => i.held_for !== undefined) ?? items[0];
  const ref = `${r.campaign.repo ?? ''}#${item.pr}`;
  const links = item.pr_url && isHttpUrl(item.pr_url)
    ? ` ${link(item.pr_url, 'Open PR ↗')} ${link(`${item.pr_url}/files`, 'Files changed ↗')}`
    : '';
  return [
    '<li>',
    `<span class="num">${escapeHtml(ref)}</span>${links}`,
    ...items.map((i) => `<div>${escapeHtml(i.title)} <span class="meta">#${escapeHtml(i.issue)}</span></div>`),
    `<div class="next">${escapeHtml(readyToMergeDetail(item))}</div>`,
    '</li>',
  ].join('');
}

export function progressSection(r: StatusReport): string {
  const items = inProgressItems(r);
  return section('In progress', itemList(items, 'No issue is being planned, implemented or reviewed.'), items.length);
}

export function ownerSection(r: StatusReport): string {
  const rows = [
    ...[...Map.groupBy(r.ready_to_merge, (i) => i.pr).values()].map((items) => readyLi(r, items)),
    ...r.waiting_on_owner.map((i) => itemLi(i, ownerDetail(i))),
  ];
  const body = rows.length ? `<ul class="items">${rows.join('')}</ul>` : empty('Nothing is waiting on you.');
  return section('Waiting on you', body, rows.length);
}

// One visible line per class: the summary shows the count and the first few issue numbers; the full list sits
// inside the native <details>, folded. No class is open by default, so another lane's items stay out of sight.
function classLi(c: BlockedClass): string {
  const preview = classPreview(c.issues, c.count);
  const first = preview.first.map((i) => `#${escapeHtml(i.issue)}`).join(', ');
  const more = preview.more > 0 ? ` and ${escapeHtml(preview.more)} more` : '';
  return (
    `<li><details class="cls"${c.attention ? ' open' : ''}><summary><span class="wait">${escapeHtml(c.label)}</span> ` +
    `<span class="count">${escapeHtml(c.count)}</span> <span class="meta">${first}${more}</span></summary>` +
    `<ul class="items">${c.issues.map((i) => itemLi(i, i.notes?.trim() || i.next_step)).join('')}</ul></details></li>`
  );
}

export function elseSection(r: StatusReport): string {
  const classes = elseClasses(r);
  const count = classes.reduce((n, c) => n + c.count, 0);
  if (count === 0) return section('Waiting on something else', empty('Nothing else is blocked.'), 0);
  return section('Waiting on something else', `<ul class="groups">${classes.map(classLi).join('')}</ul>`, count);
}

const numberedLine = (i: StatusItem): string => `<li><span class="num">#${escapeHtml(i.issue)}</span> ${escapeHtml(i.title)}</li>`;

export function upNextSection(r: StatusReport): string {
  if (r.ready.length === 0) return section('Up next', empty('The ready set is empty.'), 0);
  const more = r.ready.length - SECTION_CAP;
  const rows = r.ready.slice(0, SECTION_CAP).map(numberedLine).join('');
  const tail = more > 0 ? `<li class="meta">+${escapeHtml(more)} more</li>` : '';
  return section('Up next', `<ul class="lines">${rows}${tail}</ul>`, r.ready.length);
}

export function doneSection(r: StatusReport): string {
  const body = r.recently_done.length
    ? `<ul class="lines">${r.recently_done.map(numberedLine).join('')}</ul>`
    : empty('Nothing has merged yet.');
  return section('Recently done', body, r.recently_done.length);
}

export function hostSection(r: StatusReport): string {
  const forge = r.forge.ok
    ? `Forge: ${r.forge.openIssues} open issues · ${r.forge.openPrs} open PRs`
    : `Forge: unavailable (${r.forge.error ?? 'request failed'})`;
  const lines = [forge, `Queue health: ${r.queue_health}`, r.host.pace ?? 'Pace: no record yet', `Issues per merged pull request, last 7 days: ${ratioLine(r.issues_per_pr)}`, ...r.host.notes];
  return section('Host and environment', lineList(lines));
}

export function budgetSection(r: StatusReport): string {
  return section('Usage budget', lineList(budgetRows(r.budget).map((row) => `${row.key}: ${row.value}`)));
}

export function runSection(r: StatusReport): string {
  return section('Run', lineList(runRows(r.run).map((row) => `${row.key}: ${row.value}`)));
}

export function pendingSection(r: StatusReport): string {
  const lines = r.pending_decisions.map((d) => `${d.question} — recommended: ${d.recommended} · holds ${d.waiting_items} item${d.waiting_items === 1 ? '' : 's'}`);
  const body = lines.length ? `${lineList(lines)}<p>${escapeHtml('Answer them all with /blackhole decide.')}</p>` : empty('No decision is waiting for you.');
  return section('Decisions waiting for you', body, lines.length);
}

export function eventsSection(r: StatusReport): string {
  const { notes, active_workers } = r.checkpoint;
  if (notes.length === 0 && active_workers.length === 0) {
    return section('Recent events', empty('The checkpoint has no notes yet.'));
  }
  const body = [
    notes.length ? `<h3>Notes</h3>${lineList(notes)}` : '',
    active_workers.length ? `<h3>Active workers</h3>${lineList(active_workers)}` : '',
  ].join('');
  return section('Recent events', body);
}

export function prSizingEscapeSection(r: StatusReport): string {
  const fmt = (label: string, b: StatusReport['pr_sizing_escape']['grouped']) => {
    if (b.merged_prs === null) return `${label}: n/a (merged pull requests not read)`;
    const rate = b.escape_rate == null ? 'n/a' : `${(b.escape_rate * 100).toFixed(0)}%`;
    return `${label}: ${b.merged_prs} merged, ${b.post_merge_regressions} post-merge BLOCK, escape ${rate}`;
  };
  const lines = [fmt('Grouped', r.pr_sizing_escape.grouped), fmt('Singleton', r.pr_sizing_escape.singleton)];
  return section('PR sizing escape rate', lineList(lines));
}

export function findingsSection(r: StatusReport): string {
  if (r.ledger_open.length === 0) return section('Open findings', empty('No open findings.'), 0);
  const rows = r.ledger_open.map(
    (f) =>
      `<li><span class="sev sev-${escapeHtml((f.severity ?? '').toLowerCase())}">${escapeHtml(f.severity ?? '?')}</span>` +
      ` <code>${escapeHtml(f.vcode ?? '')}</code> ${escapeHtml(f.summary)}` +
      `${f.issue_ref != null ? ` <span class="meta">#${escapeHtml(f.issue_ref)}</span>` : ''}</li>`,
  );
  const parked = r.ledger_manual_triage > 0 ? `<p class="meta">${r.ledger_manual_triage} parked for manual triage</p>` : '';
  return section('Open findings', `${parked}<ul class="lines">${rows.join('')}</ul>`, r.ledger_open.length);
}
