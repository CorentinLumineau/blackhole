import { readScope } from '../../forge-scope.ts';
import { KAIZEN_LOOP_INTERVAL } from '../config-defaults.ts';
import { joinTarget, type DetectedPeer, type DetectResult } from '../peer-campaigns.ts';
import { readLaneConfig } from '../lane.ts';
import { MERGE_MODES, type StackMergeMode } from '../merge-modes.ts';
import { formatScopeLabel } from './dashboard.ts';
import type { ReleaseDiscovery } from '../release-discovery.ts';
import { budgetRow, pacingRow, rowSettings, type CatchupInput } from './launch-budget-rows.ts';
import { autonomyRow, otherConfigRow, plural, releaseContractRow, resourcePolicyRow, runPacingRow, waveSchedulingRow } from './launch-config-rows.ts';
import { decisionsMode, QUESTIONS_PER_CARD, rawDecisionsMode, retiredSleepModeWarning } from './pending-decisions.ts';
import { writeGovernanceActive } from '../merge-gate/review-artifact.ts';
import { roadmapRow } from './roadmap-row.ts';
import { statusPageRow, type StatusPageInput } from './status-page-row.ts';
import { targetHeading, type LaunchTarget } from './launch-target.ts';
import { LAUNCH_ROW_KEYS, type BudgetPanel, type ConfigSummaryInput, type GateOption, type LaunchRow, type LaunchRowKey, type QueueJson, type StatusReport } from './types.ts';

// The executive-summary launch gate: one row per section, each with a one-line consequence, and
// the Accept / Adjust question cards built from those rows. Pure: every input is already read;
// `launch-cli.ts` does the I/O. The Budget row reads the status page's own
// `BudgetPanel` (`budget.ts`), so the gate and the page never disagree.

// Re-exported: callers import the row keys and row types from here.
export { LAUNCH_ROW_KEYS };
export type { GateOption, LaunchRow, LaunchRowKey };

/** A consequence must read on its own on a card line. */
export const MAX_CONSEQUENCE_CHARS = 140;

export type GateQuestion = { row: LaunchRowKey; header: string; question: string; multiSelect: false; options: GateOption[] };
export type GateCard = { questions: GateQuestion[] };

export type LaunchSummaryInput = {
  report: StatusReport;
  config: ConfigSummaryInput & Record<string, unknown> & { catchup?: unknown };
  budget: BudgetPanel;
  statusPage: StatusPageInput;
  /** Present for `catchup` mode: the Pacing row shows the floor reading and the Budget row the floor budget; absent: the run's Pacing row. */
  catchup?: CatchupInput;
  /** `scripts/peer-campaigns.ts detect`; absent when detection did not run (no git clone): the row shows the configured role only. */
  peers?: DetectResult;
  /** `queue.json`, read after the bootstrap re-score: the Roadmap row ranks its ready issues. Absent: the row shows none. */
  queue?: QueueJson;
  /** `readReleaseDiscovery`; absent when the git log could not be read: no Release contract row. */
  release?: ReleaseDiscovery;
  /** Print-only mode (`launch-gate.md`): the Decisions row says nothing is asked at launch. */
  printOnly?: boolean;
  /** `liveAccountWindows(...).length` over `usage-history.jsonl`; absent: no history read. Two or more with no lane: the Peers row notes it. */
  accountWindows?: number;
};

const ACCEPT: GateOption = { label: 'Accept', description: 'Keep this section as shown.' };

const ADJUST: Partial<Record<LaunchRowKey, string>> = {
  scope: 'Open step 1: the scope filter and the targeted-issues preview.',
  merge: 'Open step 2, then step 3 when the answer is gated batch.',
  budget: 'Open step 4: parallel_max, then the usage caps (enabled, 5-hour stop line, weekly target).',
  status_page: 'Turn the status page on or off in config.json.',
  kaizen_staging: 'Open step 5: the kaizen block.',
  pacing: 'Change the weekly or 5h target, the 5h caps or the lane for this invocation only; config.json is untouched.',
};

