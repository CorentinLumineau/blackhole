import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { appendPaceLog, buildPaceRecord, formatPaceLine, isGhBudgetVerdict, isUsageRecordVerdict, readLastServed, readLatestPaceRecord, readLatestScale, readPreviousScale } from './pace-log.ts';
import { makeTempDir } from './fs.ts';
import { decideScale } from './scale.ts';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const logPath = () => {
  const dir = makeTempDir('pace-log-');
  tempDirs.push(dir);
  return path.join(dir, 'pace-log.jsonl');
};
const NOW = 1_800_000_000;
const pace = { verdict: 'THROTTLE' as const, reasons: ['five_hour 85% >= 80%'], wake_at: null };
const wave = (...ids: string[]) => ({ receipt_id: ids.join(), units: ids.map((id) => ({ id })), held: [], slots: { light_only: false } });
const resource = { verdict: 'degrade' as const, batch_size: 1, reasons: ['load high'] };

describe('buildPaceRecord', () => {
  test('effective is the accepted wave, not a count a gate derived from the workers already running (#2960)', () => {
    const r = buildPaceRecord(NOW, 2, { verdict: 'ok', reasons: [], wake_at: null }, { ...resource, batch_size: 0, verdict: 'defer' }, null, wave('r#1', 'r#2'));
    expect(r).toMatchObject({ planned: 2, effective: 2 });
    expect(r.at).toBe(new Date(NOW * 1000).toISOString());
  });

  test('a stopped round logs effective 0, though the receipt file still holds the previous wave', () => {
    const ok = { verdict: 'ok' as const, reasons: [], wake_at: null };
    const usage = { verdict: 'NO-SPAWN' as const, workers: 0, reasons: [], wake_at: null } as Parameters<typeof buildPaceRecord>[4];
    const stops = [
      buildPaceRecord(NOW, 2, { ...ok, verdict: 'STOP-NEW' }, null, null, wave('r#1', 'r#2')),
      buildPaceRecord(NOW, 2, ok, null, usage, wave('r#1', 'r#2')),
      buildPaceRecord(NOW, 2, ok, null, null, wave('r#1', 'r#2'), { verdict: 'stop', reset: null, reason: null } as Parameters<typeof buildPaceRecord>[6]),
    ];
    expect(stops.map((r) => [r.effective, r.rate_limit_stop])).toEqual([[0, true], [0, true], [0, true]]);
  });

  test('without a receipt effective is the scale decision, and 0 without either: no wave was accepted', () => {
    const scale = decideScale({ live: 0, ready: 9, parallel_max: 4 });
    expect(buildPaceRecord(NOW, 4, pace, null, null, null, null, scale).effective).toBe(4);
    expect(buildPaceRecord(NOW, 4, pace, null).effective).toBe(0);
  });

  test('reasons merge both gates in order', () => {
    expect(buildPaceRecord(NOW, 3, pace, resource).reasons).toEqual(['five_hour 85% >= 80%', 'load high']);
  });

  test('STOP-NEW is flagged as a rate-limit stop', () => {
    expect(buildPaceRecord(NOW, 3, { verdict: 'STOP-NEW', reasons: ['seven_day 96% >= 95%'], wake_at: NOW }, resource).rate_limit_stop).toBe(true);
    expect(buildPaceRecord(NOW, 3, pace, resource).rate_limit_stop).toBe(false);
  });
});

const usage = (verdict: string, workers: number, wake_at: number | null = null) => ({
  verdict,
  workers,
  reasons: [`usage ${verdict}`],
  wake_at,
  hours_to_reset: 2,
  weekly_fit: null,
  five_hour_pct: 42,
  weekly_pct: 61,
});

