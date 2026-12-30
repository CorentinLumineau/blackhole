import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './test-fixtures.ts';
import {
  checkCampaignPlanBase,
  checkPlanBaseAncestry,
  isSafeGitRef,
  parsePlanBaseCommit,
  resolveTargetBranch,
} from './plan-base.ts';

const git = (repo: string, args: string[]) =>
  spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf-8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });

const revParse = (repo: string, ref: string): string => {
  const res = git(repo, ['rev-parse', ref]);
  if (res.status !== 0) throw new Error(`git rev-parse ${ref} failed: ${res.stderr}`);
  return res.stdout.trim();
};

function withOriginAndCheckpointBranch<T>(
  fn: (ctx: {
    repo: string;
    origin: string;
    mainSha: string;
    checkpointSha: string;
  }) => T,
  defaultBranch = 'main',
): T {
  return withTempDir('plan-base-origin', (origin) =>
    withTempDir('plan-base-repo', (repo) => {
      spawnSync('git', ['init', '--bare', '--initial-branch', defaultBranch, origin]);
      git(repo, ['init', '--initial-branch', defaultBranch]);
      git(repo, ['remote', 'add', 'origin', origin]);
      git(repo, ['commit', '--allow-empty', '-m', 'chore: initial commit']);
      git(repo, ['push', 'origin', defaultBranch]);
      const mainSha = revParse(repo, `origin/${defaultBranch}`);

      // Simulate the blackhole#2362 / #2348 failure mode: root checkout stays on an unmerged checkpoint branch.
      git(repo, ['checkout', '-b', 'claude/campaign-checkpoint-2026-12-14']);
      git(repo, ['commit', '--allow-empty', '-m', 'docs(campaign): checkpoint 1']);
      git(repo, ['commit', '--allow-empty', '-m', 'docs(campaign): checkpoint 2']);
      const checkpointSha = revParse(repo, 'HEAD');

      return fn({ repo, origin, mainSha, checkpointSha });
    }),
  );
}

describe('parsePlanBaseCommit', () => {
  test('extracts unquoted and quoted plan_base_commit SHAs from frontmatter', () => {
    expect(parsePlanBaseCommit('---\nissue: #1\nplan_base_commit: abc1234\n---\n# Plan\n')).toBe('abc1234');
    expect(parsePlanBaseCommit('---\nplan_base_commit: "deadbeef0123"\n---\n')).toBe('deadbeef0123');
    expect(parsePlanBaseCommit('---\nplan_base_commit: abc1234 # origin/main\n---\n')).toBe('abc1234');
  });

  test('returns null for absent, empty, null, lone YAML comment, or template placeholder values', () => {
    expect(parsePlanBaseCommit('# No frontmatter\n')).toBeNull();
    expect(parsePlanBaseCommit('---\nissue: #1\n---\n')).toBeNull();
    expect(parsePlanBaseCommit('---\nplan_base_commit: null\n---\n')).toBeNull();
    expect(parsePlanBaseCommit('---\nplan_base_commit: # stamped by planner\n---\n')).toBeNull();
    expect(parsePlanBaseCommit('---\nplan_base_commit: #TODO\n---\n')).toBeNull();
    expect(parsePlanBaseCommit('---\nplan_base_commit: <SHA of origin/<target_branch>>\n---\n')).toBeNull();
  });
});

describe('isSafeGitRef', () => {
  test('accepts valid SHAs and branch names and rejects dash-leading or whitespace refs', () => {
    expect(isSafeGitRef('abcdef1234567890')).toBe(true);
    expect(isSafeGitRef('main')).toBe(true);
    expect(isSafeGitRef('release/v1.0')).toBe(true);
    expect(isSafeGitRef('-q')).toBe(false);
    expect(isSafeGitRef('--option')).toBe(false);
    expect(isSafeGitRef('bad ref')).toBe(false);
    expect(isSafeGitRef('')).toBe(false);
  });
});