function scopeRow(report: StatusReport, config: ConfigSummaryInput & { repo?: string; target_branch?: string }): LaunchRow {
  const q = report.counts.queue;
  const forge = report.forge.ok ? `${report.forge.openIssues} open issues / ${report.forge.openPrs} open PRs` : 'forge not read';
  return {
    key: 'scope',
    label: 'Scope',
    header: 'Scope',
    value: `${config.repo ?? 'no repo'}${config.target_branch ? ` (into ${config.target_branch})` : ''} · ${formatScopeLabel(readScope(config), 'markdown')} · ${q.ready} ready / ${q.blocked} blocked / ${q.in_flight} in flight · ${forge}`,
    consequence: 'The campaign works only these issues; anything outside the filter is left alone.',
    adjustable: true,
  };
}

const orderRow = (): LaunchRow => ({
  key: 'order',
  label: 'Order',
  header: 'Order',
  value: 'bugs first, then Pareto priority · stacking on',
  consequence: 'Bugs land before features; a PR that overlaps another stacks on it instead of waiting.',
  adjustable: false,
});

/** Per merge mode: the gate option, who merges and what it means; keyed by the shared `MERGE_MODES` so a new mode cannot be left out. */
const MERGE: Record<StackMergeMode, GateOption & { who: string; consequence: string }> = {
  immediate: { label: 'Immediate', description: 'Merge each PR as it reaches LGTM.', who: 'blackhole merges', consequence: 'Each PR merges as soon as it reaches LGTM with CI green.' },
  'gated-batch': { label: 'Gated batch', description: 'Wait for every in-scope PR to reach LGTM, then merge in dependency order.', who: 'blackhole merges', consequence: 'PRs wait until every in-scope PR reaches LGTM, then merge in dependency order.' },
  'leave-open': { label: 'Leave open', description: 'Drive every PR to LGTM and leave it open for you to merge.', who: 'you merge', consequence: 'Every PR is driven to LGTM and left open for you to review and merge.' },
};
const MERGE_OPTIONS: GateOption[] = MERGE_MODES.map((m) => ({ label: MERGE[m].label, description: MERGE[m].description }));

function mergeRow(mode: string | undefined): LaunchRow {
  const base = { key: 'merge' as const, label: 'Merge', header: 'Merge', adjustable: true };
  const known = (MERGE_MODES as readonly string[]).includes(mode ?? '') ? MERGE[mode as StackMergeMode] : undefined;
  if (known) return { ...base, value: `${mode} · ${known.who}`, consequence: known.consequence };
  return {
    ...base,
    value: mode ? `${mode} (unknown)` : 'unset',
    consequence: 'No valid merge mode is set: one must be picked before the campaign can start (R-002).',
    options: MERGE_OPTIONS,
  };
}

const TRIGGERS: Record<string, string> = { 'on-empty': 'when the queue empties', manual: 'only on request' };

export function kaizenRow(config: ConfigSummaryInput & { kaizen?: { trigger?: string } }): LaunchRow {
  const kz = config.kaizen?.enabled === true;
  const trigger = config.kaizen?.trigger ?? 'on-empty';
  const staging = writeGovernanceActive(config.docs_governance);
  const cadence = TRIGGERS[trigger] ?? `every ${KAIZEN_LOOP_INTERVAL} loops`;
  return {
    key: 'kaizen_staging',
    label: 'Kaizen and staging',
    header: 'Kaizen',
    value: `kaizen ${kz ? `on (trigger ${trigger})` : 'off'} · staging carry ${staging ? 'on' : 'off'}`,
    consequence: `${kz ? `Improvement hunts file issues ${cadence}` : 'No improvement hunts run'}; ${staging ? 'staged docs carry into each PR' : 'no staged docs are carried'}.`,
    adjustable: true,
  };
}

