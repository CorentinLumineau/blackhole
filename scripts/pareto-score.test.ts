import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ForgeAdapter, ForgeIssue } from './lib/forge-adapter/types.ts';
import { GH_CMD_STUB_UNRESOLVED, prependPath, writeBunCliStub } from './lib/test-fixtures.ts';
import { runApply, runDetect, runVerify } from './pareto-score.ts';

const issue = (number: number, body = ''): ForgeIssue => ({ number, title: `Issue ${number}`, body, labels: [], milestone: null, state: 'OPEN' });
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pareto-score-'));
  fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '3': { status: 'ready' }, '4': { status: 'ready' } } }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const forge = (issues: ForgeIssue[]) => {
  const edits: Array<[number, unknown]> = [];
  const adapter = {
    issueList: async () => issues,
    issueEdit: async (n: number, p: unknown) => void edits.push([n, p]),
    labelAdd: async () => undefined,
    labelRemove: async () => undefined,
  } as unknown as ForgeAdapter;
  return { adapter, edits };
};
const queueOnDisk = () => JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8'));

describe('pareto-score verify', () => {
  const ready = (n: number, body: string, labels: string[]): ForgeIssue => ({ ...issue(n, body), labels: labels.map((name) => ({ name })) }) as ForgeIssue;
  test('lists open ready issues with a missing line or wrong bucket label, ignoring non-ready ones', async () => {
    const issues = [
      ready(3, 'Pareto: gain=8 effort=3 priority=64', ['ready', 'pareto:P2']),
      ready(4, 'no line', ['ready']),
      ready(5, 'Pareto: gain=8 effort=3 priority=64', ['ready', 'pareto:P3']),
      ready(6, 'no line', ['bug']),
    ];
    expect(await runVerify(dir, { adapter: forge(issues).adapter })).toEqual([
      { number: 4, reason: 'missing or invalid `Pareto:` body line' },
      { number: 5, reason: 'missing bucket label pareto:P2 for priority 64' },
    ]);
  });

  test('on an issue accepted from an outside author the score of the queue counts, and one that waits is not listed', async () => {
    const pareto = { gain: 8, effort: 3, priority: 64 };
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '3': { status: 'ready', accepted_text: 'd', pareto }, '4': { status: 'ready', accepted_text: 'd', pareto }, '5': { status: 'blocked', awaiting_acceptance: true } } }));
    const issues = [ready(3, 'no line', ['ready', 'pareto:P2']), ready(4, 'Pareto: gain=10 effort=1 priority=100', ['ready', 'pareto:P1']), ready(5, 'no line', ['ready'])];
    expect((await runVerify(dir, { adapter: forge(issues).adapter })).map((v) => v.number)).toContain(4);
    expect((await runVerify(dir, { adapter: forge([issues[0], issues[2]]).adapter }))).toEqual([]);
  });
});