describe('resolveTargetBranch', () => {
  test('reads target_branch from config.json and defaults to main when absent', () => {
    withTempDir('plan-base-cfg', (dir) => {
      expect(resolveTargetBranch(dir)).toBe('main');
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ target_branch: 'develop' }));
      expect(resolveTargetBranch(dir)).toBe('develop');
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ target_branch: '' }));
      expect(resolveTargetBranch(dir)).toBe('main');
    });
  });
});

describe('checkPlanBaseAncestry', () => {
  test('passes when plan_base_commit is origin/main even while root HEAD is on a checkpoint branch', () => {
    withOriginAndCheckpointBranch(({ repo, mainSha }) => {
      const result = checkPlanBaseAncestry({ repoRoot: repo, baseCommit: mainSha, targetBranch: 'main' });
      expect(result).toEqual({ ok: true, ref: 'origin/main' });
    });
  });

  test('refuses when plan_base_commit is an unmerged checkpoint commit not on origin/main', () => {
    withOriginAndCheckpointBranch(({ repo, checkpointSha }) => {
      const result = checkPlanBaseAncestry({ repoRoot: repo, baseCommit: checkpointSha, targetBranch: 'main' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toContain(checkpointSha);
        expect(result.reason).toContain('origin/main');
        expect(result.reason).toContain('not an ancestor');
      }
    });
  });

  test('refuses an unresolvable commit SHA', () => {
    withOriginAndCheckpointBranch(({ repo }) => {
      const bogus = '0'.repeat(40);
      const result = checkPlanBaseAncestry({ repoRoot: repo, baseCommit: bogus, targetBranch: 'main' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toContain(bogus);
        expect(result.reason).toContain('does not resolve');
      }
    });
  });

  test('refuses dash-leading baseCommit or targetBranch without invoking git', () => {
    let called = false;
    const spyGit = () => {
      called = true;
      return { status: 0, stdout: '', stderr: '' };
    };
    expect(checkPlanBaseAncestry({ repoRoot: '/unused', baseCommit: '--evil', targetBranch: 'main', git: spyGit }).ok).toBe(false);
    expect(checkPlanBaseAncestry({ repoRoot: '/unused', baseCommit: 'abc1234', targetBranch: '-q', git: spyGit }).ok).toBe(false);
    expect(called).toBe(false);
  });

  test('skips cleanly when repoRoot is not a git repository', () => {
    withTempDir('plan-base-nongit', (dir) => {
      const result = checkPlanBaseAncestry({ repoRoot: dir, baseCommit: 'abc1234', targetBranch: 'main' });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.skipped).toBe(true);
    });
  });

  test('in a remoteless repo, validates against the local target branch rather than arbitrary HEAD', () => {
    withTempDir('plan-base-local', (repo) => {
      git(repo, ['init', '--initial-branch', 'main']);
      git(repo, ['commit', '--allow-empty', '-m', 'chore: root']);
      const mainSha = revParse(repo, 'main');
      git(repo, ['checkout', '-b', 'claude/campaign-checkpoint-2026-12-14']);
      git(repo, ['commit', '--allow-empty', '-m', 'docs(campaign): checkpoint']);
      const checkpointSha = revParse(repo, 'HEAD');

      expect(checkPlanBaseAncestry({ repoRoot: repo, baseCommit: mainSha, targetBranch: 'main' })).toEqual({
        ok: true,
        ref: 'main',
      });
      const bad = checkPlanBaseAncestry({ repoRoot: repo, baseCommit: checkpointSha, targetBranch: 'main' });
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.reason).toContain('not an ancestor of main');
    });
  });

  test('fetches origin/<targetBranch> when fetch: true so a newly pushed commit is recognized', () => {
    withOriginAndCheckpointBranch(({ repo, origin }) => {
      withTempDir('plan-base-pub', (pub) => {
        spawnSync('git', ['clone', origin, pub], { encoding: 'utf-8' });
        git(pub, ['commit', '--allow-empty', '-m', 'feat: landed remotely']);
        git(pub, ['push', 'origin', 'main']);
        const newMainSha = revParse(pub, 'HEAD');

        // Before fetch, repo has never seen newMainSha.
        expect(checkPlanBaseAncestry({ repoRoot: repo, baseCommit: newMainSha, targetBranch: 'main' }).ok).toBe(false);
        // With fetch: true, origin/main advances and newMainSha is accepted.
        expect(
          checkPlanBaseAncestry({ repoRoot: repo, baseCommit: newMainSha, targetBranch: 'main', fetch: true }),
        ).toEqual({ ok: true, ref: 'origin/main' });
      });
    });
  });

  test('honors a custom target_branch such as release', () => {
    withOriginAndCheckpointBranch(({ repo, mainSha, checkpointSha }) => {
      expect(checkPlanBaseAncestry({ repoRoot: repo, baseCommit: mainSha, targetBranch: 'release' })).toEqual({
        ok: true,
        ref: 'origin/release',
      });
      expect(checkPlanBaseAncestry({ repoRoot: repo, baseCommit: checkpointSha, targetBranch: 'release' }).ok).toBe(false);
    }, 'release');
  });

  test('ignores inherited GIT_DIR, GIT_WORK_TREE, and GIT_INDEX_FILE pointing at a foreign repo (issue #4119)', () => {
    withOriginAndCheckpointBranch(({ repo, mainSha, checkpointSha }) => {
      withTempDir('plan-base-foreign', (foreignRepo) => {
        git(foreignRepo, ['init', '--initial-branch', 'main']);
        git(foreignRepo, ['commit', '--allow-empty', '-m', 'chore: foreign repo commit']);
        const foreignSha = revParse(foreignRepo, 'HEAD');

        const campaignDir = path.join(repo, '.blackhole');
        fs.mkdirSync(path.join(campaignDir, 'plans'), { recursive: true });
        fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ target_branch: 'main' }));
        const planPath = path.join(campaignDir, 'plans', 'issue-4119.md');
        fs.writeFileSync(planPath, `---\nissue: #4119\nplan_base_commit: ${mainSha}\n---\n# Plan\n`);

        const saved: Record<string, string | undefined> = {
          GIT_DIR: process.env.GIT_DIR,
          GIT_WORK_TREE: process.env.GIT_WORK_TREE,
          GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
        };
        process.env.GIT_DIR = path.join(foreignRepo, '.git');
        process.env.GIT_WORK_TREE = foreignRepo;
        process.env.GIT_INDEX_FILE = path.join(foreignRepo, '.git', 'index');
        try {
          expect(checkPlanBaseAncestry({ repoRoot: repo, baseCommit: mainSha, targetBranch: 'main' })).toEqual({
            ok: true,
            ref: 'origin/main',
          });
          expect(checkPlanBaseAncestry({ repoRoot: repo, baseCommit: mainSha, targetBranch: 'main', fetch: true })).toEqual({
            ok: true,
            ref: 'origin/main',
          });
          expect(checkPlanBaseAncestry({ repoRoot: repo, baseCommit: foreignSha, targetBranch: 'main' }).ok).toBe(false);
          expect(checkPlanBaseAncestry({ repoRoot: repo, baseCommit: checkpointSha, targetBranch: 'main' }).ok).toBe(false);

          expect(checkCampaignPlanBase(campaignDir, 4119)).toEqual({
            ok: true,
            ref: 'origin/main',
          });
          fs.writeFileSync(planPath, `---\nissue: #4119\nplan_base_commit: ${checkpointSha}\n---\n# Plan\n`);
          expect(checkCampaignPlanBase(campaignDir, 4119).ok).toBe(false);
        } finally {
          for (const [key, val] of Object.entries(saved)) {
            if (val === undefined) delete process.env[key];
            else process.env[key] = val;
          }
        }
      });
    });
  });
});

