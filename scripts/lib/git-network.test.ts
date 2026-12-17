import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import {
  GIT_NETWORK_TIMEOUT_MS,
  gitExecGuard,
  gitFailureText,
  gitNoPromptEnv,
  gitSpawnGuard,
  gitSubcommand,
  isGitNetworkCommand,
} from './git-network.ts';
import { defaultGit as cleanupGit } from './merged-branch-cleanup.ts';
import { checkPlanBaseAncestry } from './plan-base.ts';
import { detectStateKind, trackedStateBehind } from './repo-state-kind.ts';
import { realGit } from './stack-merge.ts';
import { fetchStateTip } from './state-branch.ts';

describe('git-network helpers', () => {
  test('gitSubcommand skips global options with values', () => {
    expect(gitSubcommand(['fetch', 'origin'])).toBe('fetch');
    expect(gitSubcommand(['-C', '/repo', '-c', 'a=b', 'push', 'origin'])).toBe('push');
    expect(gitSubcommand(['--no-pager', 'ls-remote'])).toBe('ls-remote');
    expect(gitSubcommand([])).toBeNull();
  });

  test('isGitNetworkCommand flags only remote subcommands', () => {
    for (const sub of ['fetch', 'push', 'ls-remote', 'pull', 'clone']) expect(isGitNetworkCommand([sub])).toBe(true);
    for (const sub of ['rev-parse', 'log', 'merge-base', 'cat-file', 'remote']) expect(isGitNetworkCommand([sub])).toBe(false);
  });

  test('gitSpawnGuard sets GIT_TERMINAL_PROMPT=0 and a bounded timeout for network commands only', () => {
    const net = gitSpawnGuard(['fetch', 'origin'], { PATH: '/bin' });
    expect(net.env).toEqual({ PATH: '/bin', GIT_TERMINAL_PROMPT: '0' });
    expect(net.timeout).toBe(GIT_NETWORK_TIMEOUT_MS);
    expect(GIT_NETWORK_TIMEOUT_MS).toBeGreaterThan(0);

    const local = gitSpawnGuard(['rev-parse', 'HEAD'], { PATH: '/bin' });
    expect(local).toEqual({ env: { PATH: '/bin' } });
  });

  test('gitExecGuard guards remote git command strings and leaves local or non-git strings unguarded', () => {
    const lsRemote = gitExecGuard('git ls-remote --tags origin refs/tags/v1.0.0', { PATH: '/bin' });
    expect(lsRemote).toEqual({ env: { PATH: '/bin', GIT_TERMINAL_PROMPT: '0' }, timeout: GIT_NETWORK_TIMEOUT_MS });

    const pushWithGlobal = gitExecGuard('git -C "/my repo" push --atomic origin main v1.0.0', { PATH: '/bin' });
    expect(pushWithGlobal).toEqual({ env: { PATH: '/bin', GIT_TERMINAL_PROMPT: '0' }, timeout: GIT_NETWORK_TIMEOUT_MS });

    const local = gitExecGuard('git rev-parse --verify --quiet refs/tags/v1.0.0', { PATH: '/bin' });
    expect(local).toEqual({ env: { PATH: '/bin' } });

    const nonGit = gitExecGuard('bun run build', { PATH: '/bin' });
    expect(nonGit).toEqual({ env: { PATH: '/bin' } });
  });

  test('gitNoPromptEnv does not mutate its base', () => {
    const base = { A: '1' };
    expect(gitNoPromptEnv(base)).toEqual({ A: '1', GIT_TERMINAL_PROMPT: '0' });
    expect(base).toEqual({ A: '1' });
  });

  test('gitFailureText surfaces error.message when stderr is empty or null', () => {
    const err = Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' });
    expect(gitFailureText({ stderr: null, error: err })).toBe('spawnSync git ETIMEDOUT');
    expect(gitFailureText({ stderr: '', error: err })).toBe('spawnSync git ETIMEDOUT');
    expect(gitFailureText({ stderr: ' fatal: x \n', error: err })).toBe('fatal: x: spawnSync git ETIMEDOUT');
    expect(gitFailureText({ stderr: ' fatal: x \n' })).toBe('fatal: x');
    expect(gitFailureText({ stderr: null })).toBe('');
  });
});