describe('pareto-score', () => {
  test('detect lists the unscored ready issues, and a scored one whose time was never recorded', async () => {
    const r = await runDetect(dir, { adapter: forge([issue(3), issue(4, 'Pareto: gain=8 effort=4 priority=56')]).adapter });
    expect(r.map((x) => [x.number, x.rescore?.reason])).toEqual([[3, undefined], [4, 'unrecorded']]);
  });

  test('detect lists a scored issue edited after scored_at or older than the max age', async () => {
    const line = 'x\n\nPareto: gain=8 effort=4 priority=56';
    const p = { gain: 8, effort: 4, priority: 56, scored_at: '2026-11-20T00:00:00.000Z' };
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '3': { status: 'ready', pareto: p }, '4': { status: 'ready', pareto: p } } }));
    const issues = [{ ...issue(3, line), updatedAt: '2026-11-21T00:00:00Z' }, issue(4, line)];
    const now = new Date('2026-11-22T00:00:00Z');
    expect((await runDetect(dir, { adapter: forge(issues).adapter, now })).map((x) => [x.number, x.rescore?.reason])).toEqual([[3, 'edited']]);
    expect((await runDetect(dir, { adapter: forge(issues).adapter, now, maxAgeDays: 1 })).map((x) => [x.number, x.rescore?.reason])).toEqual([[3, 'edited'], [4, 'aged']]);
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ pareto_max_age_days: 1 }));
    expect((await runDetect(dir, { adapter: forge(issues).adapter, now })).map((x) => x.number)).toEqual([3]);
  });

  test('apply re-scores a stale issue and stores scored_at and rationale in the queue', async () => {
    const scores = path.join(dir, 'scores.json');
    fs.writeFileSync(scores, JSON.stringify([{ number: 4, gain: 3, effort: 2, rationale: 'cheaper now' }]));
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '4': { status: 'ready', pareto: { gain: 8, effort: 4, priority: 56 } } } }));
    const f = forge([issue(4, 'x\n\nPareto: gain=8 effort=4 priority=56')]);
    expect(await runApply(dir, scores, { adapter: f.adapter, now: new Date('2026-11-26T12:00:00Z') })).toEqual([{ number: 4, result: 'rescored' }]);
    expect(queueOnDisk().refreshed_at).toBe('2026-11-26T12:00:00.000Z');
    expect(queueOnDisk().issues['4'].pareto).toEqual({ gain: 3, effort: 2, priority: 27, scored_at: '2026-11-26T12:00:00.000Z', rationale: 'cheaper now', basis: { deps: {}, pr: null } });
  });

  test('apply writes the forge and the queue, and a re-run changes nothing further', async () => {
    const scores = path.join(dir, 'scores.json');
    fs.writeFileSync(scores, JSON.stringify([{ number: 3, gain: 7, effort: 5, rationale: 'r' }]));
    const first = forge([issue(3)]);
    expect(await runApply(dir, scores, { adapter: first.adapter })).toEqual([{ number: 3, result: 'scored' }]);
    expect(first.edits).toHaveLength(1);
    expect(queueOnDisk().issues['3'].pareto).toMatchObject({ gain: 7, effort: 5, priority: 42, rationale: 'r' });
    const again = forge([issue(3, (first.edits[0]![1] as { body: string }).body)]);
    expect(await runApply(dir, scores, { adapter: again.adapter })).toEqual([{ number: 3, result: 'already-scored' }]);
    expect(again.edits).toEqual([]);
  });

  test('apply refuses a malformed scores file before any forge call', async () => {
    const scores = path.join(dir, 'scores.json');
    fs.writeFileSync(scores, JSON.stringify([{ number: 3, gain: 0, effort: 5, rationale: 'r' }]));
    const f = forge([issue(3)]);
    await expect(runApply(dir, scores, { adapter: f.adapter })).rejects.toThrow();
    expect(f.edits).toEqual([]);
  });

  test('exits 2 with usage for an unknown subcommand or a missing --scores-file', () => {
    const run = (...a: string[]) => Bun.spawnSync(['bun', path.join(import.meta.dir, 'pareto-score.ts'), ...a], { stderr: 'pipe', stdout: 'pipe' });
    for (const args of [['nope'], ['apply']]) {
      const r = run(...args);
      expect(r.exitCode).toBe(2);
      expect(r.stderr.toString()).toContain('Usage:');
    }
  });
});

describe('pareto-score detect --max-age-days', () => {
  // A campaign dir with a queue and a repo, and a `gh` stub on PATH answering every call with an empty list.
  const detect = (...a: string[]) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pareto-score-age-'));
    try {
      fs.writeFileSync(path.join(d, 'queue.json'), JSON.stringify({ issues: {} }));
      fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github' }));
      const bin = path.join(d, 'bin');
      writeBunCliStub(bin, 'gh', 'console.log("[]");');
      return Bun.spawnSync(['bun', path.join(import.meta.dir, 'pareto-score.ts'), 'detect', '--campaign-dir', d, ...a], { stderr: 'pipe', stdout: 'pipe', env: { ...process.env, PATH: prependPath(bin) } });
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  };

  test.each([[[]], [['']], [['   ']], [['abc']], [['-1']]] as [string[]][])('exits 2 with usage for a missing or invalid value %j', (value) => {
    const r = detect('--max-age-days', ...value);
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toContain('Invalid --max-age-days:');
    expect(r.stderr.toString()).toContain('Usage:');
  });

  test('names the invalid value instead of reporting an unknown flag', () => {
    const r = detect('--max-age-days', 'abc');
    expect(r.stderr.toString()).toContain('Invalid --max-age-days: abc');
    expect(r.stderr.toString()).not.toContain('Unknown flag');
  });

  test.skipIf(GH_CMD_STUB_UNRESOLVED).each([['0'], ['3']])('accepts non-negative number %s and exits 0', (value) => {
    const r = detect('--max-age-days', value);
    expect(r.stderr.toString()).not.toContain('Usage:');
    expect(r.exitCode).toBe(0);
  });
});

