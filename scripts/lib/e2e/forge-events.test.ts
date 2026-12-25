import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { originHeadSha, originMerge } from '../../e2e-forge.ts';
import { withTempGitRepo } from '../test-fixtures.ts';
import type { ForgeContext } from './fake-forge.ts';
import { FORGE_EVENT_HANDLERS, runForgeEvent, type ForgeEventKind, type ForgeEventScenario } from './forge-events.ts';
import { BARE_ORIGIN, createBareOrigin, createSeedCommit, runGitCommit, sandboxGitEnv } from './sandbox-git.ts';

const seedForgeState = (repo = 'acme/widgets') => ({
  repo,
  issues: [
    { number: 11, title: 'First issue', body: 'Body 11', labels: ['enhancement'] },
    { number: 12, title: 'Second issue', body: 'Body 12', labels: ['enhancement'] },
  ],
  prs: [],
});

const readWrites = (logPath: string): Array<Record<string, unknown>> =>
  fs.existsSync(logPath)
    ? fs
        .readFileSync(logPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    : [];

const withForgeSandbox = async (
  scenario: ForgeEventScenario,
  fn: (env: { repoPath: string; statePath: string; logPath: string; ctx: ForgeContext }) => void | Promise<void>,
) => {
  await withTempGitRepo('forge-events-', async (repoPath) => {
    const stateDir = fs.mkdtempSync(path.join(path.dirname(repoPath), 'forge-events-state-'));
    try {
      const statePath = path.join(stateDir, 'forge.json');
      const logPath = path.join(stateDir, 'forge-writes.jsonl');
      fs.writeFileSync(statePath, JSON.stringify(seedForgeState(scenario.repo)));
      createSeedCommit(repoPath);
      const bareOrigin = scenario.origin === BARE_ORIGIN;
      if (bareOrigin) createBareOrigin(repoPath);
      const ctx: ForgeContext = bareOrigin ? { headSha: originHeadSha(repoPath), merge: originMerge(repoPath) } : {};
      await fn({ repoPath, statePath, logPath, ctx });
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  });
};

describe('FORGE_EVENT_HANDLERS', () => {
  test('registers a handler function for every ForgeEventStep variant', () => {
    const expected: ForgeEventKind[] = ['open-pr', 'review', 'check-run', 'merge-pr', 'rebase', 'edit-pr'];
    expect(Object.keys(FORGE_EVENT_HANDLERS).sort()).toEqual([...expected].sort());
    for (const kind of expected) {
      expect(typeof FORGE_EVENT_HANDLERS[kind]).toBe('function');
    }
  });
});

describe('runForgeEvent', () => {
  test('open-pr (untracked) creates the PR and forces the local branch to HEAD', async () => {
    const scenario: ForgeEventScenario = { repo: 'acme/widgets' };
    await withForgeSandbox(scenario, (env) => {
      const res = runForgeEvent(
        scenario,
        { forge_event: 'open-pr', issue: 11, branch: 'feat/issue-11', body: 'Closes #11' },
        env,
      );
      expect(res).toMatchObject({ status: 0, args: [11, 'feat/issue-11'] });
      const head = spawnSync('git', ['-C', env.repoPath, 'rev-parse', 'HEAD'], { encoding: 'utf8', env: sandboxGitEnv() }).stdout.trim();
      const branch = spawnSync('git', ['-C', env.repoPath, 'rev-parse', 'refs/heads/feat/issue-11'], { encoding: 'utf8', env: sandboxGitEnv() }).stdout.trim();
      expect(branch).toBe(head);
      const writes = readWrites(env.logPath);
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({ op: 'pr-create', via: 'event', head: 'feat/issue-11', base: 'main', title: 'Resolve #11' });
    });
  });

  test('open-pr with track_branch sends the branch real tip SHA and fails before API call on an invalid branch name', async () => {
    const scenario: ForgeEventScenario = { repo: 'acme/widgets' };
    await withForgeSandbox(scenario, (env) => {
      const committed = runGitCommit(env.repoPath, { git_commit: 'work', branch: 'feat/tracked', files: { 'a.ts': '1\n' } });
      const ok = runForgeEvent(
        scenario,
        { forge_event: 'open-pr', issue: 11, branch: 'feat/tracked', body: 'Closes #11', track_branch: true },
        env,
      );
      expect(ok.status).toBe(0);
      const state = JSON.parse(fs.readFileSync(env.statePath, 'utf8')) as { prs: Array<{ head: { sha: string } }> };
      expect(state.prs[0].head.sha).toBe(committed.stdout);

      const bad = runForgeEvent(
        scenario,
        { forge_event: 'open-pr', issue: 12, branch: 'bad..branch', body: 'Closes #12', track_branch: true },
        env,
      );
      expect(bad.status).not.toBe(0);
      expect(bad.args).toEqual([12, 'bad..branch']);
      expect(readWrites(env.logPath)).toHaveLength(1);
    });
  });

  test('open-pr under BARE_ORIGIN pushes the branch, adds requested worktree, and propagates real head sha', async () => {
    const scenario: ForgeEventScenario = { repo: 'acme/widgets', origin: BARE_ORIGIN };
    await withForgeSandbox(scenario, (env) => {
      const committed = runGitCommit(env.repoPath, { git_commit: 'feat', branch: 'feat/bare', files: { 'x.ts': 'x\n' } });
      const res = runForgeEvent(
        scenario,
        { forge_event: 'open-pr', issue: 11, branch: 'feat/bare', body: 'Closes #11', worktree: '.worktrees/bare' },
        env,
      );
      expect(res.status).toBe(0);
      expect(fs.existsSync(path.join(env.repoPath, '.worktrees', 'bare', 'x.ts'))).toBe(true);
      const bareSha = spawnSync(
        'git',
        ['--git-dir', path.join(env.repoPath, '.git', 'e2e-origin.git'), 'rev-parse', 'refs/heads/feat/bare'],
        { encoding: 'utf8', env: sandboxGitEnv() },
      ).stdout.trim();
      expect(bareSha).toBe(committed.stdout);
    });
  });

  test('dispatches check-run, review, merge-pr, rebase, and edit-pr with expected arguments and defaults', async () => {
    const scenario: ForgeEventScenario = { repo: 'acme/widgets' };
    await withForgeSandbox(scenario, (env) => {
      expect(runForgeEvent(scenario, { forge_event: 'open-pr', issue: 11, branch: 'b11', body: 'Closes #11' }, env).status).toBe(0);
      expect(runForgeEvent(scenario, { forge_event: 'open-pr', issue: 12, branch: 'b12', base: 'b11', body: 'Closes #12' }, env).status).toBe(0);

      const check = runForgeEvent(scenario, { forge_event: 'check-run', pr: 13, name: 'ci' }, env);
      expect(check).toMatchObject({ status: 0, args: [13, 'ci', 'success'] });

      const review = runForgeEvent(scenario, { forge_event: 'review', pr: 13, event: 'APPROVE', body: 'LGTM' }, env);
      expect(review).toMatchObject({ status: 0, args: [13, 'APPROVE'] });

      const merged = runForgeEvent(scenario, { forge_event: 'merge-pr', pr: 13 }, env);
      expect(merged).toMatchObject({ status: 0, args: [13, 'squash'] });

      const rebased = runForgeEvent(scenario, { forge_event: 'rebase', pr: 14, base: 'main' }, env);
      expect(rebased).toMatchObject({ status: 0, args: [14, 'main'] });

      const edited = runForgeEvent(scenario, { forge_event: 'edit-pr', pr: 14, title: 'Updated title', body: 'New body' }, env);
      expect(edited).toMatchObject({ status: 0, args: [14] });

      const state = JSON.parse(fs.readFileSync(env.statePath, 'utf8')) as {
        prs: Array<{ number: number; title: string; body: string }>;
      };
      expect(state.prs.find((p) => p.number === 14)).toMatchObject({ title: 'Updated title', body: 'New body' });

      const writes = readWrites(env.logPath);
      expect(writes.map((w) => w.op)).toEqual([
        'pr-create',
        'pr-create',
        'check-run',
        'pr-review',
        'pr-merge',
        'pr-edit',
        'pr-update-branch',
        'pr-edit',
      ]);
      expect(writes.every((w) => w.via === 'event')).toBe(true);
    });
  });

  test('check-run and rebase propagate non-zero status when the target PR does not exist', async () => {
    const scenario: ForgeEventScenario = { repo: 'acme/widgets' };
    await withForgeSandbox(scenario, (env) => {
      const check = runForgeEvent(scenario, { forge_event: 'check-run', pr: 999, name: 'ci' }, env);
      expect(check.status).not.toBe(0);
      expect(check.args).toEqual([999, 'ci']);

      const rebase = runForgeEvent(scenario, { forge_event: 'rebase', pr: 999, base: 'main' }, env);
      expect(rebase.status).not.toBe(0);
      expect(rebase.args).toEqual([999, 'main']);
    });
  });
});