describe('remote git call sites apply the guard', () => {
  let spy: ReturnType<typeof spyOn<typeof childProcess, 'spawnSync'>> | undefined;

  afterEach(() => {
    spy?.mockRestore();
    spy = undefined;
  });

  const timedOut = (): ReturnType<typeof childProcess.spawnSync> =>
    ({
      status: null,
      stdout: null,
      stderr: null,
      pid: 0,
      output: [],
      signal: 'SIGTERM',
      error: Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    }) as unknown as ReturnType<typeof childProcess.spawnSync>;

  const optsOf = (i = 0): { env: NodeJS.ProcessEnv; timeout?: number } =>
    spy!.mock.calls[i]?.[2] as unknown as { env: NodeJS.ProcessEnv; timeout?: number };

  test('merged-branch-cleanup defaultGit: ls-remote is guarded and a timeout reaches stderr', () => {
    spy = spyOn(childProcess, 'spawnSync').mockReturnValue(timedOut());
    const res = cleanupGit('/repo', ['ls-remote', '--heads', 'origin', 'refs/heads/x']);
    expect(optsOf().env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(optsOf().timeout).toBe(GIT_NETWORK_TIMEOUT_MS);
    expect(res.ok).toBe(false);
    expect(res.stderr).toContain('ETIMEDOUT');
  });

  test('merged-branch-cleanup defaultGit: a local command stays unguarded', () => {
    spy = spyOn(childProcess, 'spawnSync').mockReturnValue(timedOut());
    cleanupGit('/repo', ['branch', '--list']);
    expect(optsOf().timeout).toBeUndefined();
    expect(optsOf().env.GIT_TERMINAL_PROMPT).toBe(process.env.GIT_TERMINAL_PROMPT);
  });

  test('stack-merge realGit: push is guarded and a timeout reaches stderr', () => {
    spy = spyOn(childProcess, 'spawnSync').mockReturnValue(timedOut());
    const res = realGit('/repo', ['push', 'origin', `${'a'.repeat(40)}:refs/heads/claude/issue-1`]);
    expect(optsOf().env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(optsOf().timeout).toBe(GIT_NETWORK_TIMEOUT_MS);
    expect(res.ok).toBe(false);
    expect(res.stderr).toContain('ETIMEDOUT');
  });

  test('repo-state-kind: fetch is guarded and the timeout message is returned', () => {
    spy = spyOn(childProcess, 'spawnSync').mockReturnValue(timedOut());
    const res = trackedStateBehind('/repo', 'main');
    expect(optsOf().env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(optsOf().timeout).toBe(GIT_NETWORK_TIMEOUT_MS);
    expect(res).toEqual({ error: 'spawnSync git ETIMEDOUT' });
    detectStateKind('/repo');
    expect(optsOf(1).timeout).toBeUndefined();
  });

  test('state-branch fetchStateTip: GIT_TERMINAL_PROMPT=0, timeout, and the error message surfaces', () => {
    spy = spyOn(childProcess, 'spawnSync').mockReturnValue(timedOut());
    expect(() => fetchStateTip('/repo')).toThrow('ETIMEDOUT');
    expect(optsOf().env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(optsOf().env.LC_ALL).toBe('C');
    expect(optsOf().timeout).toBe(GIT_NETWORK_TIMEOUT_MS);
  });

  test('plan-base default runner: fetch failure reason carries the timeout message', () => {
    spy = spyOn(childProcess, 'spawnSync').mockImplementation(((_cmd: string, args: string[]) => {
      if (args.includes('fetch')) return timedOut();
      return { status: 0, stdout: 'ok\n', stderr: '', pid: 1, output: [], signal: null };
    }) as unknown as typeof childProcess.spawnSync);
    const res = checkPlanBaseAncestry({ repoRoot: '/repo', baseCommit: 'abc', targetBranch: 'main', fetch: true });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain('ETIMEDOUT');
    const fetchCall = spy.mock.calls.find((c) => (c[1] as string[]).includes('fetch'));
    expect((fetchCall?.[2] as { env: NodeJS.ProcessEnv; timeout?: number }).env.GIT_TERMINAL_PROMPT).toBe('0');
    expect((fetchCall?.[2] as { timeout?: number }).timeout).toBe(GIT_NETWORK_TIMEOUT_MS);
  });
});
