import { describe, expect, test } from 'bun:test';
import { decideScale, DEFAULT_MB_PER_WORKER, parseScaleInput, readScaling, type HostReading, type ScaleInput } from './scale.ts';

const HOST: HostReading = { mem_available_mb: 30000, load1: 1, cores: 16, mem_pressure_avg60: 0 };
const auto = (over: Partial<ScaleInput> = {}): ScaleInput => ({
  live: 4,
  ready: 40,
  parallel_max: 4,
  scaling: { floor: 1, cap: 12 },
  previous: { capacity: 4, target: 4, age_minutes: 5 },
  tokens_fit: 12,
  host: HOST,
  ...over,
});

describe('decideScale with scaling on', () => {
  test('with slack everywhere it grows by two a wave until the cap', () => {
    const seen: number[] = [];
    let previous: ScaleInput['previous'] = null;
    for (let wave = 0; wave < 7; wave++) {
      const d = decideScale(auto({ live: seen.at(-1) ?? 0, previous }));
      seen.push(d.target);
      previous = { capacity: d.capacity, target: d.target, age_minutes: 5 };
    }
    expect(seen).toEqual([4, 6, 8, 10, 12, 12, 12]);
  });

  test.each([
    ['tokens', { tokens_fit: 3 }, 3],
    ['pace', { pace: 'throttle' }, 1],
    ['forge-api', { forge_api: 'back-off' }, 1],
    ['shared-slots', { free_slots: 1 }, 5],
    ['memory', { host: { ...HOST, mem_available_mb: 3600 } }, 5],
    ['load', { host: { ...HOST, load1: 15 } }, 5],
    ['pressure', { host: { ...HOST, mem_pressure_avg60: 10 } }, 4],
    ['ci', { ci: { idle_runners: 0, busy_runners: 3, queued_jobs: 9 } }, 1],
    ['ready', { ready: 1 }, 5],
    ['ramp', {}, 6],
    ['cap', { ceiling: { workers: 2, reason: 'incident mode' } }, 2],
  ] as const)('%s alone sets the target and is named', (term, over, target) => {
    const d = decideScale(auto(over as Partial<ScaleInput>));
    expect({ limited_by: d.limited_by, target: d.target }).toEqual({ limited_by: term, target });
    expect(d.slots).toBe(Math.max(0, target - 4));
  });

  test('the reason is one sentence with the reading', () => {
    expect(decideScale(auto({ host: { ...HOST, mem_available_mb: 3600 } })).reason).toBe('4 to 5: limited by memory (3600 MB available)');
    expect(decideScale(auto({ host: { ...HOST, load1: 16 } })).reason).toBe('stays at 4: limited by load (load 16 on 16 cores)');
  });

  test('it goes down at once, and never stops a running worker', () => {
    const d = decideScale(auto({ live: 10, previous: { capacity: 10, target: 10, age_minutes: 5 }, tokens_fit: 2 }));
    expect(d).toMatchObject({ target: 2, direction: 'down', slots: 0, live: 10 });
  });

  test('the floor holds against a busy host, not against tokens or a stop', () => {
    const busy = { ...HOST, mem_available_mb: 1000 };
    const scaling = { floor: 2, cap: 12 };
    expect(decideScale(auto({ live: 0, scaling, host: busy }))).toMatchObject({ target: 2, limited_by: 'floor' });
    expect(decideScale(auto({ live: 0, scaling, host: busy, tokens_fit: 1 }))).toMatchObject({ target: 1, limited_by: 'tokens' });
    expect(decideScale(auto({ live: 0, scaling, stop: 'weekly usage at its line' }))).toMatchObject({ target: 0, slots: 0, limited_by: 'stop' });
  });

  test('a reading that is missing never lets the count pass parallel_max', () => {
    const previous = { capacity: 10, target: 10, age_minutes: 5 };
    expect(decideScale(auto({ live: 0, previous, tokens_fit: null }))).toMatchObject({ target: 4, limited_by: 'tokens' });
    expect(decideScale(auto({ live: 0, previous, host: null }))).toMatchObject({ target: 4, limited_by: 'memory' });
  });

  test('a decision older than an hour is no base to grow from', () => {
    expect(decideScale(auto({ live: 0, previous: { capacity: 10, target: 10, age_minutes: 61 } }))).toMatchObject({ target: 4, limited_by: 'ramp' });
  });

  test('few ready units do not slow the next growth down', () => {
    const quiet = decideScale(auto({ live: 0, ready: 1, previous: { capacity: 8, target: 8, age_minutes: 5 } }));
    expect(quiet).toMatchObject({ target: 1, capacity: 10 });
  });

  test('pressure never raises the target, and slack never raises it by more than two', () => {
    for (const live of [0, 3, 7, 12]) {
      for (const capacity of [1, 4, 9, 12]) {
        const previous = { capacity, target: capacity, age_minutes: 1 };
        const calm = decideScale(auto({ live, previous }));
        expect(calm.capacity).toBeLessThanOrEqual(capacity + 2);
        for (const host of [{ ...HOST, mem_available_mb: 4000 }, { ...HOST, load1: 14 }, { ...HOST, mem_pressure_avg60: 30 }]) {
          expect(decideScale(auto({ live, previous, host })).capacity).toBeLessThanOrEqual(calm.capacity);
        }
      }
    }
  });
});

