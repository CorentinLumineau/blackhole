import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { supportsSymlinks, withTempDir } from './test-fixtures.ts';
import {
  PROTECTED_CARRY_PREFIXES,
  checkCarryPathAccess,
  isProtectedCarryPath,
  isWithinRoot,
  realPathRefusal,
  realTargetRelative,
  resolveExistingAncestor,
} from './carry-staged-artifacts.path-guard.ts';
import * as carryStagedArtifacts from './carry-staged-artifacts.ts';

describe('carry-path-guard re-export identity from carry-staged-artifacts', () => {
  test('isWithinRoot is re-exported with identical reference identity', () => {
    expect(carryStagedArtifacts.isWithinRoot).toBe(isWithinRoot);
  });
});

describe('resolveExistingAncestor & isWithinRoot', () => {
  test('resolves an existing path and walks up for not-yet-existing nested targets', () => {
    withTempDir('carry-path-guard-ancestor', (dir) => {
      const realDir = fs.realpathSync(dir);
      expect(resolveExistingAncestor(dir)).toBe(realDir);
      expect(resolveExistingAncestor(path.join(dir, 'a', 'b', 'new.md'))).toBe(realDir);
    });
  });

  test('admits exact root and nested paths, refuses traversal and sibling prefix collisions', () => {
    withTempDir('carry-path-guard-within', (dir) => {
      const repoRoot = path.join(dir, 'repo');
      const sibling = path.join(dir, 'repo-evil');
      fs.mkdirSync(repoRoot);
      fs.mkdirSync(sibling);

      expect(isWithinRoot(repoRoot, repoRoot)).toBe(true);
      expect(isWithinRoot(path.join(repoRoot, 'documentation/plans/x.md'), repoRoot)).toBe(true);
      expect(isWithinRoot(path.join(repoRoot, '../escape.md'), repoRoot)).toBe(false);
      expect(isWithinRoot(path.join(sibling, 'documentation/x.md'), repoRoot)).toBe(false);
    });
  });

  test.skipIf(!supportsSymlinks())('resolves symlinked ancestors and refuses symlinks escaping root', () => {
    withTempDir('carry-path-guard-symlink-root', (dir) => {
      const repoRoot = path.join(dir, 'repo');
      const outside = path.join(dir, 'outside');
      const repoLink = path.join(dir, 'repo-link');
      fs.mkdirSync(repoRoot);
      fs.mkdirSync(outside);
      fs.symlinkSync(repoRoot, repoLink);
      fs.symlinkSync(outside, path.join(repoRoot, 'escape-dir'));

      expect(isWithinRoot(path.join(repoLink, 'documentation/x.md'), repoRoot)).toBe(true);
      expect(isWithinRoot(path.join(repoRoot, 'escape-dir/x.md'), repoRoot)).toBe(false);
    });
  });
});

describe('isProtectedCarryPath', () => {
  test('protects exact matches and subtrees of every protected prefix', () => {
    for (const prefix of PROTECTED_CARRY_PREFIXES) {
      expect(isProtectedCarryPath(prefix)).toBe(true);
      expect(isProtectedCarryPath(`${prefix}/nested/file.md`)).toBe(true);
    }
  });

  test('does not false-positive on sibling names or nested documentation paths', () => {
    expect(isProtectedCarryPath('.gitignore')).toBe(false);
    expect(isProtectedCarryPath('package.json.bak')).toBe(false);
    expect(isProtectedCarryPath('hooks-docs/readme.md')).toBe(false);
    expect(isProtectedCarryPath('documentation/hooks/guide.md')).toBe(false);
    expect(isProtectedCarryPath('ARCHITECTURE.md')).toBe(false);
  });
});

