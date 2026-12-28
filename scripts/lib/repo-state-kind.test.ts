import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { checkStateWrite, detectStateKind, ensureStateIgnored } from './repo-state-kind.ts';
import { runGit, withTempDir } from './test-fixtures.ts';

const put = (repo: string, rel: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), content);
};

const commitAll = (repo: string, message: string) => {
  runGit(repo, ['add', '-A']);
  runGit(repo, ['commit', '--quiet', '-m', message]);
};

/** A bare remote seeded with one commit on main; `clone(name)` gives a fresh checkout of it. */
const withRemote = (seed: Record<string, string>, fn: (clone: (name: string) => string, remote: string) => void) =>
  withTempDir('repo-state-kind-', (dir) => {
    const remote = path.join(dir, 'remote.git');
    runGit(dir, ['init', '--quiet', '--bare', '-b', 'main', remote]);
    const clone = (name: string) => {
      const repo = path.join(dir, name);
      runGit(dir, ['clone', '--quiet', remote, repo]);
      runGit(repo, ['config', 'user.email', 't@example.com']);
      runGit(repo, ['config', 'user.name', 'T']);
      return repo;
    };
    const first = clone('seed');
    for (const [rel, content] of Object.entries(seed)) put(first, rel, content);
    commitAll(first, 'init');
    runGit(first, ['push', '--quiet', 'origin', 'main']);
    fn(clone, remote);
  });

const TRACKED = { 'README.md': 'x\n', '.blackhole/queue.json': '{"v":1}\n' };

describe('repo state kind', () => {
  test('a repo with gitignored state and no remote is local and never fetched', () => {
    withTempDir('repo-state-kind-local-', (dir) => {
      runGit(dir, ['init', '--quiet', '-b', 'main']);
      put(dir, '.gitignore', '.blackhole/\n');
      put(dir, '.blackhole/queue.json', '{}');
      expect(detectStateKind(dir)).toBe('local');
      expect(checkStateWrite({ repo: 'o/r', path: dir, targetBranch: 'main' })).toEqual({ ok: true, kind: 'local' });
    });
  });

  test('a repo committing only .blackhole/status-artifact.json is local and never fetched (#3627)', () => {
    withRemote({ 'README.md': 'x\n', '.blackhole/status-artifact.json': '{"v":1}\n' }, (clone, remote) => {
      const a = clone('a');
      const b = clone('b');
      put(b, '.blackhole/status-artifact.json', '{"v":2}\n');
      commitAll(b, 'update status artifact');
      runGit(b, ['push', '--quiet', 'origin', 'main']);
      expect(detectStateKind(a)).toBe('local');
      expect(checkStateWrite({ repo: 'o/r', path: a, targetBranch: 'main' })).toEqual({ ok: true, kind: 'local' });
      // Even with an unreachable remote, checkStateWrite does not fetch because the repo is local.
      fs.renameSync(remote, `${remote}.gone`);
      expect(checkStateWrite({ repo: 'o/r', path: a, targetBranch: 'main' })).toEqual({ ok: true, kind: 'local' });
    });
  });

  test('a tracked repo level with origin is writable', () => {
    withRemote(TRACKED, (clone) => {
      const a = clone('a');
      expect(detectStateKind(a)).toBe('tracked');
      expect(checkStateWrite({ repo: 'o/r', path: a, targetBranch: 'main' })).toEqual({ ok: true, kind: 'tracked' });
    });
  });

  test('a tracked repo behind origin on .blackhole is refused, naming repo and branch', () => {
    withRemote(TRACKED, (clone) => {
      const a = clone('a');
      const b = clone('b');
      put(b, '.blackhole/queue.json', '{"v":2}\n');
      commitAll(b, 'state');
      runGit(b, ['push', '--quiet', 'origin', 'main']);
      const result = checkStateWrite({ repo: 'o/r', path: a, targetBranch: 'main' });
      expect(result).toEqual({
        ok: false,
        kind: 'tracked',
        reason: 'behind',
        behind: 1,
        message:
          `Refusing to write tracked .blackhole state in o/r: it is 1 commit(s) behind origin/main. ` +
          `Run bun run "${path.resolve(import.meta.dir, '..', 'repo-state-guard.ts')}" fast-forward --target-branch main --remote origin in ${a}, then retry.`,
      });
      // A diverged branch cannot be fast-forwarded.
      put(a, 'own.txt', 'x\n');
      commitAll(a, 'local commit');
      const diverged = checkStateWrite({ repo: 'o/r', path: a, targetBranch: 'main' });
      expect(!diverged.ok && diverged.message).toContain(`Run git pull --rebase origin main in ${a}, then retry.`);
    });
  });

  test('origin commits that touch only other paths do not refuse', () => {
    withRemote(TRACKED, (clone) => {
      const a = clone('a');
      const b = clone('b');
      put(b, 'src/x.ts', 'export {};\n');
      commitAll(b, 'code');
      runGit(b, ['push', '--quiet', 'origin', 'main']);
      expect(checkStateWrite({ repo: 'o/r', path: a, targetBranch: 'main' })).toEqual({ ok: true, kind: 'tracked' });
    });
  });

  test('an uncommitted edit to tracked state does not count as behind', () => {
    withRemote(TRACKED, (clone) => {
      const a = clone('a');
      put(a, '.blackhole/queue.json', '{"v":99}\n');
      expect(checkStateWrite({ repo: 'o/r', path: a, targetBranch: 'main' })).toEqual({ ok: true, kind: 'tracked' });
    });
  });

  test('a declared kind wins over detection', () => {
    withRemote(TRACKED, (clone) => {
      const a = clone('a');
      const b = clone('b');
      put(b, '.blackhole/queue.json', '{"v":2}\n');
      commitAll(b, 'state');
      runGit(b, ['push', '--quiet', 'origin', 'main']);
      // Declared local skips the check even though the repo tracks (and is behind on) its state.
      expect(checkStateWrite({ repo: 'o/r', path: a, targetBranch: 'main', kind: 'local' })).toEqual({ ok: true, kind: 'local' });
    });
    withRemote({ 'README.md': 'x\n' }, (clone) => {
      const a = clone('a');
      const b = clone('b');
      put(b, '.blackhole/queue.json', '{}\n');
      commitAll(b, 'state');
      runGit(b, ['push', '--quiet', 'origin', 'main']);
      // Declared tracked on a repo with no tracked files is still checked.
      expect(detectStateKind(a)).toBe('local');
      const result = checkStateWrite({ repo: 'o/r', path: a, targetBranch: 'main', kind: 'tracked' });
      expect(result).toMatchObject({ ok: false, kind: 'tracked', reason: 'behind', behind: 1 });
    });
  });

  test('an unreachable remote on a tracked repo fails closed', () => {
    withRemote(TRACKED, (clone, remote) => {
      const a = clone('a');
      fs.renameSync(remote, `${remote}.gone`);
      const result = checkStateWrite({ repo: 'o/r', path: a, targetBranch: 'main' });
      expect(result).toMatchObject({ ok: false, kind: 'tracked', reason: 'fetch_failed', behind: null });
      if (result.ok) throw new Error('unreachable');
      expect(result.message).toStartWith(
        'Refusing to write tracked .blackhole state in o/r: cannot verify it against origin/main (',
      );
      expect(result.message).toEndWith(').');
    });
  });

  test('a branch or remote starting with a dash is refused, never passed to git as an option', () => {
    withRemote(TRACKED, (clone) => {
      const a = clone('a');
      for (const args of [{ targetBranch: '--upload-pack=touch pwned' }, { targetBranch: 'main', remote: '-oFoo' }]) {
        const result = checkStateWrite({ repo: 'o/r', path: a, ...args });
        expect(result).toMatchObject({ ok: false, reason: 'fetch_failed' });
        expect(result.ok ? '' : result.message).toContain('invalid remote or branch name');
      }
    });
  });
});