describe('checkCampaignPlanBase', () => {
  test('refuses a campaign plan stamped with checkpoint HEAD and passes one stamped with origin/main', () => {
    withOriginAndCheckpointBranch(({ repo, mainSha, checkpointSha }) => {
      const campaignDir = path.join(repo, '.blackhole');
      fs.mkdirSync(path.join(campaignDir, 'plans'), { recursive: true });
      fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ target_branch: 'main' }));

      // Missing plan file skips cleanly.
      expect(checkCampaignPlanBase(campaignDir, 2362)).toMatchObject({ ok: true, skipped: true });

      // Plan stamped from checkpoint HEAD is refused.
      const planPath = path.join(campaignDir, 'plans', 'issue-2362.md');
      fs.writeFileSync(planPath, `---\nissue: #2362\nplan_base_commit: ${checkpointSha}\n---\n# Plan\n`);
      const bad = checkCampaignPlanBase(campaignDir, 2362);
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.reason).toContain('not an ancestor of origin/main');

      // Plan stamped from origin/main passes even though root checkout is still on checkpoint branch.
      fs.writeFileSync(planPath, `---\nissue: #2362\nplan_base_commit: ${mainSha}\n---\n# Plan\n`);
      expect(checkCampaignPlanBase(campaignDir, 2362)).toEqual({ ok: true, ref: 'origin/main' });
    });
  });

  test('also validates design plans at plans/issue-N-design.md when issue-N.md is absent', () => {
    withOriginAndCheckpointBranch(({ repo, checkpointSha }) => {
      const campaignDir = path.join(repo, '.blackhole');
      fs.mkdirSync(path.join(campaignDir, 'plans'), { recursive: true });
      fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ target_branch: 'main' }));
      fs.writeFileSync(
        path.join(campaignDir, 'plans', 'issue-42-design.md'),
        `---\nissue: #42\nplan_base_commit: ${checkpointSha}\ntrack: design\n---\n# Design\n`,
      );
      expect(checkCampaignPlanBase(campaignDir, 42).ok).toBe(false);
    });
  });

  test('skips as absent when plan_base_commit is a lone YAML comment', () => {
    withOriginAndCheckpointBranch(({ repo }) => {
      const campaignDir = path.join(repo, '.blackhole');
      fs.mkdirSync(path.join(campaignDir, 'plans'), { recursive: true });
      fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ target_branch: 'main' }));
      fs.writeFileSync(
        path.join(campaignDir, 'plans', 'issue-99.md'),
        '---\nissue: #99\nplan_base_commit: # pending\n---\n# Plan\n',
      );
      expect(checkCampaignPlanBase(campaignDir, 99)).toEqual({
        ok: true,
        skipped: true,
        reason: 'plan_base_commit absent',
      });
    });
  });
});

