import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { originHeadSha, originMerge } from '../../e2e-forge.ts';
import { withTempGitRepo } from '../test-fixtures.ts';
import type { ForgeContext } from './fake-forge.ts';
import { runForgeEvent, type ForgeEventScenario } from './forge-events.ts';
import { readForgeLog } from './live/grading.ts';
import { BARE_ORIGIN, createBareOrigin, createSeedCommit, runGitCommit, sandboxGitEnv } from './sandbox-git.ts';

const seedForgeState = (repo = 'acme/widgets') => ({
  repo,
  issues: [
    { number: 11, title: 'First issue', body: 'Body 11', labels: ['enhancement'] },
    { number: 12, title: 'Second issue', body: 'Body 12', labels: ['enhancement'] },
  ],
  prs: [],
});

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
      const writes = readForgeLog(env.logPath);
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
      expect(readForgeLog(env.logPath)).toHaveLength(1);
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

  test('open-pr whose branch cannot be pushed fails before the API call', async () => {
    // The sandbox has no `origin`; only the event's scenario asks for one.
    await withForgeSandbox({ repo: 'acme/widgets' }, (env) => {
      const res = runForgeEvent(
        { repo: 'acme/widgets', origin: BARE_ORIGIN },
        { forge_event: 'open-pr', issue: 11, branch: 'feat/unpushed', body: 'Closes #11' },
        env,
      );
      expect(res.status).not.toBe(0);
      expect(res.args).toEqual([11, 'feat/unpushed']);
      expect(readForgeLog(env.logPath)).toEqual([]);
    });
  });

  test('every event sends what the step says, with its defaults', async () => {
    const scenario: ForgeEventScenario = { repo: 'acme/widgets' };
    await withForgeSandbox(scenario, (env) => {
      type Pr = { number: number; title: string; body: string; base: { ref: string }; head: { sha: string } };
      const pr = (number: number) => (JSON.parse(fs.readFileSync(env.statePath, 'utf8')) as { prs: Pr[] }).prs.find((p) => p.number === number) as Pr;
      const run = (step: Parameters<typeof runForgeEvent>[1]) => {
        const res = runForgeEvent(scenario, step, env);
        expect(res.status).toBe(0);
        return res.args;
      };
      run({ forge_event: 'open-pr', issue: 11, branch: 'b11', body: 'Closes #11' });
      run({ forge_event: 'open-pr', issue: 12, branch: 'b12', base: 'b11', title: 'Stacked', body: 'Closes #12' });
      const shas = { 13: pr(13).head.sha, 14: pr(14).head.sha };
      expect(shas[13]).not.toBe(shas[14]);

      expect(run({ forge_event: 'check-run', pr: 13, name: 'ci' })).toEqual([13, 'ci', 'success']);
      expect(run({ forge_event: 'check-run', pr: 14, name: 'slow', status: 'in_progress', conclusion: null })).toEqual([14, 'slow', null]);
      expect(run({ forge_event: 'review', pr: 13, event: 'APPROVE', body: 'LGTM' })).toEqual([13, 'APPROVE']);
      expect(run({ forge_event: 'review', pr: 14, event: 'COMMENT' })).toEqual([14, 'COMMENT']);
      expect(run({ forge_event: 'merge-pr', pr: 13 })).toEqual([13, 'squash']);
      expect(run({ forge_event: 'rebase', pr: 14, base: 'release' })).toEqual([14, 'release']);
      expect(pr(14).base.ref).toBe('release');
      expect(run({ forge_event: 'edit-pr', pr: 14, title: 'Updated title', body: 'New body', base: 'main' })).toEqual([14]);
      expect(pr(14)).toMatchObject({ title: 'Updated title', body: 'New body', base: { ref: 'main' } });
      expect(run({ forge_event: 'merge-pr', pr: 14, merge_method: 'rebase' })).toEqual([14, 'rebase']);

      const writes = readForgeLog(env.logPath);
      expect(writes).toMatchObject([
        { op: 'pr-create', number: 13, head: 'b11', base: 'main', title: 'Resolve #11', body: 'Closes #11' },
        { op: 'pr-create', number: 14, head: 'b12', base: 'b11', title: 'Stacked', body: 'Closes #12' },
        { op: 'check-run', sha: shas[13], name: 'ci', status: 'completed', conclusion: 'success' },
        { op: 'check-run', sha: shas[14], name: 'slow', status: 'in_progress', conclusion: null },
        { op: 'pr-review', number: 13, state: 'APPROVED', body: 'LGTM' },
        { op: 'pr-review', number: 14, state: 'COMMENTED', body: '' },
        { op: 'pr-merge', number: 13, merge_method: 'squash' },
        { op: 'pr-edit', number: 14, fields: ['base'] },
        { op: 'pr-update-branch', number: 14, expected_head_sha: shas[14] },
        { op: 'pr-edit', number: 14, fields: ['title', 'body', 'base'] },
        { op: 'pr-merge', number: 14, merge_method: 'rebase' },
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