describe('buildPaceRecord with a usage-budget verdict', () => {
  test('persists the verdict, 5-hour %, weekly %, workers and wake time', () => {
    const r = buildPaceRecord(NOW, 3, ok, null, usage('PACE-WAIT', 0, NOW + 900) as never);
    expect(r.usage).toEqual({ verdict: 'PACE-WAIT', workers: 0, five_hour_pct: 42, weekly_pct: 61, wake_at: NOW + 900 });
    expect(r.reasons).toContain('usage PACE-WAIT');
  });

  for (const verdict of ['NO-SPAWN', 'STOP-WORKERS', 'PACE-WAIT', 'STOP-CAMPAIGN']) {
    test(`${verdict} is a rate-limit stop, never a failure`, () => {
      const r = buildPaceRecord(NOW, 3, ok, null, usage(verdict, 0) as never);
      expect(r.rate_limit_stop).toBe(true);
    });
  }

  test('SKIP (catchup fail-closed) is accepted and is a rate-limit stop', () => {
    expect(buildPaceRecord(NOW, 3, ok, null, usage('SKIP', 0) as never).rate_limit_stop).toBe(true);
    expect(isUsageRecordVerdict(usage('SKIP', 0))).toBe(true);
  });

  test('unavailable and NO-NEW-STARTS are not stops', () => {
    for (const verdict of ['unavailable', 'NO-NEW-STARTS']) {
      expect(buildPaceRecord(NOW, 3, ok, null, usage(verdict, verdict === 'unavailable' ? 3 : 0) as never).rate_limit_stop).toBe(false);
    }
  });

  test('without a usage verdict the record carries usage: null', () => {
    expect(buildPaceRecord(NOW, 3, pace, null).usage).toBeNull();
  });

  test('isUsageRecordVerdict accepts the usage-budget shape and rejects others', () => {
    expect(isUsageRecordVerdict(usage('GO', 2))).toBe(true);
    expect(isUsageRecordVerdict({ ...usage('GO', 2), five_hour_pct: undefined, weekly_pct: undefined })).toBe(true);
    expect(isUsageRecordVerdict({ ...usage('GO', 2), verdict: 'SCALE-UP' })).toBe(false);
    expect(isUsageRecordVerdict({ verdict: 'GO', reasons: [] })).toBe(false);
  });
});

const ok = { verdict: 'ok' as const, reasons: ['on pace'], wake_at: null };
const ghBudget = (verdict: string, reason?: string) => ({
  verdict,
  remaining: 400,
  limit: 5000,
  pct: 8,
  reset: NOW + 1800,
  source: 'gh',
  ...(reason ? { reason } : {}),
});

describe('buildPaceRecord with a gh-budget verdict', () => {
  test('only stop flags a rate-limit stop, never a failure', () => {
    for (const verdict of ['ok', 'unavailable', 'back-off', 'stop']) {
      expect(buildPaceRecord(NOW, 3, ok, null, null, null, ghBudget(verdict) as never).rate_limit_stop).toBe(verdict === 'stop');
    }
  });

  test('stores verdict and reset, and carries the reason', () => {
    const r = buildPaceRecord(NOW, 3, ok, null, null, null, ghBudget('stop', 'core 8% remaining') as never);
    expect(r.gh_budget).toEqual({ verdict: 'stop', reset: NOW + 1800 });
    expect(r.reasons).toContain('core 8% remaining');
  });

  test('without a gh-budget verdict the record carries gh_budget: null', () => {
    expect(buildPaceRecord(NOW, 3, pace, null).gh_budget).toBeNull();
  });

  test('isGhBudgetVerdict accepts the gh-budget CLI output and rejects others', () => {
    expect(isGhBudgetVerdict(ghBudget('ok'))).toBe(true);
    expect(isGhBudgetVerdict({ verdict: 'unavailable', reset: null, reason: 'gh failed' })).toBe(true);
    expect(isGhBudgetVerdict({ verdict: 'GO', reset: null })).toBe(false);
    expect(isGhBudgetVerdict({ verdict: 'stop', reset: 'soon' })).toBe(false);
    expect(isGhBudgetVerdict({ verdict: 'stop' })).toBe(false);
    expect(isGhBudgetVerdict({ verdict: 'stop', reset: null, reason: 5 })).toBe(false);
  });

  test('formatPaceLine shows the gh-budget verdict only when present', () => {
    const withBudget = buildPaceRecord(NOW, 3, ok, null, null, null, ghBudget('back-off') as never);
    expect(formatPaceLine(withBudget)).toContain(', gh-budget back-off,');
    const without = buildPaceRecord(NOW, 3, ok, null);
    expect(formatPaceLine(without)).toBe(`Pace: ok, planned 3, effective 0 (on pace) @ ${new Date(NOW * 1000).toISOString()}`);
  });
});

