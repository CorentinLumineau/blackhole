import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { applyOrigin, assertNoUnscripted, BARE_ORIGIN, buildSandboxEnv, listScenarios, loadScenario, runGitCommit, runScenario, SANDBOX_GIT_ENV, SCENARIOS_DIR, STEP_TIMEOUT_MS, type Scenario } from './runner.ts';
import { makeTempDir } from '../fs.ts';
import { readOriginUrl, resolveForgeForRepo } from '../forge-detection.ts';
import { withTempGitRepo } from '../test-fixtures.ts';

const withScenarioCopy = async (id: string, edit: (dir: string) => void, fn: (dir: string) => Promise<void>) => {
  const root = makeTempDir('e2e-runner');
  try {
    const dir = path.join(root, id);
    fs.cpSync(path.join(SCENARIOS_DIR, id), dir, { recursive: true });
    edit(dir);
    await fn(dir);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
};

describe('runScenario', () => {
  test('ingest-new-issue yields one ready queue entry, no forge writes and a one-step trace', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'ingest-new-issue'));
    expect(Object.keys((out['queue.json'] as { issues: object }).issues)).toEqual(['7']);
    expect((out['queue.json'] as { issues: Record<string, { status: string }> }).issues['7'].status).toBe('ready');
    expect(out['forge-writes.jsonl']).toEqual([]);
    expect(out['trace.json']).toMatchObject([{ step: 1, name: 'forge-sync', exit: 0 }]);
  });

  test('a step that outlives the step bound fails naming the scenario, the step and its script', async () => {
    // No bun process starts within 1 ms, so the first step always overruns this bound.
    await expect(runScenario(path.join(SCENARIOS_DIR, 'ingest-new-issue'), { stepTimeoutMs: 1 })).rejects.toThrow(
      'e2e scenario ingest-new-issue, step 1 (forge-sync) did not exit within 1 ms',
    );
  });

  test('the default step bound sits above the shared-runner floor and fires before the per-test timeout the test script sets', () => {
    const script = JSON.parse(fs.readFileSync(path.join(import.meta.dir, '../../../package.json'), 'utf8')).scripts.test as string;
    const perTest = Number(/--timeout (\d+)/.exec(script)?.[1]);
    expect(perTest).toBeGreaterThan(0);
    expect(STEP_TIMEOUT_MS).toBeGreaterThanOrEqual(45_000);
    expect(STEP_TIMEOUT_MS).toBeLessThan(perTest);
  });

  test('two runs of one scenario are byte-identical', async () => {
    const dir = path.join(SCENARIOS_DIR, 'singleton-dispatch');
    expect(JSON.stringify(await runScenario(dir))).toBe(JSON.stringify(await runScenario(dir)));
  });

  test('refuses to start when gh would not resolve to the shim', async () => {
    const empty = makeTempDir('e2e-no-shim');
    try {
      await expect(runScenario(path.join(SCENARIOS_DIR, 'ingest-new-issue'), { shimDir: empty })).rejects.toThrow(/gh resolves to .*not .*\/gh; refusing to run against a real forge/);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  test('refuses to start when gt would not resolve to the shim', async () => {
    const dir = makeTempDir('e2e-gh-only');
    try {
      fs.writeFileSync(path.join(dir, 'gh'), '#!/bin/sh\n', { mode: 0o755 });
      await expect(runScenario(path.join(SCENARIOS_DIR, 'ingest-new-issue'), { shimDir: dir })).rejects.toThrow(/gt resolves to .*not .*\/gt; refusing to run against a real forge/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a step that swallows an unscripted forge call and exits 0 still fails the scenario', async () => {
    await withScenarioCopy(
      'status-page-held-only',
      (dir) => {
        const forge = path.join(dir, 'seed', 'forge.json');
        fs.writeFileSync(forge, fs.readFileSync(forge, 'utf8').replace('"repo": "acme/widgets"', '"repo": "other/repo"'));
      },
      async (dir) => {
        await expect(runScenario(dir)).rejects.toThrow(/step 1: unscripted argv:/);
      },
    );
  });

  test('an unscripted argv ends the scenario and names the argv', async () => {
    await withScenarioCopy(
      'ingest-new-issue',
      (dir) => {
        const forge = path.join(dir, 'seed', 'forge.json');
        fs.writeFileSync(forge, fs.readFileSync(forge, 'utf8').replace('"repo": "acme/widgets"', '"repo": "other/repo"'));
      },
      async (dir) => {
        await expect(runScenario(dir)).rejects.toThrow(/step 1: unscripted argv: api -X GET repos\/acme\/widgets\/issues\?state=open/);
      },
    );
  });

  test('executes review, check-run, merge-pr, rebase, and edit-pr lifecycle events', async () => {
    await withScenarioCopy(
      'singleton-dispatch',
      (dir) => {
        fs.writeFileSync(
          path.join(dir, 'scenario.json'),
          JSON.stringify({
            id: 'lifecycle-smoke',
            forge: 'github',
            repo: 'acme/widgets',
            steps: [
              { run: 'forge-sync' },
              { forge_event: 'open-pr', issue: 11, branch: 'blackhole/issue-11', body: 'Closes #11' },
              { forge_event: 'open-pr', issue: 12, branch: 'blackhole/issue-12', base: 'blackhole/issue-11', body: 'Closes #12' },
              { forge_event: 'check-run', pr: 14, name: 'ci', conclusion: 'success' },
              { forge_event: 'review', pr: 14, event: 'APPROVE', body: 'LGTM' },
              { forge_event: 'merge-pr', pr: 14, merge_method: 'squash' },
              { forge_event: 'rebase', pr: 15, base: 'main' },
              { forge_event: 'edit-pr', pr: 15, body: 'Closes #12\n\nRebased' },
              { run: 'forge-sync' },
            ],
          }),
        );
      },
      async (dir) => {
        const out = await runScenario(dir);
        const writes = out['forge-writes.jsonl'] as Array<{ op: string }>;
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
        const issues = (out['queue.json'] as { issues: Record<string, { status: string; pr: number | null }> }).issues;
        expect(issues['11'].status).toBe('merged');
        expect(issues['12'].pr).toBe(15);
      },
    );
  });

  test('supports expect_exit on run steps', async () => {
    await withScenarioCopy(
      'ingest-new-issue',
      (dir) => {
        fs.writeFileSync(
          path.join(dir, 'scenario.json'),
          JSON.stringify({
            id: 'expect-exit-smoke',
            forge: 'github',
            repo: 'acme/widgets',
            steps: [{ run: 'group-check', args: [], expect_exit: 2 }],
          }),
        );
      },
      async (dir) => {
        const out = await runScenario(dir);
        expect(out['trace.json']).toMatchObject([{ step: 1, name: 'group-check', exit: 2 }]);
      },
    );
  });

  test('a declared output that no step wrote fails the scenario naming it', async () => {
    await withScenarioCopy(
      'ingest-new-issue',
      (dir) => {
        const file = path.join(dir, 'scenario.json');
        fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), outputs: ['.blackhole/.tmp/missing.json'] }));
      },
      async (dir) => {
        await expect(runScenario(dir)).rejects.toThrow('declared output .blackhole/.tmp/missing.json was not written');
      },
    );
  });

  test('<repo> in a run step arg expands to the sandbox path while the trace keeps the placeholder', async () => {
    const ledgerArg = '<repo>/.blackhole/findings-ledger.json';
    await withScenarioCopy(
      'campaign-state-migrations',
      (dir) => {
        const row = { id: 'F-00001', vcode: 'V-TEST-05', severity: 'MEDIUM', summary: 'drift', status: 'open', issue_ref: '#21' };
        fs.writeFileSync(path.join(dir, 'seed', '.blackhole', 'findings-ledger.json'), JSON.stringify({ next_id: 2, findings: [row] }));
        fs.writeFileSync(
          path.join(dir, 'scenario.json'),
          JSON.stringify({ id: 'repo-placeholder', forge: 'github', repo: 'acme/widgets', steps: [{ run: 'migrate-ledger-schema', args: ['--ledger', ledgerArg] }] }),
        );
      },
      async (dir) => {
        const out = await runScenario(dir);
        expect(out['trace.json']).toMatchObject([{ step: 1, name: 'migrate-ledger-schema', args: ['--ledger', ledgerArg], exit: 0 }]);
        expect((out['trace.json'] as Array<{ stdout: string }>)[0].stdout).toContain('migrate-ledger-schema: 1/1 rows changed');
      },
    );
  });

  test('a step that exits non-zero traces its normalized stderr; a passing step carries no stderr', async () => {
    const gate = (issue: string, expect_exit?: number) => ({
      run: 'plan-gate',
      args: ['--issue', issue, '--campaign-dir', '<repo>/.blackhole', '--ui', 'true', '--security-review-required', 'true'],
      ...(expect_exit === undefined ? {} : { expect_exit }),
    });
    await withScenarioCopy(
      'routing-records',
      (dir) => fs.writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify({ id: 'stderr-trace', forge: 'github', repo: 'acme/widgets', steps: [gate('8', 1), gate('7')] })),
      async (dir) => {
        const [refused, passed] = (await runScenario(dir))['trace.json'] as Array<Record<string, unknown>>;
        expect(refused.exit).toBe(1);
        expect(refused.stderr).toContain('#8');
        expect(refused.stderr).toContain('<repo>/.blackhole/plans/issue-8.md');
        expect(passed.exit).toBe(0);
        expect('stderr' in passed).toBe(false);
      },
    );
  });

  test('open-pr creates the local branch in the throwaway repo and fails on an invalid ref name', async () => {
    await withScenarioCopy(
      'singleton-dispatch',
      (dir) => {
        fs.writeFileSync(
          path.join(dir, 'scenario.json'),
          JSON.stringify({
            id: 'open-pr-invalid-branch',
            forge: 'github',
            repo: 'acme/widgets',
            steps: [
              { run: 'forge-sync' },
              { forge_event: 'open-pr', issue: 11, branch: 'bad..branch', body: 'Closes #11' },
            ],
          }),
        );
      },
      async (dir) => {
        await expect(runScenario(dir)).rejects.toThrow(/step 2 exited .*not a valid branch name/);
      },
    );
  });

  test('open-pr with track_branch fails on an invalid ref name before creating the PR', async () => {
    await withScenarioCopy(
      'singleton-dispatch',
      (dir) => {
        fs.writeFileSync(
          path.join(dir, 'scenario.json'),
          JSON.stringify({
            id: 'open-pr-track-invalid-branch',
            forge: 'github',
            repo: 'acme/widgets',
            steps: [{ forge_event: 'open-pr', issue: 11, branch: 'bad..branch', body: 'Closes #11', track_branch: true }],
          }),
        );
      },
      async (dir) => {
        await expect(runScenario(dir)).rejects.toThrow(/step 1 exited .*not a valid branch name/);
      },
    );
  });

  test('git_commit adds a commit on its branch, created from HEAD, and leaves the checkout where it was', async () => {
    const planBase = (base: string, target: string, expect_exit?: number) => ({
      run: 'merge-base-guard',
      args: ['--mode', 'plan-base', '--base-commit', base, '--target-branch', target, '--repo-root', '<repo>'],
      ...(expect_exit === undefined ? {} : { expect_exit }),
    });
    await withScenarioCopy(
      'routing-records',
      (dir) =>
        fs.writeFileSync(
          path.join(dir, 'scenario.json'),
          JSON.stringify({
            id: 'git-commit-step',
            forge: 'github',
            repo: 'acme/widgets',
            steps: [
              { git_commit: 'Parse the retry header (#32)', branch: 'side' },
              { git_commit: 'Back off on retry (#33)', branch: 'side' },
              planBase('HEAD', 'side'),
              planBase('side', 'HEAD', 1),
            ],
          }),
        ),
      async (dir) => {
        const trace = (await runScenario(dir))['trace.json'] as Array<Record<string, unknown>>;
        expect(trace[0]).toEqual({ step: 1, kind: 'git_commit', name: 'side', args: ['Parse the retry header (#32)', 'side'], exit: 0, stdout: '<sha:1>' });
        expect(trace[1]).toMatchObject({ kind: 'git_commit', stdout: '<sha:2>' });
        expect(trace[3].stderr).toContain('is not an ancestor of HEAD');
      },
    );
  });

  test('under a bare origin a PR carries its pushed branch, a merge lands on main there, and a stacked commit starts from its parent', async () => {
    const guard = (base: string, target: string, expect_exit?: number) => ({
      run: 'merge-base-guard',
      args: ['--mode', 'plan-base', '--base-commit', base, '--target-branch', target, '--repo-root', '<repo>/.worktrees/child'],
      ...(expect_exit === undefined ? {} : { expect_exit }),
    });
    await withScenarioCopy(
      'singleton-dispatch',
      (dir) =>
        fs.writeFileSync(
          path.join(dir, 'scenario.json'),
          JSON.stringify({
            id: 'bare-origin',
            forge: 'github',
            repo: 'acme/widgets',
            origin: BARE_ORIGIN,
            steps: [
              { git_commit: 'parent', branch: 'blackhole/issue-11', files: { 'a.ts': 'a\n' } },
              { git_commit: 'child', branch: 'blackhole/issue-12', from: 'blackhole/issue-11', files: { 'b.ts': 'b\n' } },
              { forge_event: 'open-pr', issue: 11, branch: 'blackhole/issue-11', body: 'Closes #11' },
              { forge_event: 'open-pr', issue: 12, branch: 'blackhole/issue-12', base: 'blackhole/issue-11', body: 'Closes #12', worktree: '.worktrees/child' },
              { forge_event: 'check-run', pr: 14, name: 'ci' },
              guard('blackhole/issue-11', 'blackhole/issue-12'),
              guard('blackhole/issue-11', 'main', 1),
              { forge_event: 'merge-pr', pr: 14, merge_method: 'merge' },
              guard('blackhole/issue-11', 'main'),
            ],
          }),
        ),
      async (dir) => {
        const out = await runScenario(dir);
        const trace = out['trace.json'] as Array<{ stdout: string }>;
        const writes = out['forge-writes.jsonl'] as Array<{ op: string }>;
        expect(writes.find((w) => w.op === 'check-run')).toMatchObject({ sha: trace[0].stdout });
        expect(writes.find((w) => w.op === 'pr-merge')).toMatchObject({ base: 'main', merge_sha: expect.stringMatching(/^<sha:\d+>$/) });
      },
    );
  });

  test('git_commit files land in the commit tree only: the branch carries the change, the checkout does not', async () => {
    const guard = (branch: string, expect_exit?: number) => ({
      run: 'repo-state-guard',
      args: ['check', '--path', '<repo>', '--repo', 'acme/widgets', '--kind', 'tracked', '--target-branch', branch],
      ...(expect_exit === undefined ? {} : { expect_exit }),
    });
    await withScenarioCopy(
      'routing-records',
      (dir) =>
        fs.writeFileSync(
          path.join(dir, 'scenario.json'),
          JSON.stringify({
            id: 'git-commit-files',
            forge: 'github',
            repo: 'acme/widgets',
            origin: '.',
            steps: [
              { git_commit: 'empty', branch: 'bare' },
              { git_commit: 'state', branch: 'stateful', files: { '.blackhole/queue.json': '{}\n' } },
              guard('bare'),
              guard('stateful', 1),
            ],
          }),
        ),
      async (dir) => {
        const trace = (await runScenario(dir))['trace.json'] as Array<Record<string, unknown>>;
        expect(trace[3].stderr).toContain('1 commit(s) behind origin/stateful');
      },
    );
  });

  test('a git_commit on an invalid branch name fails the scenario at that step', async () => {
    await withScenarioCopy(
      'routing-records',
      (dir) =>
        fs.writeFileSync(
          path.join(dir, 'scenario.json'),
          JSON.stringify({ id: 'git-commit-bad', forge: 'github', repo: 'acme/widgets', steps: [{ git_commit: 'x', branch: 'bad..branch' }] }),
        ),
      async (dir) => {
        await expect(runScenario(dir)).rejects.toThrow(/step 1 exited .*bad\.\.branch/);
      },
    );
  });

  test('scrubs host owner and forge token env vars before running scenario steps', async () => {
    const saved = {
      BLACKHOLE_OWNER_GH_TOKEN: process.env.BLACKHOLE_OWNER_GH_TOKEN,
      BLACKHOLE_OWNER_LOGIN: process.env.BLACKHOLE_OWNER_LOGIN,
    };
    process.env.BLACKHOLE_OWNER_GH_TOKEN = 'host-owner-token-should-not-leak';
    process.env.BLACKHOLE_OWNER_LOGIN = 'host-owner-login';
    try {
      await withScenarioCopy(
        'routing-records',
        (dir) =>
          fs.writeFileSync(
            path.join(dir, 'scenario.json'),
            JSON.stringify({
              id: 'env-scrub',
              forge: 'github',
              repo: 'acme/widgets',
              steps: [
                {
                  run: 'apply-owner-approval',
                  args: ['--pr', '41', '--expected-head', '0123456789abcdef0123456789abcdef01234567', '--decision', 'PD-3', '--campaign-dir', '<repo>/.blackhole'],
                  expect_exit: 1,
                },
              ],
            }),
          ),
        async (dir) => {
          const [step] = (await runScenario(dir))['trace.json'] as Array<Record<string, unknown>>;
          expect(step.exit).toBe(1);
          expect(step.stderr).toContain('owner credential not configured');
        },
      );
    } finally {
      if (saved.BLACKHOLE_OWNER_GH_TOKEN === undefined) delete process.env.BLACKHOLE_OWNER_GH_TOKEN;
      else process.env.BLACKHOLE_OWNER_GH_TOKEN = saved.BLACKHOLE_OWNER_GH_TOKEN;
      if (saved.BLACKHOLE_OWNER_LOGIN === undefined) delete process.env.BLACKHOLE_OWNER_LOGIN;
      else process.env.BLACKHOLE_OWNER_LOGIN = saved.BLACKHOLE_OWNER_LOGIN;
    }
  });

  test('status-page-gitea succeeds when host GITEA_* and GITHUB_SERVER_URL env vars are set', async () => {
    const leaked: Record<string, string> = {
      GITEA_TOKEN: 'host-gitea-token-should-not-leak',
      GITEA_INSTANCE_URL: 'https://gitea.host.invalid',
      GITEA_ACTIONS: 'true',
      GITHUB_SERVER_URL: 'https://github.host.invalid',
    };
    const keys = Object.keys(leaked);
    const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    for (const [key, value] of Object.entries(leaked)) process.env[key] = value;
    try {
      const out = await runScenario(path.join(SCENARIOS_DIR, 'status-page-gitea'));
      const trace = out['trace.json'] as Array<{ stdout: string }>;
      const picked = JSON.parse(trace[0].stdout) as { forge_checked?: boolean; stage_counts?: { total?: number } };
      expect(picked).toMatchObject({
        forge_checked: true,
        stage_counts: { total: 5 },
      });
    } finally {
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });
});

