import { capWorkersByCi, parseCiCapacity, type CiCapacity } from './ci-capacity.ts';

// How many workers a campaign may run, decided once per wave (`schemas/scaling.json` is the contract).
// Every term limits the total, live workers included; the smallest limit wins and names the reason.
// Readings in, a decision out: no I/O and no clock.

export const SCALE_SCHEMA_VERSION = 1;
/** Workers one wave may add: a host needs a wave to show what the last increase cost. */
export const RAMP_STEP = 2;
/** Minutes after which the last decision says nothing about this host any more. */
export const RAMP_MEMORY_MINUTES = 60;
/** Memory left alone for the host itself, the line under which `resource-gate.ts` defers heavy steps. */
export const MEM_RESERVE_MB = 2500;
/** Fixed memory allowance one more worker is assumed to need, in MB (ADR-140 amendment). */
export const DEFAULT_MB_PER_WORKER = 1000;
/** Share of the last minute, in percent, that some task waited on memory: from here no worker is added. */
export const PRESSURE_HOLD_PCT = 10;

export type ScalingConfig = { floor: number; cap: number; mb_per_worker?: number };
export type HostReading = { mem_available_mb: number; load1: number; cores: number; mem_pressure_avg60?: number };
export type ScaleInput = {
  schema_version?: number;
  /** Workers running now. */
  live: number;
  /** Units that could start now if slots were no limit. */
  ready: number;
  /** The start size, and the ceiling while a reading is missing. */
  parallel_max: number;
  /** Absent: no auto-scaling, `parallel_max` is the cap and the host and ramp terms do not apply. */
  scaling?: ScalingConfig | null;
  /** A lower ceiling for this wave, with its cause (incident mode, a checkout that cannot add worktrees, `--parallel-max`). */
  ceiling?: { workers: number; reason: string } | null;
  previous?: { capacity: number; target: number; age_minutes: number } | null;
  /** Workers the token budget can keep running until each window resets; null when usage was not read. */
  tokens_fit?: number | null;
  pace?: 'ok' | 'throttle' | null;
  forge_api?: 'ok' | 'back-off' | null;
  /** Why nothing may start whatever the count: a usage or forge stop. */
  stop?: string | null;
  host?: HostReading | null;
  ci?: CiCapacity | null;
  /** Worker slots still free in the pool the sessions of one account share on this host. */
  free_slots?: number | null;
};