const PEER_STOP: GateOption = { label: 'Stop', description: 'End this bootstrap and release this session; the other campaign keeps the clone.' };
const PEER_TAKE_OVER: GateOption = {
  label: 'Take over after drain',
  description: 'Spawn nothing now; re-run detect on each resume and start once no live peer remains.',
};
const peerJoin = (hostSession: string): GateOption => ({
  label: 'Join as peer',
  description: `Write usage_budget.coordination role peer, manager_session ${hostSession}, and share its usage budget.`,
});
/** How many unreadable registry files or unchecked sessions the Peers row names before it only counts. */
const MAX_NAMED_UNREADABLE = 3;
const firstNames = (names: string[]): string => `${names.slice(0, MAX_NAMED_UNREADABLE).join(', ')}${names.length > MAX_NAMED_UNREADABLE ? ', …' : ''}`;
const peerName = (p: DetectedPeer): string => p.worktree.split('/').filter(Boolean).pop() ?? p.worktree;

/** The configured coordination role, before peer detection. */
function rolePeersRow(config: Record<string, unknown>): LaunchRow {
  const { role, manager_session, peer_floor } = rowSettings(config).settings.coordination;
  const base = { key: 'peers' as const, label: 'Peers', header: 'Peers', adjustable: false };
  if (role === 'manager') return { ...base, value: 'manager', consequence: 'This session grants worker slots to the peer sessions sharing its usage budget.' };
  if (role === 'peer') {
    return { ...base, value: `peer of ${manager_session}`, consequence: `Beyond ${plural(peer_floor, 'worker')}, this session waits for slots granted by ${manager_session}.` };
  }
  return { ...base, value: 'solo', consequence: 'This session spends the usage budget alone; no other session is coordinated.' };
}

/**
 * Peers (ADR-057). A live peer not yet coordinated with this session turns the row into the gate's
 * stop / join / take-over question; a coordinated peer (it names this session as manager, or it is
 * the manager this session joined) never asks again. A clean detection says its reach.
 */
function peersRow(config: Record<string, unknown>, detected: DetectResult | undefined): LaunchRow {
  const row = rolePeersRow(config);
  if (!detected) return row;
  const open = detected.peers.filter((p) => !p.coordinated);
  const { unreadable } = detected;
  const unverified = detected.unverified_sessions ?? [];
  if (open.length || unreadable || unverified.length) {
    // Only an uncoordinated peer can be joined: a coordinated one already shares this budget, and
    // its `manager_session` may be this session's own id. A session that peers already name as
    // their manager never joins another: their slot requests would go unanswered.
    const join = detected.peers.some((p) => p.names_me) ? null : joinTarget(open);
    const list = open.map((p) => `${peerName(p)} (turn ${p.turn}, heartbeat ${p.heartbeat_age_minutes}m ago)`).join(', ');
    const unread = [
      ...(unreadable ? [`${unreadable} unreadable: ${firstNames(detected.unreadable_files)}`] : []),
      ...(unverified.length ? [`${plural(unverified.length, 'unchecked session')}: ${firstNames(unverified)}`] : []),
    ].join('; ');
    const value = !open.length ? `unknown (${unread})` : `${plural(open.length, 'live peer')} in this clone: ${list}${unread ? `; ${unread}` : ''}`;
    return {
      ...row,
      value,
      consequence: open.length
        ? 'Another campaign runs in this clone: stop, join it, or take over after it drains; this session never starts as solo.'
        : unverified.length
          ? 'The process list could not be read, so a campaign may be live: stop, or take over once it reads; never solo.'
          : 'Unreadable peer records may be a live campaign: stop, or take over once they clear; never starts as solo.',
      adjustable: true,
      options: join ? [PEER_STOP, peerJoin(join), PEER_TAKE_OVER] : [PEER_STOP, PEER_TAKE_OVER],
    };
  }
  const naming = detected.peers.filter((p) => p.names_me);
  if (naming.length && rowSettings(config).settings.coordination.role === 'solo') {
    return {
      ...row,
      value: `manager of ${plural(naming.length, 'live peer')} in this clone: ${naming.map(peerName).join(', ')}`,
      consequence: 'A live peer runs as peer of this session, so it acts as manager and grants worker slots from its usage budget.',
    };
  }
  if (detected.peers.length) return row;
  return detected.reach === 'clone+forge' ? forgeLegRow(row, detected) : { ...row, value: `${row.value} (no live peer in this clone)` };
}