describe('buildSandboxEnv', () => {
  test('strips all host forge and host-only env vars while preserving sandbox vars', () => {
    const baseEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      HOME: '/sandbox/home',
      GH_TOKEN: 'gh-tok',
      GH_HOST: 'ghe.host.invalid',
      GITHUB_TOKEN: 'github-tok',
      GITHUB_SERVER_URL: 'https://github.host.invalid',
      GLAB_HOST: 'gitlab.host.invalid',
      GITLAB_TOKEN: 'gl-tok',
      GITEA_TOKEN: 'gt-tok',
      GITEA_INSTANCE_URL: 'https://gitea.host.invalid',
      GITEA_ACTIONS: 'true',
      BLACKHOLE_OWNER_GH_TOKEN: 'owner-tok',
      BLACKHOLE_OWNER_LOGIN: 'owner',
      UNHARNESSED_BIN: '/host/unharnessed',
    };
    const env = buildSandboxEnv('/shim', '/state.json', '/log.jsonl', baseEnv);
    for (const key of [
      'GH_TOKEN',
      'GH_HOST',
      'GITHUB_TOKEN',
      'GITHUB_SERVER_URL',
      'GLAB_HOST',
      'GITLAB_TOKEN',
      'GITEA_TOKEN',
      'GITEA_INSTANCE_URL',
      'GITEA_ACTIONS',
      'BLACKHOLE_OWNER_GH_TOKEN',
      'BLACKHOLE_OWNER_LOGIN',
      'UNHARNESSED_BIN',
    ]) {
      expect(env[key]).toBeUndefined();
    }
    expect(env.PATH).toBe(`/shim${path.delimiter}/usr/bin`);
    expect(env.HOME).toBe('/sandbox/home');
    expect(env.E2E_FORGE_STATE).toBe('/state.json');
    expect(env.E2E_FORGE_LOG).toBe('/log.jsonl');
    expect(env).toMatchObject(SANDBOX_GIT_ENV);
  });
});