describe('planner and gate prose contract for plan_base_commit (issue #2362)', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..', '..');
  const readSrc = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf-8');

  test('planner.md Step 1 stamps plan_base_commit from origin/<target_branch> after fetch, never arbitrary local HEAD', () => {
    const planner = readSrc('src/agents/planner.md');
    expect(planner).not.toContain('Run `git rev-parse HEAD` to capture the current repository baseline');
    expect(planner).toContain('git fetch origin <target_branch>');
    expect(planner).toContain('git rev-parse origin/<target_branch>');
  });

  test('plan-template.md replaces <Short SHA of HEAD> with origin/<target_branch>', () => {
    const tpl = readSrc('src/references/plan-template.md');
    expect(tpl).not.toContain('<Short SHA of HEAD>');
    expect(tpl).toContain('plan_base_commit: <SHA of origin/<target_branch>>');
  });

  test('02-plan-drift-check.md guards plan_base_commit ancestry against origin/<target_branch> and diffs against it', () => {
    const gate = readSrc('src/references/gates/02-plan-drift-check.md');
    expect(gate).toContain('merge-base --is-ancestor <plan_base_commit> origin/<target_branch>');
    expect(gate).toContain('<plan_base_commit>..origin/<target_branch>');
    expect(gate).not.toContain('<plan_base_commit>..HEAD');
  });

  test('04-design-track.md ADR staleness diff compares against origin/<target_branch>, not local HEAD', () => {
    const design = readSrc('src/references/planner-tracks/04-design-track.md');
    expect(design).toContain('<plan_base_commit>..origin/<target_branch>');
    expect(design).not.toContain('<plan_base_commit>..HEAD');
  });

  test('worker-schemas.md documents base_commit as origin/<target_branch> ancestry', () => {
    const schemas = readSrc('src/references/worker-schemas.md');
    expect(schemas).toContain('origin/<target_branch>');
  });
});