/**
 * Display only: two accounts reading usage for one campaign with no lane share the legacy claim
 * labels, so neither sees the other's claims as foreign. The note never changes the row's verdict,
 * options or consequence; `catchup.lane` (or `--lane`) per account is the fix it names.
 */
function withAccountNote(row: LaunchRow, accountWindows: number | undefined, lane: string | null): LaunchRow {
  if (lane !== null || accountWindows === undefined || accountWindows < 2) return row;
  return { ...row, value: `${row.value}; ${accountWindows} accounts read usage with no lane set: set catchup.lane per account` };
}

const issueList = (nums: number[]): string => nums.map((n) => `#${n}`).join(', ');

/**
 * Peers once the forge leg ran (`detect --issue`s) and no clone peer is open. Display only: a hold
 * names the issue and who holds it, a failed read says `unknown`, never `solo`; both keep the
 * issue-level claim guard as the real gate.
 */
function forgeLegRow(row: LaunchRow, detected: DetectResult): LaunchRow {
  const held = detected.forge_peers ?? [];
  const failed = detected.forge_failed ?? [];
  const checked = detected.forge_checked ?? [];
  const holds = held.map((h) => `#${h.issue} (${h.held_by})`).join(', ');
  const unread = `forge unreadable for ${issueList(failed)}`;
  if (held.length) {
    return {
      ...row,
      value: `no live peer in this clone; another lane holds ${holds} on the forge${failed.length ? `; ${unread}` : ''}`,
      consequence: 'The claim guard refuses each held issue while the hold lasts; the rest of the queue runs.',
    };
  }
  if (failed.length) {
    return {
      ...row,
      value: `unknown (${unread}; no live peer in this clone)`,
      consequence: 'Another lane may hold those issues; the claim guard rechecks each one before dispatch. Check forge auth, then re-run.',
    };
  }
  return { ...row, value: `${row.value} (no live peer in this clone; forge clear for ${issueList(checked)})` };
}

/**
 * Decisions (`decision-parking.md`, ADR-059): display-only. The mode, how many decisions wait for
 * `/blackhole decide` (`waiting` null: the file is unreadable), and a retired `sleep_mode` block,
 * named and ignored. Print-only mode is never read from config (`--unattended`, `launch-gate.md`).
 */
export function decisionsRow(config: Record<string, unknown>, waiting: number | null, printOnly = false): LaunchRow {
  const base = { key: 'decisions' as const, label: 'Decisions', header: 'Decisions', adjustable: false };
  const raw = rawDecisionsMode(config);
  const mode =
    decisionsMode(config) === 'ask' ? 'ask' : raw === undefined ? 'park (default)' : raw === 'park' ? 'park' : `park (invalid decisions.mode ${JSON.stringify(raw)})`;
  const wait = waiting === null ? 'parked decisions unreadable' : waiting ? `${waiting} waiting — run /blackhole decide` : 'none waiting';
  const parts = [mode, wait];
  const retired = retiredSleepModeWarning(config);
  if (retired) parts.push('retired sleep_mode ignored');
  const consequence = retired
    ? `${retired}.`
    : decisionsMode(config) === 'ask'
      ? 'Every gate asks as it comes; set decisions.mode to park (or remove it) to answer them in rounds.'
      : `Gates park their questions; /blackhole decide asks them all, most-blocking first. ${printOnly ? 'This launch asks nothing (print-only).' : 'This launch gate still asks.'}`;
  return { ...base, value: parts.join(' · '), consequence };
}