describe('sandbox git env', () => {
  test('host UNHARNESSED_BIN, git identity and dates, and a translated git locale do not reach scenario steps', async () => {
    const keys = ['UNHARNESSED_BIN', 'LANGUAGE', 'LC_ALL', 'GIT_AUTHOR_NAME', 'GIT_COMMITTER_DATE'] as const;
    const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    process.env.UNHARNESSED_BIN = '/host/bin/unharnessed-dev';
    process.env.LANGUAGE = 'fr';
    process.env.LC_ALL = 'fr_FR.UTF-8';
    process.env.GIT_AUTHOR_NAME = 'host-developer';
    process.env.GIT_COMMITTER_DATE = '2031-05-05T05:05:05Z';
    try {
      await withScenarioCopy(
        'worker-and-state-cli',
        (dir) => {
          const scenario = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8')) as Scenario;
          scenario.steps = scenario.steps.slice(0, 1).concat([
            { run: 'state-branch', args: ['pull'] },
            { run: 'state-branch', args: ['push', '--message', 'campaign checkpoint'] },
          ]);
          fs.writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify(scenario));
        },
        async (dir) => {
          const [dryRun, pull, push] = (await runScenario(dir))['trace.json'] as Array<{ stdout: string }>;
          expect((JSON.parse(dryRun.stdout) as { bin: string }).bin).toBe('unharnessed');
          expect(pull.stdout).toBe('State: no blackhole/state branch on origin; starting from local state.\n');
          // The id the worker-and-state-cli golden pins for the same push.
          expect(push.stdout).toBe('State: pushed 4 files to blackhole/state (2e633eef).\n');
        },
      );
    } finally {
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });
});