describe('the info/exclude rule once state is tracked (#2955)', () => {
  const OTHER = '# mine\r\nbuild/\n\u00e9\n';
  const withRepo = (fn: (repo: string, exclude: () => string, dir: string) => void) =>
    withTempDir('repo-state-exclude-', (dir) => {
      const repo = path.join(dir, 'repo');
      runGit(dir, ['init', '--quiet', '-b', 'main', repo]);
      runGit(repo, ['config', 'user.email', 't@example.com']);
      runGit(repo, ['config', 'user.name', 'T']);
      put(repo, '.git/info/exclude', OTHER);
      put(repo, 'README.md', 'x\n');
      commitAll(repo, 'init');
      put(repo, '.blackhole/queue.json', '{}');
      fn(repo, () => fs.readFileSync(path.join(repo, '.git/info/exclude'), 'utf-8'), dir);
    });
  const track = (repo: string, file: string) => runGit(repo, ['add', '-f', file]);

  test('is removed, leaving every other line byte for byte', () => {
    withRepo((repo, exclude) => {
      ensureStateIgnored(repo);
      fs.appendFileSync(path.join(repo, '.git/info/exclude'), '.blackhole/*.log\n');
      track(repo, '.blackhole/queue.json');
      expect(ensureStateIgnored(repo)).toBeNull();
      expect(exclude()).toBe(`${OTHER}.blackhole/*.log\n`);
    });
  });

  test('stays when only the status artifact is committed', () => {
    withRepo((repo, exclude) => {
      ensureStateIgnored(repo);
      put(repo, '.blackhole/status-artifact.json', '{}');
      track(repo, '.blackhole/status-artifact.json');
      ensureStateIgnored(repo);
      expect(exclude()).toBe(`${OTHER}.blackhole/*\n`);
    });
  });

  test('is added when only the status artifact is tracked (#3627)', () => {
    withRepo((repo, exclude) => {
      put(repo, '.blackhole/status-artifact.json', '{}');
      track(repo, '.blackhole/status-artifact.json');
      runGit(repo, ['commit', '--quiet', '-m', 'status artifact']);
      expect(detectStateKind(repo)).toBe('local');
      expect(ensureStateIgnored(repo)).toBe(path.join(repo, '.git', 'info', 'exclude'));
      expect(exclude()).toBe(`${OTHER}.blackhole/*\n`);
    });
  });

  test('is not added from a linked worktree while another checkout tracks the state', () => {
    withRepo((repo, exclude, dir) => {
      const linked = path.join(dir, 'linked');
      runGit(repo, ['worktree', 'add', '--quiet', '-b', 'other', linked]);
      track(repo, '.blackhole/queue.json');
      commitAll(repo, 'state');
      expect(detectStateKind(linked)).toBe('local');
      expect(ensureStateIgnored(linked)).toBeNull();
      expect(exclude()).toBe(OTHER);
    });
  });
});