describe('appendPaceLog', () => {
  test('appends one JSON line per call', () => {
    const p = logPath();
    appendPaceLog(p, buildPaceRecord(NOW, 3, pace, resource));
    appendPaceLog(p, buildPaceRecord(NOW + 60, 2, pace, null));
    expect(fs.readFileSync(p, 'utf-8').trim().split('\n')).toHaveLength(2);
  });

  test('rotation keeps only the newest maxLines', () => {
    const p = logPath();
    for (let i = 0; i < 5; i++) appendPaceLog(p, buildPaceRecord(NOW + i, i, pace, null), 3);
    const lines = fs.readFileSync(p, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => l.planned)).toEqual([2, 3, 4]);
  });

  test('a corrupt line is dropped, not fatal', () => {
    const p = logPath();
    fs.writeFileSync(p, 'not json\n');
    appendPaceLog(p, buildPaceRecord(NOW, 1, pace, null));
    expect(fs.readFileSync(p, 'utf-8').trim().split('\n')).toHaveLength(1);
  });
});

describe('readLatestPaceRecord / formatPaceLine', () => {
  test('a row written with a HOLD verdict and a gate concurrency is still read', () => {
    const p = logPath();
    fs.writeFileSync(p, `${JSON.stringify({ at: new Date(NOW * 1000).toISOString(), planned: 2, pace: { verdict: 'HOLD', concurrency: 0, reasons: [], wake_at: null }, resource: null, effective: 0, rate_limit_stop: false, reasons: [] })}\n`);
    expect(formatPaceLine(readLatestPaceRecord(p)!)).toContain('Pace: HOLD, planned 2, effective 0');
  });

  test('lines that are valid JSON but not records are skipped', () => {
    const p = logPath();
    appendPaceLog(p, buildPaceRecord(NOW, 3, pace, null));
    fs.appendFileSync(p, '5\n{}\nnull\n');
    expect(readLatestPaceRecord(p)?.planned).toBe(3);
  });

  test('an old record written before the usage leg still parses', () => {
    const p = logPath();
    const old = { at: new Date(NOW * 1000).toISOString(), planned: 2, pace, resource: null, effective: 1, rate_limit_stop: false, reasons: [] };
    fs.writeFileSync(p, JSON.stringify(old) + '\n');
    const latest = readLatestPaceRecord(p);
    expect(latest?.planned).toBe(2);
    expect(formatPaceLine(latest!)).toContain('THROTTLE');
    appendPaceLog(p, buildPaceRecord(NOW + 60, 3, pace, null));
    expect(fs.readFileSync(p, 'utf-8').trim().split('\n')).toHaveLength(2);
  });

  test('missing log gives null', () => {
    expect(readLatestPaceRecord('/nonexistent/pace-log.jsonl')).toBeNull();
  });

  test('returns the last record and formats a one-line summary', () => {
    const p = logPath();
    appendPaceLog(p, buildPaceRecord(NOW, 3, pace, resource));
    const latest = readLatestPaceRecord(p);
    expect(latest?.planned).toBe(3);
    const line = formatPaceLine(latest!);
    expect(line).toContain('THROTTLE');
    expect(line).toContain('planned 3');
    expect(line).toContain('effective 0');
  });
});