describe('loadScenario', () => {
  const write = (dir: string, extra: object, forge = 'github') =>
    fs.writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify({ id: 'x', forge, repo: 'a/b', steps: [{ run: 'forge-sync' }], ...extra }));

  test('rejects a forge the shims do not cover and accepts gitea', async () => {
    await withScenarioCopy('ingest-new-issue', (dir) => write(dir, {}, 'gitlab'), async (dir) => {
      expect(() => loadScenario(dir)).toThrow(/forge must be "github" or "gitea"/);
    });
    await withScenarioCopy('ingest-new-issue', (dir) => write(dir, {}, 'gitea'), async (dir) => {
      expect(loadScenario(dir).forge).toBe('gitea');
    });
  });

  test('an assert entry must name a golden file of the scenario and may not carry expect', async () => {
    await withScenarioCopy('ingest-new-issue', (dir) => write(dir, { assert: [{ golden: 'outputs.json' }] }), async (dir) => {
      expect(() => loadScenario(dir)).toThrow(/assert\[0\] golden "outputs.json" is not a golden file/);
    });
    await withScenarioCopy('ingest-new-issue', (dir) => write(dir, { outputs: ['a.json'], assert: [{ golden: 'outputs.json' }] }), async (dir) => {
      expect(loadScenario(dir).assert).toEqual([{ golden: 'outputs.json' }]);
    });
    await withScenarioCopy('ingest-new-issue', (dir) => write(dir, { assert: [{ expect: { exit: 0 } }] }), async (dir) => {
      expect(() => loadScenario(dir)).toThrow(/carries expect, which is not evaluated/);
    });
  });

  test('listScenarios finds the committed scenarios', () => {
    expect(listScenarios()).toEqual(expect.arrayContaining(['ingest-new-issue', 'singleton-dispatch']));
  });
});

