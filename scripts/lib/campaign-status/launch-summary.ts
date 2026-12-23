import { readScope } from '../../forge-scope.ts';
import { adjustPacing, type CatchupConfig, type Pacing } from '../catchup.ts';
import { KAIZEN_LOOP_INTERVAL } from '../config-defaults.ts';
import { joinTarget, type DetectedPeer, type DetectResult } from '../peer-campaigns.ts';
import { readLaneConfig } from '../lane.ts';
import { FIVE_HOUR_MINUTES, WEEK_HOURS } from '../pace-floor.ts';
import { MERGE_MODES, type StackMergeMode } from '../stack-lifecycle.ts';
import { DEFAULT_USAGE_BUDGET, type UsageBudgetConfig } from '../usage-budget.ts';
import { cappedParallelMax, resolveBudgetSettings, scalingNote, when } from './budget.ts';
import { capWorkersByRoute } from '../run-context.ts';
import { formatScopeLabel } from './dashboard.ts';
import type { ReleaseDiscovery } from '../release-discovery.ts';
import { autonomyRow, otherConfigRow, plural, releaseContractRow, resourcePolicyRow, runPacingRow, waveSchedulingRow } from './launch-config-rows.ts';
import { decisionsMode, QUESTIONS_PER_CARD, rawDecisionsMode, retiredSleepModeWarning } from './pending-decisions.ts';
import { writeGovernanceActive } from '../merge-gate/review-artifact.ts';
import { roadmapRow } from './roadmap-row.ts';
import { statusPageRow, type StatusPageInput } from './status-page-row.ts';
import { targetHeading, type LaunchTarget } from './launch-target.ts';
import { LAUNCH_ROW_KEYS, type BudgetPanel, type ConfigSummaryInput, type GateOption, type LaunchRow, type LaunchRowKey, type QueueJson, type StatusReport } from './types.ts';

// The executive-summary launch gate: one row per section, each with a one-line consequence, and
// the Accept / Adjust question cards built from those rows. Pure: every input is already read;
// `scripts/campaign-status.ts --summary` does the I/O. The Budget row reads the status page's own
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
  config: ConfigSummaryInput & Record<string, unknown>;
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

/** The catchup launch inputs (ADR-054 C2): the effective preset after the invocation's overrides, the
 * effective floor (null when usage is unreadable), the pace reading and the floor budget the Budget
 * row judges by; or the invalid-block message, shown on the Pacing row instead of a throw. */
export type CatchupInput =
  | { invalid: string }
  | { preset: CatchupConfig; floorPct: number | null; pacing: Pacing; budget: UsageBudgetConfig; overridden?: string[]; parallelMax?: number | null };

const ACCEPT: GateOption = { label: 'Accept', description: 'Keep this section as shown.' };

const ADJUST: Partial<Record<LaunchRowKey, string>> = {
  scope: 'Open step 1: the scope filter and the targeted-issues preview.',
  merge: 'Open step 2, then step 3 when the answer is gated batch.',
  budget: 'Open step 4: parallel_max, then the usage caps (enabled, 5-hour stop line, weekly target).',
  status_page: 'Turn the status page on or off in config.json.',
  kaizen_staging: 'Open step 5: the kaizen block.',
  pacing: 'Change the weekly or 5h target, the 5h caps or the lane for this invocation only; config.json is untouched.',
};


const pct = (x: number): string => `${Number(x.toFixed(2))}%`;
/** The `usage_budget` the rows show: the resolved one, or the defaults when it is invalid (then `invalid` says why). */
function rowSettings(config: Record<string, unknown>): { settings: UsageBudgetConfig; invalid: string | null } {
  const r = resolveBudgetSettings(config);
  return r.invalid === null ? { settings: r.budget, invalid: null } : { settings: DEFAULT_USAGE_BUDGET, invalid: r.invalid };
}

