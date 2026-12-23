import { ROUTE_KIND } from '../decision-journal.ts';
import { buildSecurityLookup, redactFindingSummary, redactItemNotes, type SecurityLookup } from './security-text.ts';
import type { CrossRepoBlocker } from '../../forge-deps.ts';
import { readScope, type CampaignScope } from '../../forge-scope.ts';
import { classPreview, groupBlockedRows, waitReason } from './blocked-classes.ts';
import { writeGovernanceActive } from '../merge-gate/review-artifact.ts';
import { formatMergeNextItem, mergeNextOrder, trunkFixIssues } from '../merge-next.ts';
import { formatStackMergeOrder, stackMergeOrder } from '../stack-parent.ts';
import { budgetRows, parallelMaxOf } from './budget.ts';
import { ratioLine } from './issues-per-pr.ts';
import { DECIDE_HINT, runRows } from './run-state.ts';
import { SCOPE_LABELS } from './record.ts';
import { formatScopeLabel } from './scope-label.ts';
import { severityRank } from '../worker-json/constants.ts';
import { conceptHeadText, conceptRowText } from './concept-rows.ts';
import {
  computeStatusCounts,
  computeWaves,
  discoveryFilings,
  groupIssuesByPhase,
  renderRouteChain,
} from './queue.ts';
import type {
  BudgetPanel,
  CheckpointMeta,
  ConfigSummaryInput,
  ForgeCounts,
  IssueRow,
  LedgerFinding,
  LedgerJson,
  QueueIssue,
  QueueJson,
  StatusReport,
} from './types.ts';

// One render*Section helper per independently-addable dashboard section — each returns
// the section's lines (including its trailing blank-line separator) or [] when the
// section has nothing to show. Keeps formatDashboard a thin composer (issue #281).

function renderInFlightSection(inFlight: IssueRow[], withhold: SecurityLookup | null = null): string[] {
  if (inFlight.length === 0) return [];
  const lines: string[] = [
    '### In-flight',
    '| Issue | Phase | PR | Notes |',
    '|-------|-------|-----|-------|',
  ];
  for (const { num, issue } of inFlight) {
    const pr = issue.pr != null ? `#${issue.pr}` : '—';
    const notes = issue.notes ? (redactItemNotes({ issue: num, notes: issue.notes }, withhold).notes ?? '').replace(/\|/g, '\\|') : '—';
    lines.push(`| #${num} ${issue.title ?? ''} | ${issue.phase ?? '—'} | ${pr} | ${notes} |`);
  }
  lines.push('');
  return lines;
}

// One line per owner gate (the owner can act on each), then one line per reason class.
function renderBlockedSection(
  blocked: IssueRow[],
  issues: Record<string, QueueIssue>,
  lane?: string | null,
  ownerGateLabel?: string | null,
  withhold: SecurityLookup | null = null,
  waitingOnOwner?: StatusReport['waiting_on_owner'],
): string[] {
  const ownerLines =
    waitingOnOwner !== undefined
      ? waitingOnOwner.map((item) => `- **#${item.issue}** ${item.title} — ${redactItemNotes({ issue: item.issue, notes: item.notes ?? null }, withhold).notes ?? 'blocked'}`)
      : blocked
          .filter(({ issue }) => waitReason(issue, issues, ownerGateLabel).owner)
          .map(({ num, issue }) => `- **#${num}** ${issue.title ?? ''} — ${redactItemNotes({ issue: num, notes: issue.notes ?? null }, withhold).notes ?? 'blocked'}`);
  const classLines = groupBlockedRows(blocked, issues, lane, ownerGateLabel).map(({ label, rows }) => {
    const { first, more } = classPreview(rows, rows.length);
    const refs = first.map((r) => `#${r.num}`).join(', ');
    return `- **${label}** (${rows.length}): ${refs}${more > 0 ? ` and ${more} more` : ''}`;
  });
  if (ownerLines.length === 0 && classLines.length === 0) return [];
  return ['### Blocked', ...ownerLines, ...classLines, ''];
}

// Active entries `groupIssuesByPhase` could not place: listed so a bad `status` never hides an issue.
function renderUnclassifiedSection(unclassified: IssueRow[]): string[] {
  if (unclassified.length === 0) return [];
  const lines = ['### Unclassified (unknown queue status)'];
  for (const { num, issue } of unclassified) {
    lines.push(`- **#${num}** ${issue.title ?? ''} — status ${issue.status == null ? 'missing' : `"${issue.status}"`}`);
  }
  lines.push('');
  return lines;
}

