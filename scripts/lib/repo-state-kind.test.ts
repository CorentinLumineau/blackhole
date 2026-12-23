import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { checkStateWrite, detectStateKind } from './repo-state-kind.ts';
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
