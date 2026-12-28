import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { main, USAGE } from './plan-critic.ts';

let dir: string;
const scriptPath = path.join(import.meta.dir, 'plan-critic.ts');
const PLAN = '---\nissue: #7\ntrack: standard\n---\n\n# Plan\n';
const file = (name: string) => path.join(dir, name);
const run = (...args: string[]) => {
  const res = spawnSync('bun', ['run', scriptPath, ...args], { encoding: 'utf-8' });
  return { code: res.status, out: res.stdout.trim(), err: res.stderr };
};
const record = (critic: unknown) => {
  fs.writeFileSync(file('critic.json'), JSON.stringify(critic));
  return run('record', '--campaign-dir', dir, '--issue', '7', '--critic-file', file('critic.json'));
};
const finding = { lens: 'reuse', severity: 'major', plan_section: 'T1', evidence: 'scripts/lib/fs.ts:110', note: 'the helper exists' };

beforeEach(() => {
  dir = makeTempDir('plan-critic');
  fs.mkdirSync(file('plans'));
  fs.writeFileSync(file('plans/issue-7.md'), PLAN);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('plan-critic.ts', () => {
  test('due reads the plan and the config, and writes nothing', () => {
    expect(JSON.parse(run('due', '--campaign-dir', dir, '--issue', '7').out)).toEqual({ due: true, reason: 'standard track' });
    fs.writeFileSync(file('config.json'), JSON.stringify({ autonomy: { plan_critic: false } }));
    expect(JSON.parse(run('due', '--campaign-dir', dir, '--issue', '7').out).due).toBe(false);
    expect(fs.readdirSync(dir).sort()).toEqual(['config.json', 'plans']);
  });

  test('record writes the plan section and the ledger, and a second run changes neither', () => {
    const critic = { audits: [{ critic_status: 'completed', findings: [finding] }, { critic_status: 'completed', findings: [] }] };
    expect(JSON.parse(record(critic).out)).toEqual({ issue: 7, audits: ['completed', 'completed'], appended: 1, closed: 0 });
    const state = () => [fs.readFileSync(file('plans/issue-7.md'), 'utf-8'), fs.readFileSync(file('findings-ledger.json'), 'utf-8')];
    const before = state();
    expect(before[0]).toContain('## Plan Critic Results');
    expect(JSON.parse(before[1]).findings).toMatchObject([{ id: 'F-00001', phase: 'plan', issue_ref: 7, status: 'resolved' }]);
    expect(JSON.parse(record(critic).out).appended).toBe(0);
    expect(state()).toEqual(before);
  });

  test('a clean record closes the row a failed revision left open', () => {
    record({ audits: [{ critic_status: 'completed', findings: [finding] }] });
    expect(JSON.parse(record({ audits: [{ critic_status: 'completed', findings: [] }] }).out)).toMatchObject({ appended: 0, closed: 1 });
    expect(JSON.parse(fs.readFileSync(file('findings-ledger.json'), 'utf-8')).findings).toMatchObject([{ id: 'F-00001', status: 'resolved' }]);
  });

  test('a critic that did not run is written to the plan and adds no ledger row', () => {
    expect(record({ audits: [{ critic_status: 'not_run', findings: [], reason: 'timeout' }] }).code).toBe(0);
    expect(fs.readFileSync(file('plans/issue-7.md'), 'utf-8')).toContain('not_run (timeout)');
    expect(fs.existsSync(file('findings-ledger.json'))).toBe(false);
  });

  test('a malformed return is refused and changes nothing', () => {
    const res = record({ audits: [{ critic_status: 'completed', findings: [{ ...finding, severity: 'HIGH' }] }] });
    expect(res.code).toBe(1);
    expect(res.err).toContain('severity');
    expect(fs.readFileSync(file('plans/issue-7.md'), 'utf-8')).toBe(PLAN);
    expect(fs.existsSync(file('findings-ledger.json'))).toBe(false);
  });

  test.each([
    [['audit'], 'due or record'],
    [['due', '--campaign-dir', 'rel', '--issue', '7'], 'absolute'],
    [['due', '--campaign-dir', '', '--issue', '7'], 'absolute'],
    [['due', '--campaign-dir', '   ', '--issue', '7'], 'absolute'],
    [['due', '--campaign-dir', '--issue', '7'], 'absolute'],
    [['due', '--campaign-dir', '/x', '--issue', 'seven'], 'positive issue number'],
    [['due', '--campaign-dir', '/x', '--issue', ''], 'positive issue number'],
    [['due', '--campaign-dir', '/x', '--issue', '9999999999999999999999'], 'positive issue number'],
    [['due', '--campaign-dir', '/x', '--issue'], 'positive issue number'],
    [['due', '--campaign-dir', '/x', '--issue', '7', '--critic-file', 'f'], '--critic-file'],
    [['record', '--campaign-dir', '/x', '--issue', '7'], '--critic-file'],
    [['record', '--campaign-dir', '/x', '--issue', '7', '--critic-file'], '--critic-file'],
    [['record', '--campaign-dir', '/x', '--issue', '7', '--critic-file', ''], '--critic-file'],
    [['record', '--campaign-dir', '/x', '--issue', '7', '--critic-file', '   '], '--critic-file'],
  ])('bad usage %j exits 2', (args, words) => {
    const res = run(...args);
    expect(res.code).toBe(2);
    expect(res.err).toContain(words);
  });

  test('empty or whitespace --critic-file against an existing plan exits 2 and writes nothing', () => {
    for (const badPath of ['', '   ']) {
      const res = run('record', '--campaign-dir', dir, '--issue', '7', '--critic-file', badPath);
      expect(res.code).toBe(2);
      expect(res.out).toBe('');
      expect(res.err).toContain('--critic-file');
      expect(res.err).toContain(USAGE);
    }
    expect(fs.readFileSync(file('plans/issue-7.md'), 'utf-8')).toBe(PLAN);
    expect(fs.existsSync(file('findings-ledger.json'))).toBe(false);
  });

  test('importing plan-critic.ts has no side effects and main() returns exit codes directly', () => {
    const imported = spawnSync(
      process.execPath,
      ['-e', `const mod = await import(${JSON.stringify(scriptPath)}); console.log(typeof mod.main);`],
      { encoding: 'utf-8' },
    );
    expect(imported.status).toBe(0);
    expect(imported.stdout.trim()).toBe('function');
    expect(imported.stderr).toBe('');

    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(main(['record', '--campaign-dir', dir, '--issue', '7', '--critic-file', ''])).toBe(2);
      expect(main(['due', '--campaign-dir', dir, '--issue', '8'])).toBe(1);
      expect(main(['due', '--campaign-dir', dir, '--issue', '7'])).toBe(0);
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  test('a missing plan is refused', () => {
    expect(run('due', '--campaign-dir', dir, '--issue', '8')).toMatchObject({ code: 1, err: expect.stringContaining('issue-8.md') });
  });
});
