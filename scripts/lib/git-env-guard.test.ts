import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { inheritedGitEnvConflict } from './git-env-guard';
import { runGit } from './test-fixtures';

const makeRepo = (): string => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-env-guard-')));
  runGit(dir, ['init', '--quiet']);
  return dir;
};

const cleanEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
  return { ...env, ...extra };
};

describe('inheritedGitEnvConflict', () => {
  test('no variable set returns null without spawning git', () => {
    let calls = 0;
    const counting = ((...args: Parameters<typeof spawnSync>) => {
      calls++;
      return spawnSync(...args);
    }) as typeof spawnSync;
    expect(inheritedGitEnvConflict(makeRepo(), cleanEnv({}), counting)).toBeNull();
    expect(calls).toBe(0);
  });

  test('GIT_DIR pointing at another repo is a conflict naming that repo', () => {
    const a = makeRepo();
    const b = makeRepo();
    const conflict = inheritedGitEnvConflict(a, cleanEnv({ GIT_DIR: path.join(b, '.git') }));
    expect(conflict).not.toBeNull();
    expect(conflict?.vars).toEqual(['GIT_DIR']);
    expect(conflict?.inherited?.gitDir).toBe(path.join(b, '.git'));
    expect(conflict?.expected.gitDir).toBe(path.join(a, '.git'));
    expect(conflict?.expected.toplevel).toBe(a);
  });

  test('GIT_DIR and GIT_WORK_TREE naming the same repo agree', () => {
    const a = makeRepo();
    expect(
      inheritedGitEnvConflict(a, cleanEnv({ GIT_DIR: path.join(a, '.git'), GIT_WORK_TREE: a })),
    ).toBeNull();
  });

  test('GIT_WORK_TREE pointing at another tree is a conflict', () => {
    const a = makeRepo();
    const b = makeRepo();
    const conflict = inheritedGitEnvConflict(a, cleanEnv({ GIT_DIR: path.join(a, '.git'), GIT_WORK_TREE: b }));
    expect(conflict?.vars).toEqual(['GIT_DIR', 'GIT_WORK_TREE']);
    expect(conflict?.inherited?.toplevel).toBe(b);
  });

  test('GIT_INDEX_FILE outside the repo git dir is a conflict', () => {
    const a = makeRepo();
    const elsewhere = path.join(fs.realpathSync(os.tmpdir()), `git-env-guard-index-${process.pid}`);
    const conflict = inheritedGitEnvConflict(a, cleanEnv({ GIT_INDEX_FILE: elsewhere }));
    expect(conflict?.vars).toEqual(['GIT_INDEX_FILE']);
    expect(conflict?.inherited?.index).toBe(elsewhere);
  });

  test('an empty-string variable counts as unset', () => {
    expect(inheritedGitEnvConflict(makeRepo(), cleanEnv({ GIT_DIR: '' }))).toBeNull();
  });

  test('a symlinked path to the same repo agrees', () => {
    const a = makeRepo();
    const link = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-env-link-'))), 'repo');
    fs.symlinkSync(a, link);
    expect(inheritedGitEnvConflict(a, cleanEnv({ GIT_DIR: path.join(link, '.git') }))).toBeNull();
  });

  test('a variable pointing at a missing repo fails closed', () => {
    const a = makeRepo();
    const conflict = inheritedGitEnvConflict(a, cleanEnv({ GIT_DIR: path.join(a, 'no-such-git-dir') }));
    expect(conflict?.vars).toEqual(['GIT_DIR']);
    expect(conflict?.inherited).toBeNull();
  });

  test('a directory that is not a git repo adds no conflict', () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'git-env-plain-'));
    expect(inheritedGitEnvConflict(plain, cleanEnv({ GIT_DIR: path.join(plain, 'x') }))).toBeNull();
  });
});
