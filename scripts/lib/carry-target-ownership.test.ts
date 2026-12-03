import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { targetOwnership } from './carry-target-ownership.ts';
import { runGit, withTempDir } from './test-fixtures.ts';

const DOC = 'documentation/plans/p.md';

const write = (root: string, rel: string, content: string): void => {
  fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), content);
};

const commit = (root: string, rel: string, content: string): void => {
  write(root, rel, content);
  runGit(root, ['add', '--', rel]);
  runGit(root, ['commit', '--quiet', '-m', `write ${rel}`]);
};

/** `main` holds DOC; HEAD is a `feat` branch cut from it. */
const withBranchRepo = (fn: (root: string) => void): void =>
  withTempDir('carry-ownership', (root) => {
    runGit(root, ['init', '--quiet']);
    runGit(root, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    runGit(root, ['config', 'user.email', 'campaign@example.invalid']);
    runGit(root, ['config', 'user.name', 'campaign']);
    commit(root, DOC, 'base\n');
    runGit(root, ['checkout', '--quiet', '-b', 'feat']);
    fn(root);
  });

describe('targetOwnership', () => {
  test('a doc unchanged since the merge-base is inherited', () => {
    withBranchRepo((root) => {
      expect(targetOwnership(root, DOC, 'main')).toBe('inherited');
    });
  });

  test('a doc added by a branch commit is pr-owned', () => {
    withBranchRepo((root) => {
      commit(root, 'documentation/plans/added.md', 'new\n');
      expect(targetOwnership(root, 'documentation/plans/added.md', 'main')).toBe('pr-owned');
    });
  });

  test('a doc modified by a branch commit is pr-owned', () => {
    withBranchRepo((root) => {
      commit(root, DOC, 'base\n\nextended\n');
      expect(targetOwnership(root, DOC, 'main')).toBe('pr-owned');
    });
  });

  test('a doc modified but uncommitted is pr-owned', () => {
    withBranchRepo((root) => {
      write(root, DOC, 'base\n\nextended\n');
      expect(targetOwnership(root, DOC, 'main')).toBe('pr-owned');
    });
  });

  test('an untracked new doc is pr-owned', () => {
    withBranchRepo((root) => {
      write(root, 'documentation/plans/untracked.md', 'new\n');
      expect(targetOwnership(root, 'documentation/plans/untracked.md', 'main')).toBe('pr-owned');
    });
  });

  test('a base change brought in by merging the base is inherited', () => {
    withBranchRepo((root) => {
      commit(root, 'other.md', 'branch work\n');
      runGit(root, ['checkout', '--quiet', 'main']);
      commit(root, DOC, 'base v2\n');
      runGit(root, ['checkout', '--quiet', 'feat']);
      runGit(root, ['merge', '--quiet', '--no-edit', 'main']);
      expect(targetOwnership(root, DOC, 'main')).toBe('inherited');
    });
  });

  test('an unresolvable base ref is unknown', () => {
    withBranchRepo((root) => {
      expect(targetOwnership(root, DOC, 'origin/no-such-branch')).toBe('unknown');
    });
  });

  test('a directory that is not a git repository is unknown', () => {
    withTempDir('carry-ownership-nogit', (root) => {
      write(root, DOC, 'base\n');
      expect(targetOwnership(root, DOC, 'main')).toBe('unknown');
    });
  });

  test('an inherited GIT_DIR naming another repository is unknown', () => {
    withBranchRepo((root) => {
      withBranchRepo((other) => {
        expect(targetOwnership(root, DOC, 'main', { ...process.env, GIT_DIR: path.join(other, '.git') })).toBe('unknown');
      });
    });
  });
});