/** The 14 rows in `LAUNCH_ROW_KEYS` order (15 with the Release contract row, shown only while `release` is undeclared); a catchup swaps in its own Pacing row. */
export function buildLaunchSummary({ report, config, budget, statusPage, catchup, peers, queue, release, printOnly, accountWindows }: LaunchSummaryInput): LaunchRow[] {
  const floorBudget = catchup && !('invalid' in catchup) ? catchup.budget : undefined;
  const catchupCap = catchup && !('invalid' in catchup) ? (catchup.parallelMax ?? null) : null;
  const pinned = catchup !== undefined && !('invalid' in catchup) && catchup.pinned === true;
  const lane = (catchup && !('invalid' in catchup) ? catchup.preset.lane : null) ?? readLaneConfig(config).lane;
  return [
    scopeRow(report, config), orderRow(), roadmapRow(queue, config), mergeRow(config.merge_mode),
    catchup ? pacingRow(catchup) : runPacingRow(config, budget),
    budgetRow(budget, config, floorBudget, catchupCap, report.run?.route?.worker_cap ?? null, pinned), statusPageRow(statusPage), kaizenRow(config),
    ...[releaseContractRow(config, release ?? null)].filter((r): r is LaunchRow => r !== null),
    autonomyRow(config), resourcePolicyRow(), waveSchedulingRow(config),
    withAccountNote(peersRow(config, peers), accountWindows, lane), decisionsRow(config, report.run ? report.run.parked : 0, printOnly), otherConfigRow(config),
  ];
}

const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/**
 * The summary as one markdown table, the text the launch gate prints verbatim; each warning is a `> `
 * line above it. With `target`, the heading names the resolved repository and campaign directory.
 */
export function renderLaunchSummary(rows: LaunchRow[], warnings: string[] = [], target?: LaunchTarget): string {
  return [
    target ? targetHeading(target) : '## Launch summary',
    '',
    ...(warnings.length ? [...warnings.map((w) => `> ${w}`), ''] : []),
    '| Section | Now | Consequence |',
    '|---------|-----|-------------|',
    ...rows.map((r) => `| ${r.label} | ${cell(r.value)} | ${cell(r.consequence)} |`),
    '',
  ].join('\n');
}

/** The compact preview of one row: its label and current value, nothing else. */
function rowPreview(r: LaunchRow): string {
  return `row: ${r.label}\nnow: ${r.value}`;
}

/**
 * One question per adjustable row, `QUESTIONS_PER_CARD` per card. The caller prints the summary as chat
 * text before the cards; the first option of each question previews only that row (`rowPreview`), never
 * the table, warnings or target. Print-only mode asks nothing.
 */
export function gateCards(rows: LaunchRow[], { printOnly }: { printOnly: boolean }): GateCard[] {
  if (printOnly) return [];
  const questions: GateQuestion[] = rows
    .filter((r) => r.adjustable)
    .map((r) => {
      const adjustDesc =
        r.key === 'budget' && r.value.includes('autoscaled:')
          ? 'Set a per-invocation --parallel-max cap, or adjust the 5h caps and pace targets.'
          : (ADJUST[r.key] ?? 'Change this section.');
      return {
        row: r.key,
        header: r.header,
        question: `${r.label}: ${r.consequence}`,
        multiSelect: false,
        options: (r.options ?? [ACCEPT, { label: 'Adjust', description: adjustDesc }]).map((o, i) => (i === 0 ? { ...o, preview: rowPreview(r) } : o)),
      };
    });
  const cards: GateCard[] = [];
  for (let i = 0; i < questions.length; i += QUESTIONS_PER_CARD) cards.push({ questions: questions.slice(i, i + QUESTIONS_PER_CARD) });
  return cards;
}
