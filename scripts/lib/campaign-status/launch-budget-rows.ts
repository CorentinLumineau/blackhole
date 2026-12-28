import { adjustPacing, MIN_FIT_GAP_PCT, type CatchupConfig, type Pacing } from '../catchup.ts';
import { FIVE_HOUR_MINUTES, WEEK_HOURS } from '../pace-floor.ts';
import { capWorkersByRoute } from '../run-context.ts';
import { DEFAULT_USAGE_BUDGET, type UsageBudgetConfig } from '../usage-budget.ts';
import { cappedParallelMax, resolveBudgetSettings, scalingNote, when } from './budget.ts';
import { plural } from './launch-config-rows.ts';
import type { BudgetPanel, GateOption, LaunchRow } from './types.ts';

// The launch summary's Budget row and a catchup's Pacing row. Pure: every reading is already taken.

/** The catchup launch inputs (ADR-054 C2): the effective preset after the invocation's overrides, the
 * effective floor (null when usage is unreadable), the pace reading and the floor budget the Budget
 * row judges by; or the invalid-block message, shown on the Pacing row instead of a throw. `pinned` marks
 * a floor the owner set, as for `workersAtFloor`. */
export type CatchupInput =
  | { invalid: string }
  | { preset: CatchupConfig; floorPct: number | null; pacing: Pacing; budget: UsageBudgetConfig; overridden?: string[]; parallelMax?: number | null; pinned?: boolean };

const pct = (x: number): string => `${Number(x.toFixed(2))}%`;
/** The `usage_budget` the rows show: the resolved one, or the defaults when it is invalid (then `invalid` says why). */
export function rowSettings(config: Record<string, unknown>): { settings: UsageBudgetConfig; invalid: string | null } {
  const r = resolveBudgetSettings(config);
  return r.invalid === null ? { settings: r.budget, invalid: null } : { settings: DEFAULT_USAGE_BUDGET, invalid: r.invalid };
}

const NO_LIMIT = 'No usage limit:';

/** The row enforces no usage cap on the run: invalid block, pacing off, no reading, or a reading with no current window. A catchup fails closed instead, so it is never unlimited. */
const noLimit = (b: BudgetPanel, invalid: string | null, settings: UsageBudgetConfig, catchup: boolean): boolean => !catchup && (invalid !== null || !settings.enabled || !b.probed || b.verdict === 'unavailable');

const NO_LIMIT_OPTIONS: GateOption[] = [
  { label: 'Set usage caps', description: 'Open step 4: parallel_max, then enabled, the 5-hour stop line and the weekly target.' },
  { label: 'Run with no limit', description: 'Leave usage_budget as it is: workers run up to parallel_max whatever the usage; recorded as your decision.' },
];

type BudgetState = { b: BudgetPanel; settings: UsageBudgetConfig; invalid: string | null; workers: number; parallelMax: number; catchup: boolean; catchupCap: number | null; pinned: boolean };

function budgetConsequence({ b, settings, invalid, workers, parallelMax, catchup, catchupCap, pinned }: BudgetState): string {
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
      return b.weekly_pct !== null && b.weekly_pct < t.stop_campaign_at
        ? `The campaign drains and stops: weekly usage is ${pct(b.weekly_pct)} and no worker fits under the ${pinned ? 'pinned ' : ''}${pct(t.stop_campaign_at)} line.`
        : `The campaign drains and stops: weekly usage is at or past ${t.stop_campaign_at}%.`;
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
export function budgetRow(b: BudgetPanel, config: Record<string, unknown>, floorBudget?: UsageBudgetConfig, catchupCap: number | null = null, workerCap: number | null = null, pinned = false): LaunchRow {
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
  const consequence = budgetConsequence({ b, settings, invalid, workers, parallelMax, catchup, catchupCap, pinned });
  const options = noLimit(b, invalid, settings, catchup) ? { options: NO_LIMIT_OPTIONS } : {};
  return { key: 'budget', label: 'Budget', header: 'Budget', value: parts.join(' · '), consequence, adjustable: true, ...options };
}

/** What a catchup does under a pinned weekly line, by the room `workersAtFloor` asks for. The line never rises, so only the five-hour one is worth a wait.
 * The gaps are the plain differences that gate compares: the rounded ones of `Pacing` can show a full point where it sees less. */
function pinnedConsequence(line: string, weekGap: number, fiveGap: number | null, noSpawnAt: number): string {
  if (weekGap < MIN_FIT_GAP_PCT) return `The catchup stops at the pinned ${line} line: no worker fits under it, and it never rises.`;
  if (fiveGap !== null && fiveGap < MIN_FIT_GAP_PCT) return `Usage leaves no room under the five-hour line: the catchup waits for that one, then stops at the pinned ${line} line.`;
  return `Spends up to ${Number(weekGap.toFixed(2))} weekly points on backlog work, then stops at the pinned ${line} line; 5h spawns stop at ${noSpawnAt}%.`;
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
  const consequence = input.pinned
    ? pinnedConsequence(pct(floorPct), floorPct - pacing.used_pct, hasFive ? (pacing.five_hour_line_pct as number) - (pacing.five_hour_pct as number) : null, preset.five_hour.no_spawn_at)
    : fits
      ? `Spends up to ${Number(shortfall.toFixed(2))} weekly points on backlog work, then waits at the line; 5h spawns stop at ${preset.five_hour.no_spawn_at}%.`
      : 'Usage is at or above a line: the catchup spawns nothing now and waits for the line to rise.';
  return { ...PACING_BASE, value, consequence };
}