describe('pace-log CLI', () => {
  const script = path.join(import.meta.dir, '..', 'pace-log.ts');
  const run = (args: string[]) => Bun.spawnSync(['bun', 'run', script, ...args], { stdout: 'pipe', stderr: 'pipe' });

  test('records a round from verdict JSON and prints the record', () => {
    const p = logPath();
    const res = run(['--log', p, '--planned', '3', '--now', String(NOW), '--pace', JSON.stringify(pace), '--resource', JSON.stringify(resource)]);
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout.toString()).effective).toBe(0);
    expect(readLatestPaceRecord(p)?.rate_limit_stop).toBe(false);
  });

  test('--usage persists the usage-budget verdict on the record', () => {
    const p = logPath();
    const res = run(['--log', p, '--planned', '3', '--now', String(NOW), '--pace', JSON.stringify(ok), '--usage', JSON.stringify(usage('STOP-WORKERS', 0, NOW + 3600))]);
    expect(res.exitCode).toBe(0);
    const latest = readLatestPaceRecord(p);
    expect(latest?.usage).toEqual({ verdict: 'STOP-WORKERS', workers: 0, five_hour_pct: 42, weekly_pct: 61, wake_at: NOW + 3600 });
    expect(latest?.rate_limit_stop).toBe(true);
    expect(formatPaceLine(latest!)).toContain('usage STOP-WORKERS');
  });

  test('a --usage of the wrong shape exits 2 and writes nothing', () => {
    const p = logPath();
    expect(run(['--log', p, '--planned', '1', '--pace', JSON.stringify(pace), '--usage', '{"verdict":"GO"}']).exitCode).toBe(2);
    expect(fs.existsSync(p)).toBe(false);
  });

  test('--gh-budget persists the verdict and a stop is a rate-limit stop', () => {
    const p = logPath();
    const res = run(['--log', p, '--planned', '3', '--now', String(NOW), '--pace', JSON.stringify(ok), '--gh-budget', JSON.stringify(ghBudget('stop', 'core 8% remaining'))]);
    expect(res.exitCode).toBe(0);
    const latest = readLatestPaceRecord(p);
    expect(latest?.gh_budget).toEqual({ verdict: 'stop', reset: NOW + 1800 });
    expect(latest).toMatchObject({ effective: 0, rate_limit_stop: true });
  });

  test('a --gh-budget of the wrong shape exits 2 and writes nothing', () => {
    const p = logPath();
    expect(run(['--log', p, '--planned', '1', '--pace', JSON.stringify(pace), '--gh-budget', '{"verdict":"GO"}']).exitCode).toBe(2);
    expect(fs.existsSync(p)).toBe(false);
  });

  test('bad usage exits 2', () => {
    expect(run(['--log', logPath(), '--planned', 'x']).exitCode).toBe(2);
    expect(run(['--log', logPath(), '--planned', '1', '--pace', '{bad']).exitCode).toBe(2);
  });

  test('a verdict of the wrong shape exits 2 and writes nothing', () => {
    const p = logPath();
    const planned = ['--log', p, '--planned', '1'];
    expect(run([...planned, '--pace', 'null']).exitCode).toBe(2);
    expect(run([...planned, '--pace', '{}']).exitCode).toBe(2);
    expect(run([...planned, '--pace', JSON.stringify(pace), '--resource', JSON.stringify({ verdict: 'go', reasons: [] })]).exitCode).toBe(2);
    expect(fs.existsSync(p)).toBe(false);
  });
});