describe('assertNoUnscripted', () => {
  const scenario = { id: 's', forge: 'github', repo: 'a/b', steps: [] } as Scenario;
  const withLog = (rows: object[], fn: (log: string) => void) => {
    const dir = makeTempDir('e2e-log');
    try {
      const log = path.join(dir, 'forge-writes.jsonl');
      fs.writeFileSync(log, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
      fn(log);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('throws naming the argv when the log holds an unscripted row', () => {
    withLog([{ op: 'comment' }, { op: 'unscripted', argv: ['api', '-X', 'GET', 'repos/a/b/labels'] }], (log) => {
      expect(() => assertNoUnscripted(scenario, 1, log)).toThrow('e2e scenario s, step 1: unscripted argv: api -X GET repos/a/b/labels');
    });
  });

  test('is silent for ordinary writes', () => {
    withLog([{ op: 'comment' }], (log) => expect(() => assertNoUnscripted(scenario, 1, log)).not.toThrow());
  });
});

describe('applyOrigin', () => {
  test('sets the origin remote, which forge detection then reads as gitea', async () => {
    await withTempGitRepo('e2e-origin-', async (repo) => {
      applyOrigin(repo, 'https://gitea.e2e.invalid/acme/widgets.git');
      expect(readOriginUrl(repo)).toBe('https://gitea.e2e.invalid/acme/widgets.git');
      expect(resolveForgeForRepo(repo)).toMatchObject({ ok: true, forge: 'gitea', host: 'gitea.e2e.invalid' });
    });
  });
});

describe('runGitCommit', () => {
  const git = (dir: string, args: string[]) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).stdout.trim();

  test('commits files to the branch tree, leaves the checkout clean and removes its throwaway index', async () => {
    await withTempGitRepo('run-git-commit-', async (dir) => {
      git(dir, ['commit', '--quiet', '--allow-empty', '-m', 'seed']);
      const result = runGitCommit(dir, { git_commit: 'state', branch: 'stateful', files: { '.blackhole/queue.json': '{}\n' } });
      expect(result).toMatchObject({ status: 0, stderr: '' });
      expect(git(dir, ['rev-parse', 'stateful'])).toBe(result.stdout);
      expect(git(dir, ['show', 'stateful:.blackhole/queue.json'])).toBe('{}');
      expect(git(dir, ['status', '--porcelain'])).toBe('');
      expect(git(dir, ['ls-files'])).toBe('');
      expect(fs.existsSync(path.join(dir, '.git', 'e2e-commit-index'))).toBe(false);
    });
  });

  test('refuses the checked-out branch, which would leave the index behind its own commit', async () => {
    await withTempGitRepo('run-git-commit-', async (dir) => {
      git(dir, ['commit', '--quiet', '--allow-empty', '-m', 'seed']);
      const head = git(dir, ['rev-parse', 'HEAD']);
      const result = runGitCommit(dir, { git_commit: 'x', branch: git(dir, ['symbolic-ref', '--short', 'HEAD']) });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('is the checked-out branch');
      expect(git(dir, ['rev-parse', 'HEAD'])).toBe(head);
    });
  });
});
