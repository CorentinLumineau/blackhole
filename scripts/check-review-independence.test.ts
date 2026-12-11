import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const root = path.resolve(import.meta.dirname, '..');
const scriptPath = path.join(root, 'scripts/check-review-independence.ts');
const HEAD = 'abc1234';

async function run(args: string[]) {
  const proc = Bun.spawn({ cmd: ['bun', 'run', scriptPath, ...args], stdout: 'pipe', stderr: 'pipe', cwd: root });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

const finding = (overrides: Record<string, unknown> = {}) => ({
  id: 'F-00001',
  vcode: 'V-KISS-03',
  severity: 'WARN',
  phase: 'review',
  issue_ref: 6900,
  pr_ref: 6910,
  file: 'src/a.ts',
  line: 3,
  summary: 'issue',
  status: 'intentional',
  reason: 'author ruled it intended',
  ...overrides,
});

describe('check-review-independence CLI', () => {
  let dir: string;
  let ledgerPath: string;

  beforeEach(() => {
    dir = makeTempDir('check-review-independence');
    ledgerPath = path.join(dir, 'findings-ledger.json');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const writeLedger = (findings: unknown[]) => fs.writeFileSync(ledgerPath, JSON.stringify({ findings }));
  const args = (extra: Partial<Record<string, string>> = {}) => {
    const flags = { ledger: ledgerPath, pr: '6910', head: HEAD, ...extra };
    return Object.entries(flags).flatMap(([k, v]) => [`--${k}`, v as string]);
  };

  test('incident shape: an author-closed WARN with no recheck exits 1 and names the finding', async () => {
    writeLedger([finding()]);
    const r = await run(args());
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('check-review-independence: F-00001');
  });

  test('a head-matching recheck from a git-capable reviewer exits 0', async () => {
    writeLedger([finding({ recheck: [{ verdict: 'fixed', reviewer_agent: 'blackhole:reviewer', head: HEAD }] })]);
    const r = await run(args());
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('check-review-independence: ok');
  });

  test('rows of an unrelated PR are ignored', async () => {
    writeLedger([finding({ pr_ref: 1 })]);
    expect((await run(args())).exitCode).toBe(0);
  });

  test('a relative ledger path exits 2 with usage', async () => {
    const r = await run(args({ ledger: 'findings-ledger.json' }));
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('Usage:');
  });

  test('a missing flag or unknown flag exits 2', async () => {
    expect((await run(['--ledger', ledgerPath, '--pr', '6910'])).exitCode).toBe(2);
    expect((await run([...args(), '--bogus', 'x'])).exitCode).toBe(2);
  });

  test('an absent ledger exits 2, never 0', async () => {
    const r = await run(args({ ledger: path.join(dir, 'missing.json') }));
    expect(r.exitCode).toBe(2);
  });
});
