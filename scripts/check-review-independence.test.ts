import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { runGit, withTempGitRepo } from './lib/test-fixtures.ts';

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

describe('check-review-independence after review-artifact promotion (#2903)', () => {
  const commit = (repo: string, file: string): string => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), `${file}\n`, { flag: 'a' });
    runGit(repo, ['add', '-A']);
    runGit(repo, ['commit', '--quiet', '-m', file]);
    return Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: repo }).stdout.toString().trim();
  };

  const check = (repo: string, reviewed: string, head: string) => {
    const ledger = path.join(repo, '.git', 'findings-ledger.json');
    const recheck = [{ verdict: 'fixed', reviewer_agent: 'blackhole:reviewer', head: reviewed }];
    fs.writeFileSync(ledger, JSON.stringify({ findings: [finding({ recheck })] }));
    return run(['--ledger', ledger, '--pr', '6910', '--head', head, '--reviewed-head', reviewed, '--repo-root', repo]);
  };

  const withReviewed = (fn: (repo: string, reviewed: string) => Promise<void>) =>
    withTempGitRepo('review-independence-promotion', (repo) => fn(repo, commit(repo, 'src/a.ts')));

  test('a promotion commit between recheck and merge exits 0', () =>
    withReviewed(async (repo, reviewed) => {
      commit(repo, 'documentation/reviews/review-x.md');
      const r = await check(repo, reviewed, commit(repo, 'documentation/INDEX.md'));
      expect(r.stderr).toBe('');
      expect(r.exitCode).toBe(0);
    }));

  test('a code commit after the recheck exits 1 and names the path', () =>
    withReviewed(async (repo, reviewed) => {
      commit(repo, 'documentation/reviews/review-x.md');
      const r = await check(repo, reviewed, commit(repo, 'src/a.ts'));
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('src/a.ts');
    }));

  test('code renamed under documentation/ exits 1', () =>
    withReviewed(async (repo, reviewed) => {
      fs.mkdirSync(path.join(repo, 'documentation'), { recursive: true });
      runGit(repo, ['mv', 'src/a.ts', 'documentation/a.ts']);
      const r = await check(repo, reviewed, commit(repo, 'documentation/INDEX.md'));
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('src/a.ts');
    }));

  const git = (repo: string, ...a: string[]) => runGit(repo, a);
  const headOf = (repo: string) => Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: repo }).stdout.toString().trim();
  const stage = (repo: string, mode: string, object: string, file: string): string => {
    git(repo, 'update-index', '--add', '--cacheinfo', `${mode},${object},${file}`);
    git(repo, 'commit', '--quiet', '-m', file);
    return headOf(repo);
  };

  test('a submodule bump hidden by ignore=all exits 1', () =>
    withTempGitRepo('review-independence-submodule', async (repo) => {
      const first = commit(repo, 'src/a.ts');
      fs.writeFileSync(path.join(repo, '.gitmodules'), '[submodule "dep"]\n\tpath = dep\n\turl = ./dep\n\tignore = all\n');
      git(repo, 'add', '.gitmodules');
      const reviewed = stage(repo, '160000', first, 'dep');
      const r = await check(repo, reviewed, stage(repo, '160000', reviewed, 'dep'));
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('dep');
    }));

  for (const [name, mode, file] of [
    ['a gitlink under documentation/', '160000', 'documentation/dep'],
    ['a symlink under documentation/', '120000', 'documentation/link.md'],
    ['an executable under documentation/', '100755', 'documentation/run.sh'],
    ['a path with a backslash', '100644', 'documentation\\a.md'],
  ] as const) {
    test(`${name} exits 1`, () =>
      withReviewed(async (repo, reviewed) => {
        const blob = Bun.spawnSync(['git', 'rev-parse', 'HEAD:src/a.ts'], { cwd: repo }).stdout.toString().trim();
        const r = await check(repo, reviewed, stage(repo, mode, mode === '160000' ? reviewed : blob, file));
        expect(r.exitCode).toBe(1);
        expect(r.stderr).toContain(file);
      }));
  }

  test('a deleted document after the recheck exits 0', () =>
    withReviewed(async (repo) => {
      const reviewed = commit(repo, 'documentation/old.md');
      git(repo, 'rm', '--quiet', 'documentation/old.md');
      git(repo, 'commit', '--quiet', '-m', 'drop');
      expect((await check(repo, reviewed, headOf(repo))).exitCode).toBe(0);
    }));

  test('a head that does not descend from the reviewed head exits 1', () =>
    withReviewed(async (repo, reviewed) => {
      runGit(repo, ['commit', '--quiet', '--amend', '-m', 'rewritten']);
      const r = await check(repo, reviewed, commit(repo, 'documentation/INDEX.md'));
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('not an ancestor');
    }));

  test('--reviewed-head without --repo-root, or an abbreviated SHA, exits 2', () =>
    withReviewed(async (repo, reviewed) => {
      const base = ['--ledger', path.join(repo, 'l.json'), '--pr', '6910', '--head', reviewed];
      expect((await run([...base, '--reviewed-head', reviewed])).exitCode).toBe(2);
      expect((await run([...base, '--reviewed-head', 'abc1234', '--repo-root', repo])).exitCode).toBe(2);
    }));
});