describe('buildPaceRecord receipt', () => {
  const receipt = { receipt_id: 'abc', units: [{ id: 'r#1' }, { id: 'r#2' }], held: [{ id: 'r#3', reason: 'owner-merge' }], slots: { light_only: true } };

  test('records the receipt id, the unit ids, light_only from the receipt and the held reasons', () => {
    const r = buildPaceRecord(NOW, receipt.units.length, pace, { ...resource, verdict: 'go' }, null, receipt);
    expect(r.receipt).toEqual({ receipt_id: 'abc', units: ['r#1', 'r#2'], light_only: true, held: ['r#3: owner-merge'] });
    expect(buildPaceRecord(NOW, 2, pace, { ...resource, verdict: 'defer', batch_size: 0 }, null, { ...receipt, slots: { light_only: false } }).receipt?.light_only).toBe(false);
  });

  test('quotes the recorded instruction behind an owner-instruction row', () => {
    const held = [{ id: 'r#3', reason: 'owner-instruction', ref: '2026-12-30 Leave issue 3' }, { id: 'r#4', reason: 'peer-claim' }];
    expect(buildPaceRecord(NOW, 2, pace, null, null, { ...receipt, held }).receipt?.held).toEqual([
      'r#3: owner-instruction (2026-12-30 Leave issue 3)',
      'r#4: peer-claim',
    ]);
  });

  test('a record without a receipt carries none, and an old line still parses', () => {
    expect(buildPaceRecord(NOW, 1, pace, null).receipt).toBeUndefined();
    const file = logPath();
    appendPaceLog(file, buildPaceRecord(NOW, 1, pace, null));
    expect(readLatestPaceRecord(file)?.planned).toBe(1);
  });

  test('the scale decision survives a re-record of its round, and the next wave reads it', () => {
    const file = logPath();
    const scale = decideScale({ live: 0, ready: 9, parallel_max: 4 });
    appendPaceLog(file, buildPaceRecord(NOW, 2, pace, null, null, receipt, null, scale));
    appendPaceLog(file, buildPaceRecord(NOW + 5, 2, pace, null, null, receipt));
    appendPaceLog(file, buildPaceRecord(NOW + 60, 1, pace, null));
    expect(formatPaceLine(readLatestPaceRecord(file)!)).not.toContain('Workers:');
    expect(readPreviousScale(file, (NOW + 305) * 1000)).toEqual({ capacity: 4, target: 4, age_minutes: 5 });
    expect(formatPaceLine(buildPaceRecord(NOW, 2, pace, null, null, receipt, null, scale))).toContain('. Workers: stays at 4: limited by cap (parallel_max 4) @');
    expect(readPreviousScale(path.join(path.dirname(file), 'none.jsonl'), NOW)).toBeNull();
    expect(readLatestScale(file)).toEqual({ ...scale, at: new Date((NOW + 5) * 1000).toISOString() });
    expect(readLatestScale(path.join(path.dirname(file), 'none.jsonl'))).toBeNull();
  });

  test('readLastServed gives each repo its newest wave over several logs, less the wave named', () => {
    const [a, b] = [logPath(), logPath()];
    const served = (at: number, ...ids: string[]) => buildPaceRecord(at, 1, pace, null, null, wave(...ids));
    appendPaceLog(a, served(NOW, 'o/a#1', 'o/b#2'));
    appendPaceLog(a, buildPaceRecord(NOW + 5, 1, pace, null));
    appendPaceLog(b, served(NOW + 60, 'o/b#3'));
    expect(readLastServed([a, b])).toEqual(new Map([['o/a', NOW * 1000], ['o/b', (NOW + 60) * 1000]]));
    expect(readLastServed([a, b], ['o/b#3'])).toEqual(new Map([['o/a', NOW * 1000], ['o/b', NOW * 1000]]));
    expect(readLastServed([path.join(path.dirname(a), 'none.jsonl')])).toEqual(new Map());
  });

  test('appendPaceLog deduplicates by receipt_id without affecting non-receipt rows', () => {
    const file = logPath();
    appendPaceLog(file, buildPaceRecord(NOW, 1, pace, null));
    appendPaceLog(file, buildPaceRecord(NOW + 10, 2, pace, null, null, receipt));
    appendPaceLog(file, buildPaceRecord(NOW + 20, 2, pace, null, null, receipt, ghBudget('ok') as never));
    const lines = fs.readFileSync(file, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0].receipt).toBeUndefined();
    expect(lines[1].receipt?.receipt_id).toBe('abc');
    expect(lines[1].gh_budget?.verdict).toBe('ok');
  });
});