describe('realTargetRelative & realPathRefusal', () => {
  const withRepo = (fn: (repoRoot: string) => void): void =>
    withTempDir('carry-path-guard-real', (dir) => {
      const repoRoot = path.join(dir, 'repo');
      for (const d of ['.git', '.github/workflows', 'hooks', 'pkg']) {
        fs.mkdirSync(path.join(repoRoot, d), { recursive: true });
      }
      fs.writeFileSync(path.join(repoRoot, 'package.json'), '{"name":"keep"}\n');
      fn(repoRoot);
    });

  test('returns posix relative paths for plain targets and admits allowlisted non-protected targets', () => {
    withRepo((repoRoot) => {
      const targetAbs = path.join(repoRoot, 'documentation/plans/new-plan.md');
      expect(realTargetRelative(targetAbs, repoRoot)).toBe('documentation/plans/new-plan.md');
      expect(realPathRefusal(targetAbs, 'documentation/plans/new-plan.md', repoRoot, undefined)).toBeNull();

      const pkgTargetAbs = path.join(repoRoot, 'pkg/documentation/spec.md');
      expect(realPathRefusal(pkgTargetAbs, 'pkg/documentation/spec.md', repoRoot, 'pkg')).toBeNull();
    });
  });

  test('refuses protected hooks tree even when --package-root is hooks', () => {
    withRepo((repoRoot) => {
      const targetAbs = path.join(repoRoot, 'hooks/documentation/x.md');
      const refusal = realPathRefusal(targetAbs, 'hooks/documentation/x.md', repoRoot, 'hooks');
      expect(refusal).not.toBeNull();
      expect(refusal).toContain('protected or non-allowlisted');
    });
  });

  test.skipIf(!supportsSymlinks())('detects symlinked directory redirecting into .github and dangling symlinks', () => {
    withRepo((repoRoot) => {
      fs.symlinkSync(path.join(repoRoot, '.github'), path.join(repoRoot, 'documentation'));
      const redirected = path.join(repoRoot, 'documentation/workflows/evil.yml');
      expect(realTargetRelative(redirected, repoRoot)).toBe('.github/workflows/evil.yml');
      const refusal = realPathRefusal(redirected, 'documentation/workflows/evil.yml', repoRoot, undefined);
      expect(refusal).toContain('resolves through a symlink outside the carry allowlist');
      expect(refusal).toContain('.github/workflows/evil.yml');
    });
  });

  test.skipIf(!supportsSymlinks())('returns null from realTargetRelative and refuses on dangling symlink file or dir', () => {
    withRepo((repoRoot) => {
      fs.mkdirSync(path.join(repoRoot, 'documentation'));
      fs.symlinkSync('../.github/workflows/missing.yml', path.join(repoRoot, 'documentation/dangling-file.md'));
      fs.symlinkSync('../.github/workflows/missing-dir', path.join(repoRoot, 'documentation/dangling-dir'));

      expect(realTargetRelative(path.join(repoRoot, 'documentation/dangling-file.md'), repoRoot)).toBeNull();
      expect(realTargetRelative(path.join(repoRoot, 'documentation/dangling-dir/a/b.md'), repoRoot)).toBeNull();

      expect(
        realPathRefusal(path.join(repoRoot, 'documentation/dangling-file.md'), 'documentation/dangling-file.md', repoRoot, undefined),
      ).toContain('cannot be resolved');
      expect(
        realPathRefusal(path.join(repoRoot, 'documentation/dangling-dir/a/b.md'), 'documentation/dangling-dir/a/b.md', repoRoot, undefined),
      ).toContain('cannot be resolved');
    });
  });
});

describe('checkCarryPathAccess', () => {
  test('enforces stagingRoot, repoRoot, allowlist, and protected-tree gates in order', () => {
    withTempDir('carry-path-guard-access', (dir) => {
      const stagingRoot = path.join(dir, 'staging');
      const repoRoot = path.join(dir, 'repo');
      fs.mkdirSync(stagingRoot);
      fs.mkdirSync(repoRoot);

      const stagedOk = '.blackhole/staged/1/plan.md';
      const targetOk = 'documentation/plans/plan.md';

      expect(
        checkCarryPathAccess(
          path.join(stagingRoot, '../outside.md'),
          path.join(repoRoot, targetOk),
          { staged_path: '../outside.md', target_path: targetOk },
          { stagingRoot, repoRoot },
        ),
      ).toContain('resolves outside stagingRoot');

      expect(
        checkCarryPathAccess(
          path.join(stagingRoot, stagedOk),
          path.join(repoRoot, '../outside.md'),
          { staged_path: stagedOk, target_path: '../outside.md' },
          { stagingRoot, repoRoot },
        ),
      ).toContain('resolves outside repoRoot');

      expect(
        checkCarryPathAccess(
          path.join(stagingRoot, stagedOk),
          path.join(repoRoot, 'package.json'),
          { staged_path: stagedOk, target_path: 'package.json' },
          { stagingRoot, repoRoot },
        ),
      ).toContain('is outside the carry allowlist');

      expect(
        checkCarryPathAccess(
          path.join(stagingRoot, stagedOk),
          path.join(repoRoot, 'hooks/documentation/p.md'),
          { staged_path: stagedOk, target_path: 'hooks/documentation/p.md' },
          { stagingRoot, repoRoot, packageRoot: 'hooks' },
        ),
      ).toContain('protected or non-allowlisted');

      expect(
        checkCarryPathAccess(
          path.join(stagingRoot, stagedOk),
          path.join(repoRoot, targetOk),
          { staged_path: stagedOk, target_path: targetOk },
          { stagingRoot, repoRoot },
        ),
      ).toBeNull();
    });
  });
});
