import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runApplyOwnerApproval, UsageError } from './apply-owner-approval.ts';

const HEAD = 'c'.repeat(40);
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-approval-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'o/r' }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const base = ['--pr', '7', '--expected-head', HEAD, '--decision', 'PD-3', '--campaign-dir'];
const go = (argv: string[], env: Record<string, string> = {}) => runApplyOwnerApproval(argv, { env });

describe('apply-owner-approval usage', () => {
  test('bad usage throws UsageError', () => {
    const cases: string[][] = [
      ['--expected-head', HEAD, '--decision', 'PD-3'],
      [...base, dir, '--bogus', 'x'],
      ['--pr', 'seven', '--expected-head', HEAD, '--decision', 'PD-3', '--campaign-dir', dir],
      ['--pr', '7', '--expected-head', 'abc123', '--decision', 'PD-3', '--campaign-dir', dir],
      ['--pr', '7', '--expected-head', HEAD, '--decision', 'pd-3', '--campaign-dir', dir],
    ];
    for (const argv of cases) expect(() => go(argv)).toThrow(UsageError);
  });

  test('no owner credential configured refuses; the ambient gh login is never used', () => {
    expect(() => go([...base, dir], { GH_TOKEN: 'ambient-agent-token' })).toThrow(/owner credential not configured/);
  });

  test('exit codes: 2 for usage, 1 for a refusal', () => {
    const script = path.join(import.meta.dir, 'apply-owner-approval.ts');
    const env = { PATH: process.env.PATH ?? '', HOME: dir };
    const usage = Bun.spawnSync(['bun', 'run', script, '--pr', 'x'], { env });
    expect(usage.exitCode).toBe(2);
    const refusal = Bun.spawnSync(['bun', 'run', script, ...base, dir], { env });
    expect(refusal.exitCode).toBe(1);
    expect(refusal.stderr.toString()).toContain('owner credential not configured');
  });
});
