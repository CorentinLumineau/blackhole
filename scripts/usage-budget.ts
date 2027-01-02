import * as fs from 'fs';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { PUBLIC_SCHEMA_VERSIONS, UNSUPPORTED_HOST_EXIT } from './lib/public-commands.ts';
import * as path from 'path';
import type { RateLimits, RateWindow } from './lib/rate-limit-cache.ts';
import { HOST_CHOICES_LIST, HOST_CHOICES_PIPE, capWorkersByRoute, isConfiguredHost, readRecordedWorkerCap, type Host } from './lib/run-context.ts';
import { applyOverrides, resolveCatchup, workersAtFloor, type CatchupConfig } from './lib/catchup.ts';
import { parallelMaxOf } from './lib/campaign-status/budget.ts';
import { capWorkersByCi, resolveCiCapacityInput } from './lib/ci-capacity.ts';
import { readScaling, type ScalingConfig } from './lib/scale.ts';
import { resolveUsageBudget, workersAllowed, type UsageVerdict } from './lib/usage-budget.ts';
import { UsageFileError } from './lib/usage-normalize.ts';
import { resolveHost, restrictWindows, usageSourceFor, type UsageSource } from './lib/usage-source.ts';
import { usageHistoryPathFor } from './lib/usage-history.ts';
import { capWorkersBySlots, readSlotPressure } from './lib/worker-slots.ts';

// Usage: bun run scripts/usage-budget.ts [--parallel-max <n>] [--usage '<json>' | --cache <path>]
//        [--host claude|cursor|antigravity|grokbot|unharnessed|pi|generic] [--group <name>] [--config <path>] [--now <epoch s>]
// `--usage` is the normalized RateLimits JSON the agent builds from its harness usage call:
//   {"five_hour":{"used_percentage":0-100,"resets_at":<epoch s>},"seven_day":{...}}  (either window optional)
// Without it the host's usage source is read (usage-source.ts): the rate-limit cache on Claude,
// `agy -p /usage` on Antigravity, and explicit unavailable on Cursor, Grok Bot, generic, and unknown. The host is --host, else the one
// run-context.json beside the config records, else the environment's. Prints the verdict
// JSON on stdout (with `weekly_fit` when `usage_budget.weekly.target_at_reset` is set, and
// `five_hour_pct`/`weekly_pct`, the usage judged or null when none was read, so the line passes
// unchanged to `pace-log.ts --usage`; the weekly fit and any PACE-WAIT wake time also go to
// stderr); exit 0 on any verdict, 2 on bad usage, a malformed
// `--usage` (enabled or not) or an invalid config, UNSUPPORTED_HOST_EXIT on an unknown `--host`.
// `--floor <pct>` is the catchup gate (ADR-054 C3), for this invocation only: it replaces both
// weekly lines, takes the 5h caps from the `catchup` block, forces the gate on, never writes the
// config, and fails closed: unreadable usage, no weekly window or no plan limits is verdict `SKIP`.
// The weekly floor is the weekly line now (`pace-floor.ts`); the five-hour line is derived from the reading's
// own window and only when it has one. A run at a line is `PACE-WAIT` with `wake_at`, not a stop.
// `--weekly-target` / `--five-hour-target` / `--no-spawn-at` / `--stop-workers-at` set the lines and 5h caps for this call only.
// `--pinned-floor` marks a `--floor` the owner set: it never rises, so reaching it is `STOP-CAMPAIGN`; without it
// the floor is the rising line and reaching it is `PACE-WAIT`. It needs `--floor`.
// The output line then carries `floor_pct`. A 0 floor (nothing owed yet this week) is a valid
// floor, judged like any other. `--usage-file <path>` hands the gate a reading saved from a host's
// usage tool, read first in the usage-source chain; under `--floor` an unreadable file is `SKIP`.
// `--ci-capacity '{"idle_runners":n,"queued_jobs":n[,"busy_runners":n][,"queue_allowance":n]}'` (or
// `--ci-capacity-file`) is an optional reading of the consumer's CI runners: it lowers `workers` by the
// queue backlog beyond idle runners and the allowance (default 1), and with every runner busy caps them at
// idle runners plus the allowance, never below one, never above the verdict's own count. It fails open:
// no flag, a flag without a value, both flags, an unreadable file or a malformed reading warns and changes nothing.
// A `route.worker_cap` that run-context.json beside the config records (git worktree add blocked) caps `workers` on every verdict;
// a run-context.json that cannot be read exits 2, since the cap is then unknown.
// When a `scaling` block, a CI reading or a slot cap applies, the line also carries what `workers` was lowered from:
// `fit` (workers the tokens keep running, up to `scaling.cap`), `ci` (the reading) and `free_slots`; `wave-plan.ts` sizes the wave from them.
// `--slot-cap <n>` [`--slots-dir <path>`] is the cross-session worker-slot pool (worker-slots.ts): it lowers `workers` to the slots
// still free under the cap across every session on this account and host, to zero when all are held; it fails open like `--ci-capacity`.
const USAGE =
  `usage: usage-budget.ts [--parallel-max <n>] [--usage '<json>' | --usage-file <path> | --cache <path>] [--host ${HOST_CHOICES_PIPE}] [--group <name>] [--config <path>] [--now <epoch s>] [--floor <pct> [--pinned-floor]] [--weekly-target <pct>] [--five-hour-target <pct>] [--no-spawn-at <pct>] [--stop-workers-at <pct>] [--ci-capacity '<json>' | --ci-capacity-file <path>] [--slot-cap <n>] [--slots-dir <path>]`;