describe('pareto-score CLI flag validation', () => {
  const cli = path.join(import.meta.dir, 'pareto-score.ts');

  test.each([
    [['detect', '--campaign-dir']],
    [['detect', '--campaign-dir', '']],
    [['detect', '--campaign-dir', '   ']],
    [['verify', '--campaign-dir']],
  ] as [string[]][])('exits 2 with usage for valueless or empty --campaign-dir %j', (args) => {
    const r = Bun.spawnSync(['bun', cli, ...args], { stderr: 'pipe', stdout: 'pipe' });
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toContain('Invalid --campaign-dir:');
    expect(r.stderr.toString()).toContain('Usage:');
  });

  test('apply with valueless --campaign-dir exits 2 and does not touch cwd .blackhole', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pareto-score-cwd-'));
    try {
      const dotBlackhole = path.join(cwd, '.blackhole');
      fs.mkdirSync(dotBlackhole);
      const originalQueue = JSON.stringify({ issues: { '3': { status: 'ready' } } });
      const queuePath = path.join(dotBlackhole, 'queue.json');
      fs.writeFileSync(queuePath, originalQueue);
      fs.writeFileSync(path.join(dotBlackhole, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github' }));
      const scores = path.join(cwd, 'scores.json');
      fs.writeFileSync(scores, JSON.stringify([{ number: 3, gain: 7, effort: 5, rationale: 'r' }]));
      const r = Bun.spawnSync(['bun', cli, 'apply', '--campaign-dir', '--scores-file', scores], { cwd, stderr: 'pipe', stdout: 'pipe' });
      expect(r.exitCode).toBe(2);
      expect(r.stderr.toString()).toContain('Invalid --campaign-dir:');
      expect(r.stderr.toString()).toContain('Usage:');
      expect(fs.readFileSync(queuePath, 'utf8')).toBe(originalQueue);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  test.each([
    [['apply', '--scores-file']],
    [['apply', '--scores-file', '']],
    [['apply', '--scores-file', '   ']],
  ] as [string[]][])('exits 2 with usage for valueless or empty --scores-file %j', (args) => {
    const r = Bun.spawnSync(['bun', cli, ...args], { stderr: 'pipe', stdout: 'pipe' });
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toContain('Invalid --scores-file:');
    expect(r.stderr.toString()).toContain('Usage:');
  });
});

describe('pareto-score legacy max-age key', () => {
  const NOW = new Date('2026-12-04T00:00:00Z');
  // A ready issue whose stored score is 10 days old: stale at the fixed 7-day age, current at 30 or 365.
  const withConfig = (value: unknown) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pareto-score-cfg-'));
    try {
      const pareto = { gain: 8, effort: 3, priority: 64, scored_at: '2026-11-24T00:00:00Z' };
      fs.writeFileSync(path.join(d, 'queue.json'), JSON.stringify({ issues: { '3': { status: 'ready', pareto } } }));
      fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ repo: 'o/r', pareto_max_age_days: value }));
      return runDetect(d, { now: NOW, adapter: { issueList: async () => [issue(3)] } as unknown as ForgeAdapter });
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  };

  test.each([[-1], ['7'], [null], [0], [30], [365]])('ignores %j: the stored score is still re-scored at the fixed 7-day age', async (value) => {
    const requests = await withConfig(value);
    expect(requests.map((r) => r.number)).toEqual([3]);
    expect(requests[0]!.rescore).toEqual({ gain: 8, effort: 3, priority: 64, reason: 'aged' });
  });
});

describe('pareto-score duplicate scores', () => {
  test('apply exits 2 naming the duplicate issue, before any forge call', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pareto-score-dup-'));
    try {
      const scores = path.join(d, 'scores.json');
      const row = { number: 3, gain: 7, effort: 5, rationale: 'r' };
      fs.writeFileSync(scores, JSON.stringify([row, row]));
      const r = Bun.spawnSync(['bun', path.join(import.meta.dir, 'pareto-score.ts'), 'apply', '--campaign-dir', d, '--scores-file', scores], { stderr: 'pipe', stdout: 'pipe' });
      expect(r.exitCode).toBe(2);
      expect(r.stderr.toString()).toContain('duplicate score entries for issue #3');
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});

describe('prose coverage', () => {
  test.each(['src/references/forge-sync.md', 'src/references/phase-loop.md'])('%s cites scripts/pareto-score.ts', (rel) => {
    expect(fs.readFileSync(path.join(import.meta.dir, '..', rel), 'utf8')).toContain('scripts/pareto-score.ts');
  });
});