describe('decideScale without a scaling block', () => {
  const fixed = (over: Partial<ScaleInput> = {}): ScaleInput => auto({ scaling: null, previous: null, live: 0, ...over });

  test('parallel_max is the cap whatever the slack', () => {
    expect(decideScale(fixed({ tokens_fit: 12 }))).toMatchObject({ target: 4, limited_by: 'cap' });
    expect(decideScale(fixed({ tokens_fit: null }))).toMatchObject({ target: 4, limited_by: 'cap' });
  });

  test('host readings change nothing, the gates still lower', () => {
    expect(decideScale(fixed({ host: { ...HOST, mem_available_mb: 100 } })).target).toBe(4);
    expect(decideScale(fixed({ pace: 'throttle' })).target).toBe(1);
    expect(decideScale(fixed({ tokens_fit: 3, live: 2 }))).toMatchObject({ target: 3, slots: 1 });
  });
});

describe('readScaling', () => {
  test('no block is no auto-scaling; an empty one keeps parallel_max as the cap, and retired mb_per_worker is ignored', () => {
    expect(DEFAULT_MB_PER_WORKER).toBe(1000);
    expect(readScaling({}, 4)).toBeNull();
    expect(readScaling({ scaling: {} }, 4)).toEqual({ floor: 1, cap: 4 });
    expect(readScaling({ scaling: { floor: 2, cap: 12 } }, 4)).toEqual({ floor: 2, cap: 12 });
    expect(readScaling({ scaling: { floor: 2, cap: 12, mb_per_worker: 1500 } }, 4)).toEqual({ floor: 2, cap: 12 });
    expect(readScaling({ scaling: { floor: 2, cap: 12, mb_per_worker: 'legacy' } }, 4)).toEqual({ floor: 2, cap: 12 });
  });

  test.each([
    [{ scaling: 12 }, 'scaling: expected an object'],
    [{ scaling: { cap: 0 } }, 'scaling.cap: expected an integer of at least 1'],
    [{ scaling: { floor: 5, cap: 3 } }, 'scaling.floor: 5 is above scaling.cap 3'],
    [{ scaling: { ceiling: 3 } }, 'scaling.ceiling: unknown key'],
  ])('%j is refused with its key', (config, message) => {
    expect(() => readScaling(config, 4)).toThrow(message);
  });
});

describe('parseScaleInput', () => {
  test('the smallest input decides, and an unknown field is named, not refused', () => {
    const { input, ignored } = parseScaleInput({ live: 1, ready: 9, parallel_max: 3, tokens: 5 });
    expect(ignored).toEqual(['tokens']);
    expect(decideScale(input)).toMatchObject({ target: 3, slots: 2, limited_by: 'cap' });
  });

  test('scaling.mb_per_worker in external --input is honoured for schema v1 compatibility', () => {
    const { input, ignored } = parseScaleInput({
      live: 1,
      ready: 20,
      parallel_max: 4,
      scaling: { floor: 1, cap: 12, mb_per_worker: 4000 },
      previous: { capacity: 4, target: 4, age_minutes: 5 },
      tokens_fit: 20,
      host: { ...HOST, mem_available_mb: 8000 },
    });
    expect(ignored).toEqual([]);
    expect(input.scaling).toEqual({ floor: 1, cap: 12, mb_per_worker: 4000 });
    expect(decideScale(input)).toMatchObject({ target: 2, limited_by: 'memory' });
  });

  test.each([
    [{ ready: 1, parallel_max: 1 }, 'live: expected an integer of at least 0'],
    [{ live: 0, ready: 1, parallel_max: 1, schema_version: 2 }, 'schema_version: expected 1, got 2'],
    [{ live: 0, ready: 1, parallel_max: 1, host: { mem_available_mb: 1, load1: 0, cores: 0 } }, 'host.cores'],
    [{ live: 0, ready: 1, parallel_max: 1, pace: 'slow' }, 'pace: expected ok or throttle'],
    [{ live: 0, ready: 1, parallel_max: 1, previous: { capacity: 1 } }, 'previous.target'],
    [{ live: 0, ready: 1, parallel_max: 1, scaling: { cap: 'x' } }, 'scaling.cap'],
    [{ live: 0, ready: 1, parallel_max: 1, scaling: { mb_per_worker: 50 } }, 'scaling.mb_per_worker: expected an integer of at least 100'],
  ])('%j is refused with its field', (raw, message) => {
    expect(() => parseScaleInput(raw)).toThrow(message);
  });
});