const fail = (message: string, code = 2): never => {
  console.error(`usage-budget: ${message}\n${USAGE}`);
  process.exit(code);
};

const isWindow = (v: unknown): v is RateWindow =>
  typeof v === 'object' &&
  v !== null &&
  Number.isFinite((v as RateWindow).used_percentage) &&
  (v as RateWindow).used_percentage >= 0 &&
  (v as RateWindow).used_percentage <= 100 &&
  Number.isFinite((v as RateWindow).resets_at) &&
  (v as RateWindow).resets_at > 0;

export const parseUsage = (raw: string): RateLimits => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('--usage is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('--usage must be a JSON object');
  const out: RateLimits = {};
  for (const name of ['five_hour', 'seven_day'] as const) {
    const w = (parsed as Record<string, unknown>)[name];
    if (w === undefined) continue;
    if (!isWindow(w)) throw new Error(`--usage ${name} must be {used_percentage 0-100, resets_at epoch seconds > 0}`);
    out[name] = w;
  }
  if (!out.five_hour && !out.seven_day) throw new Error('--usage carries no five_hour or seven_day window');
  return out;
};

const main = (): void => {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['parallel-max', 'usage', 'usage-file', 'cache', 'host', 'group', 'config', 'now', 'floor', 'pinned-floor', 'weekly-target', 'five-hour-target', 'no-spawn-at', 'stop-workers-at', 'ci-capacity', 'ci-capacity-file', 'slot-cap', 'slots-dir']);
  if (unknown.length) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const intFlag = (name: string): number | null => {
    const value = Number(flags[name]);
    return typeof flags[name] === 'string' && Number.isInteger(value) && value >= 0 ? value : null;
  };
  let floor: number | null = null;
  if (flags.floor !== undefined) {
    const value = Number(flags.floor);
    if (typeof flags.floor !== 'string' || !Number.isFinite(value) || value < 0 || value > 100) fail('--floor must be a number in [0, 100]');
    floor = value;
  }
  const parallelMax = flags['parallel-max'] === undefined ? null : intFlag('parallel-max');
  const now = flags.now === undefined ? Math.floor(Date.now() / 1000) : intFlag('now');
  if (now === null) fail('--parallel-max and --now must be non-negative integers');
  if (flags['parallel-max'] !== undefined && parallelMax === null) fail('--parallel-max and --now must be non-negative integers');
  if (floor === null && parallelMax === null) fail('--parallel-max and --now must be non-negative integers');

  if (floor === null && flags['pinned-floor'] !== undefined) fail('--pinned-floor needs --floor');
  if (floor === null && (flags['weekly-target'] !== undefined || flags['five-hour-target'] !== undefined || flags['no-spawn-at'] !== undefined || flags['stop-workers-at'] !== undefined)) fail('--weekly-target, --five-hour-target, --no-spawn-at and --stop-workers-at need --floor');
  const optionalNumberFlag = (name: string): number | undefined => {
    const raw = flags[name];
    if (raw === undefined) return undefined;
    if (typeof raw !== 'string' || raw.trim() === '') return Number.NaN;
    return Number(raw);
  };
  if (flags['usage-file'] !== undefined && typeof flags['usage-file'] !== 'string') fail('--usage-file needs a path');
  if (flags['usage-file'] !== undefined && flags.usage !== undefined) fail('--usage and --usage-file are exclusive');
  if (flags.group !== undefined && (typeof flags.group !== 'string' || !flags.group.trim())) fail('--group needs a value');
  const usageFile = flags['usage-file'] as string | undefined;

  const configPath = typeof flags.config === 'string' ? flags.config : '.blackhole/config.json';
  if (flags.host !== undefined && !isConfiguredHost(flags.host)) fail(`--host must be ${HOST_CHOICES_LIST}`, UNSUPPORTED_HOST_EXIT);
  const host: Host = (flags.host as Host | undefined) ?? resolveHost(path.dirname(configPath), process.env);
  const ciInput = resolveCiCapacityInput(flags['ci-capacity'], flags['ci-capacity-file'], (file) => fs.readFileSync(file, 'utf-8'));
  if (ciInput.warning) console.error(`usage-budget: ${ciInput.warning}`);
  const ciCapacity = ciInput.capacity;
  let budget;
  let preset: CatchupConfig | null = null;
  let source: UsageSource;
  let workerCap: number | null;
  let scaling: ScalingConfig | null;
  try {
    workerCap = readRecordedWorkerCap(path.dirname(configPath));
    const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {};
    budget = resolveUsageBudget(config);
    scaling = readScaling(config, parallelMaxOf(config));
    if (floor !== null) {
      preset = applyOverrides(resolveCatchup(config), {
        weekly_target_pct: optionalNumberFlag('weekly-target'),
        five_hour_target_pct: optionalNumberFlag('five-hour-target'),
        no_spawn_at: optionalNumberFlag('no-spawn-at'),
        stop_workers_at: optionalNumberFlag('stop-workers-at'),
      });
    }
    source = usageSourceFor(host, config, {
      cachePath: typeof flags.cache === 'string' ? flags.cache : undefined,
      usageFile,
      agyGroup: typeof flags.group === 'string' ? flags.group : undefined,
      historyPath: usageHistoryPathFor(configPath),
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }

  // A malformed --usage is a usage error whether or not the budget is enabled.
  let given: RateLimits | null = null;
  if (typeof flags.usage === 'string') {
    try {
      given = parseUsage(flags.usage);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  }

  let verdict: UsageVerdict;
  let fit: number | null = null;
  let judged: RateLimits | null = null;
  if (floor !== null && preset !== null) {
    // The mode is itself the gate: it runs whatever usage_budget.enabled says.
    let limits: RateLimits | null = given ? restrictWindows(given, budget.windows).limits : null;
    let reason: string | null = given && !limits ? 'usage_budget.windows leaves none of the --usage windows' : null;
    if (!given) {
      try {
        ({ limits, reason } = source.read(now as number));
      } catch (error) {
        // Fail closed: a broken hand-off is a SKIP for the floor gate, never a GO.
        if (!(error instanceof UsageFileError)) throw error;
        limits = null;
        reason = error.message;
      }
    }
    judged = limits;
    verdict = workersAtFloor(limits, now as number, budget, parallelMax, floor, preset, {}, reason, flags['pinned-floor'] === true);
    if (verdict.verdict === 'SKIP') console.error(`usage-budget: SKIP: ${verdict.reasons[0]}`);
  } else {
    // Stop lines are always on even when usage_budget.enabled is false; sizing stays opt-in (ADR-148 §§ 1-3).
    // A --usage reading honours usage_budget.windows the same way the source does.
    let limits: RateLimits | null = given ? restrictWindows(given, budget.windows).limits : null;
    let reason: string | null = given && !limits ? 'usage_budget.windows leaves none of the --usage windows' : null;
    let staleCache = false;
    if (!given) {
      try {
        const reading = source.read(now as number);
        limits = reading.limits;
        reason = reading.reason;
        staleCache = limits === null && typeof reason === 'string' && reason.includes('rate-limit cache stale');
      } catch (error) {
        if (error instanceof UsageFileError) return fail(error.message);
        throw error;
      }
    }
    judged = limits;
    if (staleCache) {
      const staleWorkers = Math.min(1, parallelMax as number);
      verdict = {
        verdict: 'unavailable',
        workers: staleWorkers,
        reasons: [reason as string],
        wake_at: null,
        hours_to_reset: null,
        weekly_fit: null,
      };
      fit = staleWorkers;
    } else {
      verdict = workersAllowed(limits, now as number, budget, parallelMax as number);
      // Only opt-in sizing may report a fit up to scaling.cap; GO without sizing and unavailable keep parallel_max (ADR-148).
      if (scaling && budget.enabled && limits !== null) {
        fit = workersAllowed(limits, now as number, budget, Math.max(scaling.cap, parallelMax as number)).workers;
      }
      if (reason) verdict.reasons.unshift(reason);
    }
  }
  fit ??= verdict.workers;
  const route = capWorkersByRoute(verdict.workers, workerCap);
  if (route.reason) {
    verdict.workers = route.workers;
    verdict.reasons.push(route.reason);
  }
  const ci = capWorkersByCi(verdict.workers, ciCapacity);
  if (ci.applied && ci.reason) {
    verdict.workers = ci.workers;
    verdict.reasons.push(ci.reason);
    console.error(`usage-budget: ${ci.reason}`);
  }
  const pressure = readSlotPressure(flags['slot-cap'], flags['slots-dir'], now as number * 1000);
  if (pressure.warning) console.error(`usage-budget: ${pressure.warning}`);
  const slots = capWorkersBySlots(verdict.workers, pressure.cap, pressure.live);
  if (slots.applied && slots.reason) {
    verdict.workers = slots.workers;
    verdict.reasons.push(slots.reason);
    console.error(`usage-budget: ${slots.reason}`);
  }
  if (verdict.verdict === 'unavailable') console.error(`usage-budget: ${verdict.reasons[0]}`);
  if (verdict.weekly_fit !== null) {
    console.error(`usage-budget: weekly fit ${verdict.weekly_fit} worker(s) toward ${budget.weekly.target_at_reset}% at reset`);
  }
  if (verdict.verdict === 'PACE-WAIT') console.error(`usage-budget: PACE-WAIT until ${verdict.wake_at}: ${verdict.reasons[0]}`);
  console.log(JSON.stringify({ schema_version: PUBLIC_SCHEMA_VERSIONS['usage-budget'], ...verdict, five_hour_pct: judged?.five_hour?.used_percentage ?? null, weekly_pct: judged?.seven_day?.used_percentage ?? null, ...(floor === null ? {} : { floor_pct: floor }), ...(scaling || ciCapacity || pressure.cap !== null ? { fit, ci: ciCapacity, free_slots: pressure.cap === null ? null : Math.max(0, pressure.cap - pressure.live) } : {}) }));
};

if (import.meta.main) main();
