import { describe, expect, test } from 'bun:test';
import { findUnguardedRemoteGitSpawns, runChecks } from './git-network-guard.check.ts';

describe('findUnguardedRemoteGitSpawns', () => {
  test('passes a remote git spawn that takes its env and timeout from gitSpawnGuard', () => {
    const ok = [
      "const args = ['fetch', 'origin', 'main'];",
      "const r = spawnSync('git', ['fetch', 'origin', 'main'], { cwd, encoding: 'utf-8', ...gitSpawnGuard(args) });",
    ].join('\n');
    expect(findUnguardedRemoteGitSpawns(ok, 'fixture.ts')).toEqual([]);
  });

  test('passes an execSync remote git command guarded by gitExecGuard', () => {
    const ok = "execSync('git ls-remote origin', { encoding: 'utf-8', ...gitExecGuard('git ls-remote origin') });";
    expect(findUnguardedRemoteGitSpawns(ok, 'fixture.ts')).toEqual([]);
  });

  test('passes a spawn that sets GIT_TERMINAL_PROMPT=0 beside a timeout', () => {
    const ok = "spawnSync('git', ['push', 'origin', 'x'], { env: gitNoPromptEnv(), timeout: GIT_NETWORK_TIMEOUT_MS });";
    expect(findUnguardedRemoteGitSpawns(ok, 'fixture.ts')).toEqual([]);
  });

  test('flags an unguarded spawnSync remote git call', () => {
    const bad = ['const run = () => {', "  return spawnSync('git', ['push', 'origin', 'HEAD'], { encoding: 'utf-8' });", '};'].join('\n');
    expect(findUnguardedRemoteGitSpawns(bad, 'fixture.ts')).toEqual(['fixture.ts:2']);
  });

  test('flags an unguarded Bun.spawnSync remote git call, skipping global -C options', () => {
    const bad = "Bun.spawnSync({ cmd: ['git', '-C', dir, 'fetch', 'origin'], stdout: 'pipe' });";
    expect(findUnguardedRemoteGitSpawns(bad, 'fixture.ts')).toEqual(['fixture.ts:1']);
  });

  test('flags an unguarded execSync remote git command string', () => {
    const bad = "execSync(`git -C ${dir} pull --ff-only`, { stdio: 'pipe' });";
    expect(findUnguardedRemoteGitSpawns(bad, 'fixture.ts')).toEqual(['fixture.ts:1']);
  });

  test('flags a timeout without GIT_TERMINAL_PROMPT=0 and a prompt guard without a timeout', () => {
    const noPrompt = "spawnSync('git', ['clone', url], { timeout: 1000 });";
    const noTimeout = "spawnSync('git', ['clone', url], { env: gitNoPromptEnv() });";
    expect(findUnguardedRemoteGitSpawns(noPrompt, 'fixture.ts')).toEqual(['fixture.ts:1']);
    expect(findUnguardedRemoteGitSpawns(noTimeout, 'fixture.ts')).toEqual(['fixture.ts:1']);
  });

  test('flags a generic cmd wrapper that a network git argv is passed through', () => {
    const bad = [
      'const sh = (cmd: string[], cwd?: string) => {',
      "  const r = Bun.spawnSync({ cmd, cwd, stdout: 'pipe', stderr: 'pipe' });",
      '  return r.stdout.toString();',
      '};',
      "sh(['git', '-C', repoDir, 'push', 'origin', 'HEAD:main']);",
    ].join('\n');
    expect(findUnguardedRemoteGitSpawns(bad, 'fixture.ts')).toEqual(['fixture.ts:2']);
  });

  test('flags a variable-argv git wrapper in a file that passes it a network subcommand', () => {
    const bad = [
      "const git = (cwd: string, args: string[]) => spawnSync('git', args, { cwd });",
      "git(repo, ['fetch', '--quiet', 'origin', 'main']);",
    ].join('\n');
    expect(findUnguardedRemoteGitSpawns(bad, 'fixture.ts')).toEqual(['fixture.ts:1']);
  });

  test('passes local-only git calls and a variable-argv wrapper in a file with no network argv', () => {
    const ok = [
      "spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd });",
      "spawnSync('git', ['-C', dir, 'status', '--porcelain']);",
      "execSync('git log -1', { encoding: 'utf-8' });",
      "const git = (args: string[]) => spawnSync('git', args, { cwd });",
    ].join('\n');
    expect(findUnguardedRemoteGitSpawns(ok, 'fixture.ts')).toEqual([]);
  });

  test('ignores non-git spawns and a spawn marked local-only', () => {
    const ok = [
      "spawnSync('gh', ['push-thing']);",
      "// git-network-guard: local-only (bare repo under the temp dir)",
      "spawnSync('git', ['push', 'origin', 'main'], { cwd: sandbox });",
    ].join('\n');
    expect(findUnguardedRemoteGitSpawns(ok, 'fixture.ts')).toEqual([]);
  });

  test('is not fooled by parentheses and quotes inside the argv', () => {
    const bad = "spawnSync('git', ['push', 'origin', `${sha}:refs/heads/(x)`, \"--\"], { encoding: 'utf-8' });";
    expect(findUnguardedRemoteGitSpawns(bad, 'fixture.ts')).toEqual(['fixture.ts:1']);
  });

  test('handles block comments, regex literals, and nested template quotes inside the spawn call', () => {
    const blockComment = [
      "spawnSync('git', [/* ) ' \" */ 'push', 'origin', 'HEAD'], { encoding: 'utf-8' });",
    ].join('\n');
    expect(findUnguardedRemoteGitSpawns(blockComment, 'fixture.ts')).toEqual(['fixture.ts:1']);

    const regexLiteral = [
      "spawnSync('git', ['push', 'origin', ref.replace(/['\")\\]]/g, '')], { encoding: 'utf-8' });",
    ].join('\n');
    expect(findUnguardedRemoteGitSpawns(regexLiteral, 'fixture.ts')).toEqual(['fixture.ts:1']);

    const nestedTemplate = [
      "spawnSync('git', ['push', 'origin', `${map[\"a)b\"]}`], { encoding: 'utf-8' });",
    ].join('\n');
    expect(findUnguardedRemoteGitSpawns(nestedTemplate, 'fixture.ts')).toEqual(['fixture.ts:1']);
  });

  test('does not let a block-comment guard hide an unguarded call, and ignores commented-out calls', () => {
    const fakeGuard = "spawnSync('git', ['push', 'origin', 'HEAD'], { /* gitSpawnGuard */ encoding: 'utf-8' });";
    expect(findUnguardedRemoteGitSpawns(fakeGuard, 'fixture.ts')).toEqual(['fixture.ts:1']);

    const commentedCall = [
      "// spawnSync('git', ['push', 'origin', 'HEAD'], { encoding: 'utf-8' });",
      "/* Bun.spawnSync({ cmd: ['git', 'fetch', 'origin'] }); */",
    ].join('\n');
    expect(findUnguardedRemoteGitSpawns(commentedCall, 'fixture.ts')).toEqual([]);
  });

  test('still recognizes a real guard after a block comment or regex with unmatched quote/paren', () => {
    const guarded = [
      "spawnSync('git', ['push', /* ) ' */ 'origin', ref.replace(/['\")]/g, '')], { ...gitSpawnGuard(args) });",
    ].join('\n');
    expect(findUnguardedRemoteGitSpawns(guarded, 'fixture.ts')).toEqual([]);
  });

  test('flags interpolated git flag options before a remote subcommand and accepts quoted env guard keys', () => {
    const bad = "execSync(`git --git-dir=${dir} fetch origin`, { stdio: 'pipe' });";
    expect(findUnguardedRemoteGitSpawns(bad, 'fixture.ts')).toEqual(['fixture.ts:1']);

    const quotedGuard = "spawnSync('git', ['push', 'origin', 'x'], { env: { 'GIT_TERMINAL_PROMPT': '0' }, timeout: 5000 });";
    expect(findUnguardedRemoteGitSpawns(quotedGuard, 'fixture.ts')).toEqual([]);
  });
});

describe('runChecks', () => {
  test('the repository has no unguarded remote git spawn under scripts/', () => {
    expect(runChecks()).toEqual([{ id: 'V-GITNET-01', ok: true }]);
  });
});