function renderReadySection(ready: IssueRow[]): string[] {
  if (ready.length === 0) return [];
  return [
    '### Ready',
    ready.map(({ num, issue }) => `#${num} (${issue.phase ?? 'handle'})`).join(', '),
    '',
  ];
}

// Exported: matches the renderLedgerOpenSection precedent — dashboard.test.ts unit-tests the
// SECTION_CAP overflow behavior directly rather than only through formatDashboard.
export function renderRoutingSection(active: IssueRow[]): string[] {
  const routed = active.filter(({ issue }) => issue.route);
  if (routed.length === 0) return [];
  const shown = routed.slice(0, SECTION_CAP);
  const lines: string[] = ['### Routing'];
  for (const { num, issue } of shown) {
    lines.push(`- **#${num}** ${issue.title ?? ''}`);
    lines.push(`  ${renderRouteChain(issue.route, issue.phase)}`);
  }
  lines.push(...capOverflowLine(routed.length, shown.length));
  lines.push('');
  return lines;
}

export function renderWavesSection(issues: Record<string, QueueIssue>): string[] {
  const { waves, unresolved } = computeWaves(issues);
  if (waves.length === 0 && unresolved.length === 0) return [];
  const shown = waves.slice(0, SECTION_CAP);
  const lines: string[] = ['### Waves'];
  shown.forEach((wave, i) => {
    lines.push(`**Wave ${i}:** ${wave.map((n) => `#${n}`).join(', ')}`);
  });
  lines.push(...capOverflowLine(waves.length, shown.length));
  if (unresolved.length > 0) {
    lines.push(`**Unresolved (dependency cycle):** ${unresolved.map((n) => `#${n}`).join(', ')}`);
  }
  lines.push('');
  return lines;
}

// Newest first: queue and ledger carry no completion timestamp, and forge issue numbers only grow.
function renderCompletedSection(done: IssueRow[]): string[] {
  if (done.length === 0) return [];
  const shown = [...done].sort((a, b) => b.num - a.num).slice(0, SECTION_CAP);
  return [
    '### Completed (queue)',
    shown
      .map(({ num, issue }) => `#${num}${issue.pr != null ? ` → PR #${issue.pr}` : ''}`)
      .join(' · '),
    ...capOverflowLine(done.length, shown.length),
    '',
  ];
}

function renderFiledSection(filed: ReturnType<typeof discoveryFilings>, withhold: SecurityLookup | null = null): string[] {
  if (filed.length === 0) return [];
  const shown = [...filed].sort((a, b) => b.issue - a.issue).slice(0, SECTION_CAP);
  const lines: string[] = ['### Issues filed (deferred discoveries)'];
  for (const f of shown) {
    lines.push(`- **#${f.issue}** — ${redactFindingSummary({ vcode: f.vcode, issue_ref: f.issue, summary: f.summary }, withhold)} (\`${f.vcode}\`)`);
  }
  lines.push(...capOverflowLine(filed.length, shown.length));
  lines.push('');
  return lines;
}

// Shared cap idiom for the three list-rendering sections that can grow unbounded (Routing,
// Waves, Ledger open): show the first SECTION_CAP entries, then point at the rest instead of
// dumping them all — one behavior, one wording, reused at every call site (V-DRY-01 / V-INT-02).
export const SECTION_CAP = 10;

export function capOverflowLine(totalCount: number, shownCount: number): string[] {
  return totalCount > shownCount ? [`- …and ${totalCount - shownCount} more`] : [];
}

// Recency key for the sort's tiebreak: last_seen_at when present (a hook-derived row bumped by
// a repeat), else created_at, else 0 (sorts last within its severity tier rather than throwing).
const ledgerRecencyKey = (f: LedgerFinding): number => {
  const ts = f.last_seen_at ?? f.created_at;
  if (!ts) return 0;
  const parsed = Date.parse(ts);
  return Number.isNaN(parsed) ? 0 : parsed;
};

// Open findings, BLOCK first then most recent — shared by the Ledger open section and the
// --json report's `ledger_open`.
export function sortOpenFindings(findings: LedgerFinding[]): LedgerFinding[] {
  return findings
    .filter((f) => f.status === 'open')
    .slice()
    .sort((a, b) => {
      const rankDiff = severityRank(b.severity) - severityRank(a.severity);
      if (rankDiff !== 0) return rankDiff;
      return ledgerRecencyKey(b) - ledgerRecencyKey(a);
    });
}

// Exported: ADR-042 Task 2(d)/(e) unit-test this directly, not only through formatDashboard.
export function renderLedgerOpenSection(findings: LedgerFinding[], withhold: SecurityLookup | null = null): string[] {
  const openFindings = sortOpenFindings(findings);
  if (openFindings.length === 0) return [];
  const shown = openFindings.slice(0, SECTION_CAP);
  const lines: string[] = ['### Ledger open'];
  for (const f of shown) {
    const occSuffix = f.occurrences != null ? ` ×${f.occurrences}` : '';
    const issueSuffix = f.issue_ref != null ? ` (#${f.issue_ref})` : '';
    const seenSuffix = f.last_seen_at ? ` (last seen ${f.last_seen_at})` : '';
    lines.push(
      `- **${f.id ?? '?'}** \`${f.vcode}\` ${f.severity} — ${redactFindingSummary(f, withhold)}${occSuffix}${issueSuffix}${seenSuffix}`,
    );
  }
  lines.push(...capOverflowLine(openFindings.length, shown.length));
  lines.push('');
  return lines;
}

const headingLine = (heading: string) => (line: string): boolean => line.trimEnd() === `## ${heading}`;

/** Whether the checkpoint has a `## <heading>` line. A heading named inside a sentence is prose, not a section. */
export function hasCheckpointSection(checkpointBody: string | undefined, heading: string): boolean {
  return checkpointBody?.split('\n').some(headingLine(heading)) ?? false;
}

/** Trimmed body of the checkpoint's `## <heading>` section, or null when absent or empty. The heading must start its line, and the section ends at the next line that starts with `## `. */
export function checkpointSection(checkpointBody: string | undefined, heading: string): string | null {
  const lines = checkpointBody?.split('\n') ?? [];
  const start = lines.findIndex(headingLine(heading));
  if (start < 0) return null;
  const next = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  return lines.slice(start + 1, next < 0 ? undefined : next).join('\n').trim() || null;
}

const BULLET = /^[-*]\s+/;
/** What a checkpoint writes for an empty section, a note in brackets allowed (`none (barrier cleared)`). */
const EMPTY_MARKER = /^(?:none|\(none\)|[-–—]|n\/a|nothing)(?:\s+\([^)]*\))?\.?$/i;

const sectionLines = (checkpointBody: string | undefined, heading: string): string[] =>
  (checkpointSection(checkpointBody, heading) ?? '').split('\n').map((line) => line.trim());

const itemsOf = (lines: string[]): string[] => lines.map((line) => line.replace(BULLET, '')).filter((line) => line !== '' && !EMPTY_MARKER.test(line));

/** The lines of a checkpoint section without their bullets, blank lines and empty markers. */
export const checkpointItems = (checkpointBody: string | undefined, heading: string): string[] => itemsOf(sectionLines(checkpointBody, heading));

/** The workers of `## In-flight workers`: one bullet each (`checkpoint-protocol.md`), so a sentence or a wrapped line there is no worker. */
export const checkpointWorkers = (checkpointBody: string | undefined): string[] =>
  itemsOf(sectionLines(checkpointBody, 'In-flight workers').filter((line) => BULLET.test(line)));

function renderActiveWorkersSection(checkpointBody: string | undefined): string[] {
  const workers = checkpointWorkers(checkpointBody);
  return workers.length === 0 ? [] : ['### Active workers', ...workers.map((worker) => `- ${worker}`), ''];
}

export { formatScopeLabel };

const enabledLabel = (v: boolean | undefined, dflt: boolean): string =>
  (v ?? dflt) ? 'enabled' : 'disabled';

/**
 * Human-readable summary of the campaign-shaping config fields, for the routine-resume
 * confirmation gate (coordinator.md § Bootstrap preflight). Defaults mirror config-template.md,
 * with one deliberate exception: `merge_mode` has no default (ruling R-002,
 * `documentation/reference/product-principles.md`) — an absent value renders as an explicit
 * unset sentinel rather than silently falling back to `"immediate"`.
 * Deliberately NOT folded into formatDashboard(): `bun run status` runs on every orchestrator
 * turn, and this belongs at launch confirmation only.
 */
export function renderConfigSummary(config: ConfigSummaryInput): string {
  const kz = config.kaizen?.enabled ?? false;

  return [
    '## Campaign configuration',
    '',
    `**Scope:** ${formatScopeLabel(readScope(config), 'markdown')}`,
    `**Merge mode:** ${config.merge_mode ?? 'unset (bootstrap-blocking)'}`,
    `**Parallel max:** ${parallelMaxOf(config)}`,
    `**Kaizen:** ${enabledLabel(kz, false)}`,
    `**Docs governance:** ${enabledLabel(writeGovernanceActive(config.docs_governance), true)}`,
    `**Incident mode:** ${enabledLabel(config.incident_mode?.enabled, false)}`,
  ].join('\n');
}

export type QueueHealth = 'healthy' | 'stalled' | 'degraded';

/**
 * Queue health verdict for the dashboard's Counts block. Deliberately narrow: inputs are the
 * three counts `formatDashboard()` already has in hand (forge availability, blocked count,
 * in-flight count) — not doc-health, which `bun run status` never reads, so folding it in would
 * assert something true about a signal this function cannot see. The label stays scoped to what
 * it actually covers.
 *
 * Priority order is load-bearing: an unreachable forge means the counts below cannot be trusted,
 * so `degraded` is checked first and overrides everything else regardless of blocked/in-flight.
 */
export function computeQueueHealth(input: {
  forgeOk: boolean;
  blockedCount: number;
  inFlightCount: number;
}): QueueHealth {
  if (!input.forgeOk) return 'degraded';
  if (input.blockedCount > 0 && input.inFlightCount === 0) return 'stalled';
  return 'healthy';
}

const QUEUE_HEALTH_ICON: Record<QueueHealth, string> = {
  healthy: '✓',
  stalled: '⚠',
  degraded: '✗',
};

export function renderQueueHealthLine(verdict: QueueHealth, blockedCount: number): string {
  const label = verdict.toUpperCase();
  if (verdict === 'stalled') {
    return `**Queue health:** ${QUEUE_HEALTH_ICON[verdict]} ${label} (${blockedCount} blocked, none in-flight)`;
  }
  if (verdict === 'degraded') {
    return `**Queue health:** ${QUEUE_HEALTH_ICON[verdict]} ${label} (forge unavailable)`;
  }
  return `**Queue health:** ${QUEUE_HEALTH_ICON[verdict]} ${label}`;
}

/**
 * Every open PR in the order to merge it (`mergeNextOrder`), each with its blocker; `ciFixIssues`
 * merge first. `crossRepo` null means the issue bodies were not read, so cross-repo blockers are
 * unknown — said so, never shown as clear.
 */
export function renderMergeNextSection(
  issues: Record<string, QueueIssue>,
  ciFixIssues: number[] = [],
  crossRepo: CrossRepoBlocker[] | null = [],
): string[] {
  const { items, cycles } = mergeNextOrder(issues, ciFixIssues, crossRepo ?? []);
  if (items.length === 0 && cycles.length === 0) return [];
  const shown = items.slice(0, SECTION_CAP);
  return [
    '### Merge next',
    ...shown.map((item, i) => `${i + 1}. ${formatMergeNextItem(item)}`),
    ...capOverflowLine(items.length, shown.length),
    ...cycles.map((c) => `- **Cycle, not ordered:** ${c.map((n) => `#${n}`).join(', ')} — their stack or depends_on edges loop`),
    ...(crossRepo === null ? ['- cross-repo dependencies not read: the forge issue list failed'] : []),
    '',
  ];
}

export function renderStackMergeOrderSection(issues: Record<string, QueueIssue>): string[] {
  const stacks = stackMergeOrder(issues);
  if (stacks.length === 0) return [];
  const shown = stacks.slice(0, SECTION_CAP);
  return [
    '### Stacked PR merge order',
    ...shown.map((s) => `- ${formatStackMergeOrder(s)}`),
    ...capOverflowLine(stacks.length, shown.length),
    '',
  ];
}

/** The campaign facts the page leads with, from the same report as `--json`: what the text dashboard repeats. */
export type DashboardView = Pick<StatusReport, 'headline' | 'stage_counts' | 'moves' | 'scope_record' | 'decisions' | 'forge_checked'> &
  Partial<Pick<StatusReport, 'agent_wait' | 'issues_per_pr' | 'budget' | 'run' | 'pending_decisions' | 'concept_approvals' | 'waiting_on_owner'>>;

const DECISIONS_SHOWN = 3;

const waitText = (ms: number): string => (ms < 60_000 ? `${Math.floor(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

/** A median that was not read is "no reading", never 0: a 0 is a measured wait. */
function agentWaitText(wait: StatusReport['agent_wait'] | undefined): string {
  if (!wait) return 'no reading';
  const { median_ms, pull_requests, without_reading } = wait;
  if (pull_requests === 0) return 'no reading (no merged pull request recorded)';
  const merged = `${pull_requests} merged pull request${pull_requests === 1 ? '' : 's'}`;
  if (median_ms === null) return `no reading; ${merged} without one`;
  const read = pull_requests - without_reading;
  return `median ${waitText(median_ms)} over ${without_reading ? `${read} of ` : ''}${merged}`;
}

// The page's header in text: headline, board counts, the owner's moves, the scope and the latest decisions.
export function renderViewSection(view: DashboardView, scopeLabel: string): string[] {
  const c = view.stage_counts;
  const lines = [
    `**Headline:** ${view.headline.text}${view.headline.source === 'generated' ? ' _(generated)_' : ''}`,
    `**Board:** ${c.done} done · ${c.in_review} in review · ${c.on_you} on you · ${c.blocked} blocked · ${c.parked} parked · ${c.not_started} not started${view.forge_checked ? '' : ' · forge not checked'}`,
    `**CI wait (7 days):** ${agentWaitText(view.agent_wait)}`,
    `**Issues per merged pull request (7 days):** ${view.issues_per_pr ? ratioLine(view.issues_per_pr) : 'not read'}`,
    '',
  ];
  const concepts = view.concept_approvals ?? [];
  if (view.moves.length || concepts.length) {
    lines.push('### Your move', ...view.moves.map((m, i) => `${i + 1}. ${m.text}`));
    if (concepts.length) lines.push(conceptHeadText(concepts.length), ...concepts.map((c) => `- ${conceptRowText(c)}`));
    lines.push('');
  }
  lines.push('### Scope');
  if (!view.scope_record.recorded) lines.push(scopeLabel);
  for (const e of view.scope_record.entries) {
    const refs = e.refs?.length ? ` (${e.refs.map((n) => `#${n}`).join(', ')})` : '';
    lines.push(`- **${SCOPE_LABELS[e.kind]}:** ${e.text}${refs}${e.reason ? ` — ${e.reason}` : ''} · since ${e.set_at}`);
  }
  lines.push('');
  const decisions = view.decisions.filter((d) => d.kind !== ROUTE_KIND);
  if (decisions.length) {
    const shown = decisions.slice(0, DECISIONS_SHOWN);
    lines.push('### Decisions', ...shown.map((d) => `- ${d.at.slice(0, 10)} ${d.text}`), ...capOverflowLine(decisions.length, shown.length), '');
  }
  return lines;
}

/** Route, decisions and coordination, then the parked decisions waiting on the owner. */
export function renderRunSection(view: Pick<StatusReport, 'run' | 'pending_decisions'>): string[] {
  const lines = ['### Run', ...runRows(view.run).map((r) => `- **${r.key}:** ${r.value}`), ''];
  if (view.pending_decisions.length) {
    lines.push(`### Decisions waiting for you (${view.pending_decisions.length}) — ${DECIDE_HINT}`);
    for (const d of view.pending_decisions) lines.push(`- **${d.id}** ${d.question} — recommended: ${d.recommended} · holds ${d.waiting_items}`);
    lines.push('');
  }
  return lines;
}

/** The usage reading, the workers it allows and the weekly forecast; `usage not probed` without a reading. */
export function renderBudgetSection(budget: BudgetPanel): string[] {
  return ['### Usage budget', ...budgetRows(budget).map((r) => `- **${r.key}:** ${r.value}`), ''];
}

export function formatDashboard(opts: {
  scope?: CampaignScope;
  checkpoint: CheckpointMeta;
  queue: QueueJson;
  ledger: LedgerJson;
  forge: ForgeCounts;
  checkpointBody?: string;
  /** The report's header facts; absent ⇒ the dashboard prints only the queue sections. */
  view?: DashboardView;
  /** Unmet cross-repo dependencies, named in "Merge next"; absent ⇒ none computed (no forge read), null ⇒ the read failed. */
  crossRepoBlockers?: CrossRepoBlocker[] | null;
  /** The account's lane; another lane's label is what makes a row `another_lane`. Absent ⇒ the legacy own lanes. */
  lane?: string | null;
  /** Label marking owner-gated issues (`decisions.owner_gate.pending_label`). Absent ⇒ `needs-owner`. */
  ownerGateLabel?: string | null;
  /** Keep security-sensitive notes and finding summaries; off by default. */
  includeSecurityText?: boolean;
}): string {
  const { scope, checkpoint, queue, ledger, forge, checkpointBody, view, crossRepoBlockers, lane, ownerGateLabel } = opts;
  const withhold = opts.includeSecurityText ? null : buildSecurityLookup(queue, ledger);
  const issues = queue.issues ?? {};
  const findings = ledger.findings ?? [];
  const { active, done, inFlight, blocked, ready, unclassified, crossRepo } = groupIssuesByPhase(issues);
  const { queue: q, ledger: ledgerCounts } = computeStatusCounts(issues, findings);
  const filed = discoveryFilings(findings);
  const scopeLabel = formatScopeLabel(scope, 'markdown');

  const lines: string[] = [];

  lines.push('## Campaign status');
  lines.push('');
  lines.push(
    `**Scope:** ${scopeLabel} · **Turn:** ${checkpoint.orchestrator_turn_id ?? '—'} · **Queue refreshed:** ${queue.refreshed_at ?? '—'}`,
  );
  lines.push('');

  if (forge.ok) {
    lines.push(
      `**Forge:** ${forge.openIssues} open issue${forge.openIssues === 1 ? '' : 's'} · ${forge.openPrs} open PR${forge.openPrs === 1 ? '' : 's'}`,
    );
  } else {
    lines.push(`**Forge:** unavailable (${forge.error ?? 'gh failed'})`);
  }
  lines.push(
    `**Queue:** ${q.active} active · ${q.done} done · ${q.in_flight} in-flight · ${q.blocked} blocked · ${q.ready} ready${q.unclassified > 0 ? ` · ${q.unclassified} unclassified` : ''}`,
  );
  lines.push(
    `**Ledger:** ${ledgerCounts.open} open (BLOCK ${ledgerCounts.block} · WARN ${ledgerCounts.warn} · INFO ${ledgerCounts.info}) · ${ledgerCounts.deferred} deferred`,
  );
  const queueHealth = computeQueueHealth({
    forgeOk: forge.ok,
    blockedCount: blocked.length,
    inFlightCount: inFlight.length,
  });
  lines.push(renderQueueHealthLine(queueHealth, blocked.length));
  if (crossRepo.length > 0) {
    const shown = crossRepo.slice(0, SECTION_CAP);
    lines.push(`Cross-repo entries not shown: ${crossRepo.length} (${shown.join(', ')}${crossRepo.length > shown.length ? ', …' : ''})`);
  }
  lines.push('');
  if (view) lines.push(...renderViewSection(view, scopeLabel));
  if (view?.budget) lines.push(...renderBudgetSection(view.budget));
  if (view?.run && view.pending_decisions) lines.push(...renderRunSection({ run: view.run, pending_decisions: view.pending_decisions }));

  lines.push(...renderInFlightSection(inFlight, withhold));
  lines.push(...renderBlockedSection(blocked, issues, lane, ownerGateLabel, withhold, view?.waiting_on_owner));
  lines.push(...renderUnclassifiedSection(unclassified));
  lines.push(...renderReadySection(ready));
  lines.push(...renderRoutingSection(active));
  lines.push(...renderWavesSection(issues));
  lines.push(...renderMergeNextSection(issues, trunkFixIssues(issues), crossRepoBlockers));
  lines.push(...renderStackMergeOrderSection(issues));
  lines.push(...renderCompletedSection(done));
  lines.push(...renderFiledSection(filed, withhold));
  lines.push(...renderLedgerOpenSection(findings, withhold));
  lines.push(...renderActiveWorkersSection(checkpointBody));

  return lines.join('\n').trimEnd();
}