export const SCALE_TERMS = ['cap', 'tokens', 'pace', 'forge-api', 'shared-slots', 'memory', 'load', 'pressure', 'ci', 'ramp', 'ready', 'floor', 'stop'] as const;
export type ScaleTerm = (typeof SCALE_TERMS)[number];
export type TermLimit = { term: ScaleTerm; limit: number; reading: string };
export type ScaleDecision = {
  schema_version: number;
  /** Workers this wave aims at. */
  target: number;
  /** The target before ready work is counted: what the next wave may grow from. */
  capacity: number;
  live: number;
  /** Workers to start now. */
  slots: number;
  from: number;
  direction: 'up' | 'down' | 'hold';
  limited_by: ScaleTerm;
  /** One sentence for a person, such as `4 to 6: limited by memory (5100 MB available)`. */
  reason: string;
  terms: TermLimit[];
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The `scaling` block of a campaign config, or null without one; a retired `mb_per_worker` key is ignored for config.json (and honoured only for `scale.ts --input` via `allowMbPerWorker`), and any other unknown key or wrong value throws with its key. */
export function readScaling(
  config: { scaling?: unknown; parallel_max?: unknown },
  parallelMax: number,
  options?: { allowMbPerWorker?: boolean },
): ScalingConfig | null {
  const block = config.scaling;
  if (block === undefined || block === null) return null;
  if (!isObject(block)) throw new Error('scaling: expected an object');
  const unknown = Object.keys(block).find((k) => !['floor', 'cap', 'mb_per_worker'].includes(k));
  if (unknown) throw new Error(`scaling.${unknown}: unknown key`);
  const int = (key: string, fallback: number, min: number): number => {
    const v = block[key];
    if (v === undefined) return fallback;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new Error(`scaling.${key}: expected an integer of at least ${min}, got ${JSON.stringify(v)}`);
    return v;
  };
  const floor = int('floor', 1, 1);
  const cap = int('cap', Math.max(parallelMax, floor), 1);
  if (floor > cap) throw new Error(`scaling.floor: ${floor} is above scaling.cap ${cap}`);
  if (options?.allowMbPerWorker && block.mb_per_worker !== undefined) {
    const mb = int('mb_per_worker', DEFAULT_MB_PER_WORKER, 100);
    return { floor, cap, mb_per_worker: mb };
  }
  return { floor, cap };
}

const INPUT_FIELDS = ['schema_version', 'live', 'ready', 'parallel_max', 'scaling', 'ceiling', 'previous', 'tokens_fit', 'pace', 'forge_api', 'stop', 'host', 'ci', 'free_slots'];

/** A `ScaleInput` from outside, checked against `schemas/scaling.json`; a wrong value throws with its field. `ignored` names the fields the contract does not know. */
export function parseScaleInput(raw: unknown): { input: ScaleInput; ignored: string[] } {
  if (!isObject(raw)) throw new Error('input: expected an object');
  const refuse = (field: string, want: string, v: unknown): never => {
    throw new Error(`${field}: expected ${want}, got ${JSON.stringify(v)}`);
  };
  const number = (o: Record<string, unknown>, key: string, at: string, integer = true): number => {
    const v = o[key];
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 && (!integer || Number.isInteger(v)) ? v : refuse(`${at}${key}`, integer ? 'an integer of at least 0' : 'a number of at least 0', v);
  };
  const block = <T>(key: string, read: (o: Record<string, unknown>) => T): T | null => {
    const v = raw[key];
    return v === undefined || v === null ? null : isObject(v) ? read(v) : refuse(key, 'an object or null', v);
  };
  const oneOf = <const T extends string>(key: string, values: readonly T[]): T | null => {
    const v = raw[key];
    return v === undefined || v === null ? null : values.includes(v as T) ? (v as T) : refuse(key, values.join(' or '), v);
  };
  if (raw.schema_version !== undefined && raw.schema_version !== SCALE_SCHEMA_VERSION) refuse('schema_version', String(SCALE_SCHEMA_VERSION), raw.schema_version);
  if (raw.stop !== undefined && raw.stop !== null && (typeof raw.stop !== 'string' || !raw.stop)) refuse('stop', 'a reason or null', raw.stop);
  const parallel_max = number(raw, 'parallel_max', '');
  const optional = (key: string): number | null => (raw[key] === undefined || raw[key] === null ? null : number(raw, key, ''));
  return {
    input: {
      live: number(raw, 'live', ''),
      ready: number(raw, 'ready', ''),
      parallel_max,
      scaling: readScaling({ scaling: raw.scaling }, parallel_max, { allowMbPerWorker: true }),
      ceiling: block('ceiling', (o) => ({ workers: number(o, 'workers', 'ceiling.'), reason: typeof o.reason === 'string' ? o.reason : refuse('ceiling.reason', 'a string', o.reason) })),
      previous: block('previous', (o) => ({ capacity: number(o, 'capacity', 'previous.'), target: number(o, 'target', 'previous.'), age_minutes: number(o, 'age_minutes', 'previous.', false) })),
      tokens_fit: optional('tokens_fit'),
      pace: oneOf('pace', ['ok', 'throttle']),
      forge_api: oneOf('forge_api', ['ok', 'back-off']),
      stop: (raw.stop as string | undefined) ?? null,
      host: block('host', (o) => ({
        mem_available_mb: number(o, 'mem_available_mb', 'host.', false),
        load1: number(o, 'load1', 'host.', false),
        cores: number(o, 'cores', 'host.') || refuse('host.cores', 'an integer of at least 1', o.cores),
        ...(o.mem_pressure_avg60 === undefined ? {} : { mem_pressure_avg60: number(o, 'mem_pressure_avg60', 'host.', false) }),
      })),
      ci: block('ci', (o) => parseCiCapacity(JSON.stringify(o))),
      free_slots: optional('free_slots'),
    },
    ignored: Object.keys(raw).filter((k) => !INPUT_FIELDS.includes(k)),
  };
}

const least = (terms: TermLimit[]): TermLimit => terms.reduce((a, b) => (b.limit < a.limit ? b : a));
const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/**
 * Hard terms (cap, tokens, pace, forge, shared slots) hold whatever the floor says. The host, CI and ramp terms are
 * soft: the floor keeps that many workers through a busy hour. Down is immediate, up is `RAMP_STEP` per wave.
 */
export function decideScale(input: ScaleInput): ScaleDecision {
  const { live, ready, scaling, host } = input;
  const start = input.parallel_max;
  const hard: TermLimit[] = [{ term: 'cap', limit: scaling ? scaling.cap : start, reading: scaling ? `scaling.cap ${scaling.cap}` : `parallel_max ${start}` }];
  if (input.ceiling && input.ceiling.workers < hard[0].limit) hard[0] = { term: 'cap', limit: input.ceiling.workers, reading: input.ceiling.reason };
  const cap = hard[0].limit;
  hard.push(typeof input.tokens_fit === 'number'
    ? { term: 'tokens', limit: input.tokens_fit, reading: `usage left fits ${plural(input.tokens_fit, 'worker')}` }
    : { term: 'tokens', limit: start, reading: 'usage not read' });
  if (input.pace === 'throttle') hard.push({ term: 'pace', limit: 1, reading: 'usage is ahead of its pace' });
  if (input.forge_api === 'back-off') hard.push({ term: 'forge-api', limit: 1, reading: 'few forge API calls left' });
  if (typeof input.free_slots === 'number') hard.push({ term: 'shared-slots', limit: live + input.free_slots, reading: `${plural(input.free_slots, 'shared slot')} free` });

  const soft: TermLimit[] = [];
  if (scaling) {
    if (host) {
      const { mb_per_worker: mbPerWorker = DEFAULT_MB_PER_WORKER } = scaling;
      const spare = Math.max(0, Math.floor((host.mem_available_mb - MEM_RESERVE_MB) / mbPerWorker));
      soft.push({ term: 'memory', limit: live + spare, reading: `${host.mem_available_mb} MB available` });
      soft.push({ term: 'load', limit: live + Math.max(0, Math.floor(host.cores - host.load1)), reading: `load ${host.load1} on ${plural(host.cores, 'core')}` });
      if ((host.mem_pressure_avg60 ?? 0) >= PRESSURE_HOLD_PCT) soft.push({ term: 'pressure', limit: live, reading: `tasks waited on memory ${host.mem_pressure_avg60}% of the last minute` });
    } else soft.push({ term: 'memory', limit: start, reading: 'host not read' });
    const before = input.previous && input.previous.age_minutes <= RAMP_MEMORY_MINUTES ? input.previous.capacity : null;
    soft.push({ term: 'ramp', limit: before === null ? start : before + RAMP_STEP, reading: before === null ? `first wave starts from ${start}` : `at most ${RAMP_STEP} more per wave` });
  }
  if (input.ci) {
    const base = Math.min(...hard.map((t) => t.limit));
    const r = capWorkersByCi(base, input.ci);
    if (r.applied) soft.push({ term: 'ci', limit: r.workers, reading: `${plural(input.ci.queued_jobs, 'queued CI job')}, ${plural(input.ci.idle_runners, 'idle runner')}` });
  }

  const hardest = least(hard);
  const softest = soft.length ? least(soft) : null;
  const floor = Math.min(scaling?.floor ?? 0, cap);
  let bound = hardest;
  if (softest && softest.limit < hardest.limit) bound = softest.limit < floor ? least([hardest, { term: 'floor', limit: floor, reading: `scaling.floor ${floor}, else ${softest.limit} by ${softest.term} (${softest.reading})` }]) : softest;
  const capacity = Math.max(0, bound.limit);

  const terms = [...hard, ...soft, { term: 'ready' as const, limit: live + ready, reading: `${plural(ready, 'unit')} can start` }];
  if (live + ready < capacity) bound = terms[terms.length - 1];
  let target = Math.min(capacity, live + ready);
  if (input.stop) {
    bound = { term: 'stop', limit: live, reading: input.stop };
    terms.push(bound);
    target = Math.min(target, live);
  }
  const from = input.previous?.target ?? start;
  const direction = target > from ? 'up' : target < from ? 'down' : 'hold';
  return {
    schema_version: SCALE_SCHEMA_VERSION,
    target,
    capacity,
    live,
    slots: Math.max(0, target - live),
    from,
    direction,
    limited_by: bound.term,
    reason: `${direction === 'hold' ? `stays at ${target}` : `${from} to ${target}`}: limited by ${bound.term} (${bound.reading})`,
    terms,
  };
}