describe('tolerant pace-log readers (rows without pace, ADR-148 step 1)', () => {
  const rowWithoutPace = (at: number, extra: Record<string, unknown> = {}) => ({
    at: new Date(at * 1000).toISOString(),
    planned: 3,
    resource: { verdict: 'go', batch_size: 3, reasons: [] },
    usage: { verdict: 'GO', workers: 3, five_hour_pct: 25, weekly_pct: 40, wake_at: null },
    effective: 2,
    rate_limit_stop: false,
    reasons: ['stop lines clear'],
    ...extra,
  });

  test('readLatestPaceRecord and formatPaceLine accept rows without a pace field', () => {
    const p = logPath();
    const scale = decideScale({ live: 0, ready: 5, parallel_max: 3 });
    fs.writeFileSync(p, `${JSON.stringify(rowWithoutPace(NOW, { scale }))}\n`);
    const latest = readLatestPaceRecord(p);
    expect(latest).not.toBeNull();
    expect(latest?.usage?.verdict).toBe('GO');
    expect(latest?.effective).toBe(2);
    const line = formatPaceLine(latest!);
    expect(line).toContain('usage GO');
    expect(line).toContain('resource go');
    expect(line).toContain('planned 3, effective 2');
    expect(line).toContain('Workers:');
  });

  test('formatPaceLine handles a row without pace whose usage has wake_at or is null', () => {
    const p = logPath();
    const stopRow = rowWithoutPace(NOW, {
      usage: { verdict: 'NO-SPAWN', workers: 0, five_hour_pct: 87, weekly_pct: 50, wake_at: NOW + 3600 },
      effective: 0,
      rate_limit_stop: true,
      reasons: ['five_hour 87% >= 85%'],
    });
    fs.writeFileSync(p, `${JSON.stringify(stopRow)}\n`);
    expect(formatPaceLine(readLatestPaceRecord(p)!)).toContain(`usage NO-SPAWN until ${new Date((NOW + 3600) * 1000).toISOString()}`);

    const nullUsageRow = rowWithoutPace(NOW + 60, { usage: null, resource: null, reasons: [] });
    fs.writeFileSync(p, `${JSON.stringify(nullUsageRow)}\n`);
    expect(formatPaceLine(readLatestPaceRecord(p)!)).toBe(`Pace: usage none, planned 3, effective 2 @ ${new Date((NOW + 60) * 1000).toISOString()}`);
  });

  test('readPreviousScale, readLatestScale, readLastServed, and appendPaceLog keep rows without pace', () => {
    const p = logPath();
    const scale = decideScale({ live: 0, ready: 5, parallel_max: 4 });
    const noPace = rowWithoutPace(NOW, {
      scale,
      receipt: { receipt_id: 'r1', units: ['o/a#1', 'o/b#2'], light_only: false, held: [] },
    });
    fs.writeFileSync(p, `${JSON.stringify(noPace)}\n`);
    expect(readPreviousScale(p, (NOW + 300) * 1000)).toEqual({ capacity: 4, target: 4, age_minutes: 5 });
    expect(readLatestScale(p)).toEqual({ ...scale, at: new Date(NOW * 1000).toISOString() });
    expect(readLastServed([p])).toEqual(new Map([['o/a', NOW * 1000], ['o/b', NOW * 1000]]));
    appendPaceLog(p, buildPaceRecord(NOW + 60, 1, pace, null));
    const lines = fs.readFileSync(p, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0].pace).toBeUndefined();
    expect(lines[1].pace.verdict).toBe('THROTTLE');
  });

  test('isRecord rejects rows without pace that lack valid usage, or rows without a string at', () => {
    const p = logPath();
    const validIso = new Date(NOW * 1000).toISOString();
    const badRows = [
      // Missing usage or malformed usage when pace is absent or null
      { at: validIso, planned: 1, effective: 1 },
      { at: validIso, planned: 1, effective: 1, usage: {} },
      { at: validIso, planned: 1, effective: 1, usage: 'GO' },
      { at: validIso, planned: 1, pace: null, effective: 1, usage: { verdict: 5 } },
      // Missing or non-string at (both usage-only and legacy pace rows)
      { planned: 1, effective: 1, usage: { verdict: 'GO' } },
      { at: NOW, planned: 1, effective: 1, usage: { verdict: 'GO' } },
      { at: NOW, planned: 1, effective: 1, pace: { verdict: 'ok' } },
    ];
    fs.writeFileSync(p, `${badRows.map((r) => JSON.stringify(r)).join('\n')}\n`);
    expect(readLatestPaceRecord(p)).toBeNull();
  });

  test('formatPaceLine tolerates a parsed row whose reasons field is absent', () => {
    const p = logPath();
    const { reasons: _reasons, ...withoutReasons } = rowWithoutPace(NOW);
    fs.writeFileSync(p, `${JSON.stringify(withoutReasons)}\n`);
    const latest = readLatestPaceRecord(p);
    expect(latest).not.toBeNull();
    expect(formatPaceLine(latest!)).toBe(`Pace: usage GO, resource go, planned 3, effective 2 @ ${new Date(NOW * 1000).toISOString()}`);
  });
});