function scopeRow(report: StatusReport, config: ConfigSummaryInput & { repo?: string }): LaunchRow {
  const q = report.counts.queue;
  const forge = report.forge.ok ? `${report.forge.openIssues} open issues / ${report.forge.openPrs} open PRs` : 'forge not read';
  return {
    key: 'scope',
    label: 'Scope',
    header: 'Scope',
    value: `${config.repo ?? 'no repo'} · ${formatScopeLabel(readScope(config), 'markdown')} · ${q.ready} ready / ${q.blocked} blocked / ${q.in_flight} in flight · ${forge}`,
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

const NO_LIMIT = 'No usage limit:';

/** The row enforces no usage cap on the run: invalid block, pacing off, no reading, or a reading with no current window. A catchup fails closed instead, so it is never unlimited. */
const noLimit = (b: BudgetPanel, invalid: string | null, settings: UsageBudgetConfig, catchup: boolean): boolean => !catchup && (invalid !== null || !settings.enabled || !b.probed || b.verdict === 'unavailable');

const NO_LIMIT_OPTIONS: GateOption[] = [
  { label: 'Set usage caps', description: 'Open step 4: parallel_max, then enabled, the 5-hour stop line and the weekly target.' },
  { label: 'Run with no limit', description: 'Leave usage_budget as it is: workers run up to parallel_max whatever the usage; recorded as your decision.' },
];

type BudgetState = { b: BudgetPanel; settings: UsageBudgetConfig; invalid: string | null; workers: number; parallelMax: number; catchup: boolean; catchupCap: number | null };

function budgetConsequence({ b, settings, invalid, workers, parallelMax, catchup, catchupCap }: BudgetState): string {
  if (catchup && (!b.probed || b.verdict === 'unavailable' || b.verdict === null || b.verdict === 'SKIP' || b.weekly_pct === null)) {
    return 'Usage unreadable: the catchup skips and spawns nothing (fail-closed).';
  }
  const unlimited = (why: string) => `${NO_LIMIT} ${why}, so up to ${plural(parallelMax, 'worker')} (parallel_max) run whatever the usage.`;
  if (invalid) return unlimited('usage_budget is invalid');
  if (!settings.enabled) return unlimited('pacing is off');
  if (!b.probed) return unlimited('usage not probed');
  if (b.verdict === 'unavailable') return unlimited('no current usage window');
  const t = { ...settings.five_hour, ...settings.weekly };
  switch (b.verdict) {
    case 'GO': {
      const starts = `${plural(workers, 'worker')} ${workers === 1 ? 'starts' : 'start'} now`;
      if (catchup) {
        return `${starts} (autoscaled${catchupCap !== null ? `, capped at ${catchupCap}` : ' from pace lines'}; stops 5h ${t.no_spawn_at}%, weekly ${t.stop_campaign_at}%).`;
      }
      return weeklyOnly(b, settings)
        ? `${starts}; the campaign stops at weekly ${t.stop_campaign_at}%.`
        : `${starts}; spawning stops at 5h ${t.no_spawn_at}%, the campaign at weekly ${t.stop_campaign_at}%.`;
    }
    case 'NO-SPAWN':
      return 'No new worker spawns until the 5-hour window resets; in-flight workers finish.';
    case 'STOP-WORKERS':
      return `Workers stop now; the campaign waits for the 5-hour reset at ${b.five_hour_resets_at ? when(b.five_hour_resets_at) : 'an unknown time'}.`;
    case 'NO-NEW-STARTS':
      return 'No new chain starts this week; in-flight chains finish.';
    case 'STOP-CAMPAIGN':
      return `The campaign drains and stops: weekly usage is at or past ${t.stop_campaign_at}%.`;
    case 'PACE-WAIT':
      return catchup
        ? 'Autoscaled to 0 now: waits until a worker fits both pace lines, then scales to the smaller gap.'
        : 'The campaign waits until a worker fits the pace that lands on the weekly target at the reset.';
    default:
      return `Usage could not be read: workers are sized from parallel_max (${parallelMax}).`;
  }
}

/** The weekly window and no 5-hour one: the reading's windows, or before any reading the configured `usage_budget.windows`. */
const weeklyOnly = (b: BudgetPanel, settings: UsageBudgetConfig): boolean => {
  const windows = b.probed ? b.windows : (settings.windows ?? []);
  return windows.includes('seven_day') && !windows.includes('five_hour');
};

function forecastText(b: BudgetPanel, stopAt: number): string {
  if (!b.forecast) return 'no forecast yet';
  if (b.forecast.pct_per_hour === null) return 'no weekly trend yet';
  const stop = b.forecast.reaches.find((r) => r.pct === stopAt);
  return `forecast ${pct(b.forecast.pct_per_hour)}/h, weekly stop ${stop?.at ? when(stop.at) : 'not before the reset'}`;
}

/** The Budget row, from the status page's panel plus the thresholds `config.json` sets. */
export function budgetRow(b: BudgetPanel, config: Record<string, unknown>, floorBudget?: UsageBudgetConfig, catchupCap: number | null = null, workerCap: number | null = null): LaunchRow {
  const catchup = floorBudget !== undefined;
  const { settings, invalid } = floorBudget ? { settings: floorBudget, invalid: null } : rowSettings(config);
  const { workers: parallelMax, note: capNote } = cappedParallelMax(config, workerCap);
  const weekly = weeklyOnly(b, settings);
  const sized = invalid !== null || !settings.enabled || !b.probed || b.verdict === 'unavailable' || b.workers_allowed === null;
  const failClosed = catchup && (sized || b.verdict === 'SKIP');
  const verdictWorkers = catchup ? (failClosed ? 0 : (b.workers_allowed as number)) : (sized ? parallelMax : (b.workers_allowed as number));
  const workers = capWorkersByRoute(verdictWorkers, workerCap).workers;
  const capped = workers < verdictWorkers;
  const head = invalid ? 'usage_budget invalid, unavailable' : !settings.enabled ? 'pacing off' : b.probed ? (b.verdict ?? 'unavailable') : '';
  const usage = b.probed
    ? [
        ...(weekly ? [] : [b.five_hour_pct === null ? '5h n/a' : `5h ${pct(b.five_hour_pct)}${b.five_hour_resets_at ? ` (resets ${when(b.five_hour_resets_at)})` : ''}`]),
        b.weekly_pct === null ? 'weekly n/a' : `weekly ${pct(b.weekly_pct)}${b.resets_at ? ` (resets ${when(b.resets_at)})` : ''}`,
      ]
    : [b.reason ? `not probed: ${b.reason}` : 'not probed'];
  const { no_spawn_at, stop_workers_at } = settings.five_hour;
  const { no_new_starts_at, stop_campaign_at, target_at_reset } = settings.weekly;
  // A catchup's two weekly lines are the one floor.
  const weeklyLines = catchup ? `${stop_campaign_at}%` : `${no_new_starts_at}/${stop_campaign_at}%`;
  const workerPart = catchup
    ? failClosed
      ? 'autoscaled: 0 workers (fail-closed)'
      : `autoscaled: ${plural(workers, 'worker')} now (${catchupCap !== null ? `capped at ${catchupCap} by --parallel-max` : 'smaller gap under lines; resource & gh gates cap'}${capped ? '; worktree cap' : ''})`
    : sized
      ? `${plural(workers, 'worker')} (${capNote ?? 'parallel_max'})`
      : `${plural(workers, 'worker')} allowed${capped ? ' (worktree cap)' : ''}`;
  const parts = [
    head,
    ...usage,
    workerPart,
    ...(catchup ? [] : [scalingNote(config) ?? '']),
    weekly ? `stops weekly ${weeklyLines}` : `stops 5h ${no_spawn_at}/${stop_workers_at}%, weekly ${weeklyLines}`,
    ...(target_at_reset === null ? [] : [`target ${target_at_reset}% at weekly reset`]),
    ...(b.probed ? [forecastText(b, stop_campaign_at)] : []),
  ].filter(Boolean);
  const consequence = budgetConsequence({ b, settings, invalid, workers, parallelMax, catchup, catchupCap });
  const options = noLimit(b, invalid, settings, catchup) ? { options: NO_LIMIT_OPTIONS } : {};
  return { key: 'budget', label: 'Budget', header: 'Budget', value: parts.join(' · '), consequence, adjustable: true, ...options };
}

const PACING_BASE = { key: 'pacing' as const, label: 'Pacing', header: 'Pacing', adjustable: true };

/** The Pacing row of a catchup (ADR-054 C2 and its amendment): the reading against the weekly line and, when the
 * reading has a five_hour window, the five-hour line, with the owner's reserve and this invocation's overrides. */
export function pacingRow(input: CatchupInput): LaunchRow {
  if ('invalid' in input) {
    return { ...PACING_BASE, value: `catchup config invalid: ${input.invalid}`, consequence: 'catchup config is invalid, so the catchup cannot start.' };
  }
  const { preset, floorPct } = input;
  const pacing = adjustPacing(input.pacing, floorPct);
  const tail = `5h caps ${preset.five_hour.no_spawn_at}/${preset.five_hour.stop_workers_at} · lane ${preset.lane ?? 'unset'}`;
  if (pacing.status !== 'ok' || floorPct === null || pacing.used_pct === null || pacing.shortfall_pct === null) {
    const why = pacing.status === 'unreadable' ? 'usage unreadable' : 'no weekly window';
    return {
      ...PACING_BASE,
      value: `plan ${pacing.plan} · ${why}${pacing.reason ? ` (${pacing.reason})` : ''} · ${tail}`,
      consequence: `${pacing.status === 'unreadable' ? 'Usage is unreadable' : 'The reading has no weekly window'}: the catchup skips (fail-closed).`,
    };
  }
  const shortfall = pacing.shortfall_pct;
  const weeklyTarget = input.pacing.target_pct ?? preset.weekly_target_pct;
  const lineText = floorPct === input.pacing.floor_pct ? `line ${pct(floorPct)} (${Number((input.pacing.elapsed_h ?? 0).toFixed(1))} h / ${WEEK_HOURS} h × ${pct(weeklyTarget)})` : `line ${pct(floorPct)} (adjusted)`;
  const hasFive = pacing.five_hour_pct !== null && pacing.five_hour_line_pct !== null && pacing.five_hour_gap_pct !== null;
  const fiveText = hasFive
    ? `5h ${pct(pacing.five_hour_pct as number)} · line ${pct(pacing.five_hour_line_pct as number)} (${Number((pacing.five_hour_elapsed_min ?? 0).toFixed(1))} / ${FIVE_HOUR_MINUTES} min × ${pct(pacing.five_hour_target_pct ?? preset.five_hour_target_pct)}) · gap ${Number((pacing.five_hour_gap_pct as number).toFixed(2))} pts`
    : '5h: none on this plan';
  const reserve = `reserve ${pct(100 - weeklyTarget)} weekly${hasFive ? `, ${pct(100 - (pacing.five_hour_target_pct ?? preset.five_hour_target_pct))} 5h` : ''}`;
  const value = [
    `plan ${pacing.plan}`,
    `weekly ${pct(pacing.used_pct)}${pacing.resets_at ? ` (resets ${when(new Date(pacing.resets_at * 1000).toISOString())})` : ''}`,
    lineText,
    `gap ${Number(shortfall.toFixed(2))} pts`,
    fiveText,
    reserve,
    tail,
    `override: ${input.overridden?.length ? input.overridden.join(', ') : 'none'}`,
  ].join(' · ');
  const fits = shortfall > 0 && (!hasFive || (pacing.five_hour_gap_pct as number) > 0);
  const consequence = fits
    ? `Spends up to ${Number(shortfall.toFixed(2))} weekly points on backlog work, then waits at the line; 5h spawns stop at ${preset.five_hour.no_spawn_at}%.`
    : 'Usage is at or above a line: the catchup spawns nothing now and waits for the line to rise.';
  return { ...PACING_BASE, value, consequence };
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
/** How many unreadable registry files the Peers row names before it only counts. */
const MAX_NAMED_UNREADABLE = 3;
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
  if (open.length || unreadable) {
    // Only an uncoordinated peer can be joined: a coordinated one already shares this budget, and
    // its `manager_session` may be this session's own id. A session that peers already name as
    // their manager never joins another: their slot requests would go unanswered.
    const join = detected.peers.some((p) => p.names_me) ? null : joinTarget(open);
    const list = open.map((p) => `${peerName(p)} (turn ${p.turn}, heartbeat ${p.heartbeat_age_minutes}m ago)`).join(', ');
    const names = detected.unreadable_files;
    const unread = `${unreadable} unreadable: ${names.slice(0, MAX_NAMED_UNREADABLE).join(', ')}${names.length > MAX_NAMED_UNREADABLE ? ', …' : ''}`;
    const value = !open.length ? `unknown (${unread})` : `${plural(open.length, 'live peer')} in this clone: ${list}${unreadable ? `; ${unread}` : ''}`;
    return {
      ...row,
      value,
      consequence: open.length
        ? 'Another campaign runs in this clone: stop, join it, or take over after it drains; this session never starts as solo.'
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
  const lane = (catchup && !('invalid' in catchup) ? catchup.preset.lane : null) ?? readLaneConfig(config).lane;
  return [
    scopeRow(report, config), orderRow(), roadmapRow(queue, config), mergeRow(config.merge_mode),
    catchup ? pacingRow(catchup) : runPacingRow(config, budget),
    budgetRow(budget, config, floorBudget, catchupCap, report.run?.route?.worker_cap ?? null), statusPageRow(statusPage), kaizenRow(config),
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

/** The inputs of the Adjust flow's usage questions; `stopWorkersAt` null leaves the 5-hour lines as they are. */
export type UsageCapsAnswers = { enabled: boolean; stopWorkersAt: number | null; targetAtReset?: number | null };

/** The 5-hour no-spawn line sits this far under the stop line, the gap of the shipped 85/90 defaults. */
const NO_SPAWN_GAP = 5;

/**
 * The `usage_budget` block after the owner's answers: `current` with `enabled`, the 5-hour pair
 * (`no_spawn_at = stop_workers_at - 5`) and `weekly.target_at_reset` merged in; every other key
 * (rates, coordination, windows) is kept. `targetAtReset` undefined leaves the target alone, null clears it.
 * Throws when the result fails `resolveBudgetSettings`, with the resolver's message.
 */
export function usageCapsPatch(answers: UsageCapsAnswers, current: Record<string, unknown>): Record<string, unknown> {
  const { enabled, stopWorkersAt, targetAtReset } = answers;
  const patch: Record<string, unknown> = { ...current, enabled };
  if (stopWorkersAt !== null) {
    if (!(stopWorkersAt > NO_SPAWN_GAP && stopWorkersAt <= 100)) throw new Error(`usage_budget.five_hour.stop_workers_at must be a number in (${NO_SPAWN_GAP}, 100]`);
    patch.five_hour = { ...(current.five_hour as Record<string, unknown> | undefined), no_spawn_at: stopWorkersAt - NO_SPAWN_GAP, stop_workers_at: stopWorkersAt };
  }
  if (targetAtReset !== undefined) {
    if (targetAtReset !== null && !(targetAtReset > 0 && targetAtReset <= 100)) throw new Error('usage_budget.weekly.target_at_reset must be a number in (0, 100] or null');
    patch.weekly = { ...(current.weekly as Record<string, unknown> | undefined), target_at_reset: targetAtReset };
  }
  const resolved = resolveBudgetSettings({ usage_budget: patch });
  if (resolved.invalid !== null) throw new Error(resolved.invalid);
  return patch;
}
