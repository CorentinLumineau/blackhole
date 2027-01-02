import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { makeTempDir } from './lib/fs.ts';
import type { LandAnswer } from './lib/land/evaluate.ts';
import { LOG_FILE, readShadowLog } from './lib/land-shadow.ts';
import { runLand, type LandOptions } from './land.ts';
import { main, type ShadowIo } from './land-shadow.ts';

let dir: string;
let campaignDir: string;
let out: string[];
let err: string[];

const writeConfig = (mode = 'immediate'): void => {
  fs.mkdirSync(campaignDir, { recursive: true });
  fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'owner/repo', forge: 'github', merge_mode: mode }));
};

beforeEach(() => {
  dir = makeTempDir('land-shadow-cli-');
  campaignDir = path.join(dir, '.blackhole');
  out = [];
  err = [];
  writeConfig();
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const answer = (over: Partial<LandAnswer> = {}): LandAnswer => ({
  pr: 12,
  head: 'a'.repeat(40),
  base: 'main',
  mode: 'immediate',
  issues: [7],
  answer: 'merge',
  gates: [{ gate: 'ci', answer: 'pass' }],
  ...over,
});

const io = (evaluate: (opts: LandOptions) => Promise<LandAnswer> = async () => answer()): ShadowIo => ({
  evaluate,
  now: () => new Date('2027-01-01T00:00:00Z'),
  write: (line) => out.push(line),
  error: (line) => err.push(line),
});

const record = (at = 'merge', extra: string[] = [], deps = io()): Promise<number> =>
  main(['record', '--pr', '12', '--at', at, '--campaign-dir', campaignDir, '--repo-root', dir, ...extra], deps);

const rows = () => readShadowLog(campaignDir).rows;

describe('record', () => {
  test('appends one row with the compared fields', async () => {
    expect(await record()).toBe(0);
    expect(rows()).toMatchObject([
      { pr: 12, at: 'merge', answer: 'merge', gate: null, head: 'a'.repeat(40), forge: 'github', mode: 'immediate', gates: [{ gate: 'ci', answer: 'pass' }] },
    ]);
  });

  test('the same result twice writes one row, another answer a second', async () => {
    await record();
    await record();
    expect(rows()).toHaveLength(1);
    await record('merge', [], io(async () => answer({ answer: 'wait', gate: 'ci', gates: [{ gate: 'ci', answer: 'wait', code: 'ci-pending', reason: 'x' }] })));
    expect(rows()).toHaveLength(2);
    await record('2', [], io(async () => answer({ answer: 'wait', gate: 'ci', gates: [{ gate: 'ci', answer: 'wait', code: 'ci-pending', reason: 'x' }] })));
    expect(rows()).toHaveLength(3);
  });

  test('a throwing engine still exits 0 and writes a wait row', async () => {
    const code = await record('2', [], io(async () => {
      throw new Error('forge down');
    }));
    expect(code).toBe(0);
    expect(rows()).toMatchObject([{ answer: 'wait', head: null, gates: [{ answer: 'wait', code: 'unreadable' }] }]);
  });

  test('a log that cannot be written never stops a landing', async () => {
    fs.mkdirSync(path.join(campaignDir, LOG_FILE));
    expect(await record()).toBe(0);
    expect(err.join('\n')).toContain('not logged');
  });

  test('leave-open writes nothing', async () => {
    writeConfig('leave-open');
    expect(await record()).toBe(0);
    expect(fs.existsSync(path.join(campaignDir, LOG_FILE))).toBe(false);
  });

  test('from another folder the row lands in --campaign-dir', async () => {
    const seen: LandOptions[] = [];
    await record('merge', [], io(async (opts) => {
      seen.push(opts);
      return answer();
    }));
    expect(process.cwd()).not.toBe(dir);
    expect(seen[0]).toMatchObject({ pr: 12, campaignDir, repoRoot: dir });
    expect(rows()).toHaveLength(1);
  });

  test('--stacked-into the parent branch does not give refuse', async () => {
    const pr = { number: 12, title: 't', body: 'Closes #7', state: 'OPEN', draft: false, headRefName: 'claude/issue-7', headRefOid: 'a'.repeat(40), baseRefName: 'claude/issue-6', headRepoIsFork: false, mergeable: true, labels: [] };
    const adapter = { forge: 'github', repo: 'owner/repo', prView: async () => pr, prList: async () => [pr], prChecks: async () => [], prFiles: async () => [] } as unknown as ForgeAdapter;
    const evaluate = (opts: LandOptions) =>
      runLand(opts, { adapter, git: () => ({ code: 1, stdout: '', stderr: 'offline' }), claims: () => null, mergeSettings: () => null, readiness: null, targetHealthReader: null, stackApi: 'unknown' });
    const baseGate = () => rows().at(-1)!.gates.find((g) => g.gate === 'base')!.answer;
    await record('merge', [], io(evaluate));
    expect(baseGate()).toBe('refuse');
    await record('merge', ['--stacked-into', 'claude/issue-6'], io(evaluate));
    expect(baseGate()).toBe('pass');
  });

  test.each([
    ['unknown --at', ['record', '--pr', '12', '--at', '9']],
    ['no --at', ['record', '--pr', '12']],
    ['--pr 0', ['record', '--pr', '0', '--at', 'merge']],
    ['unknown flag', ['record', '--pr', '12', '--at', 'merge', '--apply']],
    ['unknown command', ['land']],
    ['no command', []],
  ])('%s exits 2', async (_name, argv) => {
    expect(await main([...argv, ...(argv.length > 1 ? ['--campaign-dir', campaignDir, '--repo-root', dir] : [])], io())).toBe(2);
    expect(rows()).toHaveLength(0);
  });
});

describe('report and explain', () => {
  const explain = (row: string, reason = 'why') => main(['explain', '--row', row, '--reason', reason, '--campaign-dir', campaignDir], io());

  test('report exits 1 until the condition is met', async () => {
    expect(await main(['report', '--campaign-dir', campaignDir], io())).toBe(1);
    expect(JSON.parse(out[0]!)).toMatchObject({ met: false, streak: 0, required: 30 });
  });

  test('explain records a reason for a masked row', async () => {
    await record('0', [], io(async () => answer({ answer: 'wait', gate: 'ci', gates: [{ gate: 'hold', answer: 'pass' }, { gate: 'ci', answer: 'wait', code: 'c', reason: 'r' }] })));
    expect(await explain(rows()[0]!.id)).toBe(0);
    expect(readShadowLog(campaignDir).explained.has(rows()[0]!.id)).toBe(true);
  });

  test('explain on an unsafe row exits 2', async () => {
    await record('2');
    expect(await explain(rows()[0]!.id)).toBe(2);
    expect(readShadowLog(campaignDir).explained.size).toBe(0);
  });

  test('explain on an agreeing or unknown row exits 2', async () => {
    await record();
    expect(await explain(rows()[0]!.id)).toBe(2);
    expect(await explain('nope')).toBe(2);
  });
});
