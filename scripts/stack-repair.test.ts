import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as gtCli from './lib/forge-adapter/gt-cli.ts';
import * as childProcess from 'child_process';
import * as ghCli from './lib/forge-adapter/cli.ts';
import * as fs from 'fs';
import { spawnSync } from 'child_process';
import { makeTempDir } from './lib/fs.ts';
import { realGit, replayMerge, type GitRunner } from './lib/stack-merge.ts';
import {
  changedFileCount,
  childBranchFor,
  ciRetriggerNotice,
  deriveParentTips,
  findStackedChildren,
  issueOfPr,
  main,
  parentPrOf,
  planRepair,
  planRestack,
  recordStackEdge,
  nativeRetargetGuard,
  retargetAndVerify,
  squashMergeWarning,
  verifyChildFileCount,
  verifyPublishedReplay,
  verifyRetarget,
  type QueueIssues,
  type StackedChild,
} from './stack-repair.ts';
import { mergeMethod } from './lib/stack-repair/lifecycle-cmd.ts';
import { readSquashSource } from './lib/stack-repair/squash-source.ts';

const child = (overrides: Partial<StackedChild> = {}): StackedChild => ({
  issue: 2403,
  pr: 2403,
  branch: 'blackhole/issue-2403',
  parentTipSha: 'd014e82a426c53ede436e2c446834182a5690e9a',
  ...overrides,
});

describe('childBranchFor', () => {
  test('derives the campaign branch convention from an issue number', () => {
    expect(childBranchFor(794)).toBe('blackhole/issue-794');
  });
});

describe('findStackedChildren (pure)', () => {
  const issues: QueueIssues = {
    '2403': { status: 'in-flight', pr: 2403, stacked_on: 2400, parent_tip_sha: 'aaa111' },
    '2412': { status: 'ready', pr: 2412, stacked_on: 2400, parent_tip_sha: 'bbb222' },
    '2390': { status: 'merged', pr: 2390, stacked_on: 2400, parent_tip_sha: 'ccc333' },
    '2500': { status: 'ready', pr: 2500, stacked_on: 2499, parent_tip_sha: 'ddd444' },
    '2600': { status: 'ready', pr: 2600 },
  };

  test('returns only open children of the named parent, ascending by issue number', () => {
    expect(findStackedChildren(issues, 2400).map((c) => c.issue)).toEqual([2403, 2412]);
  });

  test('carries each child branch and recorded parent tip through', () => {
    expect(findStackedChildren(issues, 2400)[0]).toEqual({
      issue: 2403,
      pr: 2403,
      branch: 'blackhole/issue-2403',
      parentTipSha: 'aaa111',
    });
  });

  test('surfaces a child whose parent tip was never recorded rather than dropping it', () => {
    const withGap: QueueIssues = { '2403': { status: 'ready', pr: 2403, stacked_on: 2400 } };
    expect(findStackedChildren(withGap, 2400)).toEqual([
      { issue: 2403, pr: 2403, branch: 'blackhole/issue-2403', parentTipSha: null },
    ]);
  });

  test('a parent with no stacked children yields an empty list', () => {
    expect(findStackedChildren(issues, 9999)).toEqual([]);
  });
});

describe('planRepair (pure)', () => {
  test('emits retarget-then-replay-merge in execution order, using the REST PATCH form', () => {
    const plan = planRepair(child(), 'main', 'CorentinLumineau/invest', '/repo');
    expect(plan.refusal).toBeNull();
    expect(plan.commands).toEqual([
      'git -C /repo fetch origin main',
      'gh api -X PATCH repos/CorentinLumineau/invest/pulls/2403 -f base=main',
      'gh api repos/CorentinLumineau/invest/pulls/2403 --jq .base.ref',
      'git -C /repo merge-tree --write-tree --name-only --merge-base=d014e82a426c53ede436e2c446834182a5690e9a blackhole/issue-2403 origin/main',
      'git -C /repo commit-tree <tree> -p blackhole/issue-2403 -p origin/main -m "Merge main into blackhole/issue-2403 (replay from recorded parent tip)"',
      'git -C /repo push origin <merge-commit>:refs/heads/blackhole/issue-2403',
    ]);
  });

  test('no planned command rewrites history: no rebase, no force, no plus-refspec', () => {
    const planned = [
      ...planRepair(child(), 'main', 'o/r', '/repo').commands,
      ...planRestack(child(), 'blackhole/issue-2400', 'o/r', '/repo').commands,
    ];
    expect(planned.length).toBeGreaterThan(0);
    for (const command of planned) {
      expect(command).not.toMatch(/rebase|--force|force-with-lease|push\s+-f|\s\+[^\s]*:/);
    }
    expect(planned.filter((c) => c.includes(' push ')).every((c) => /push origin <merge-commit>:refs\/heads\/blackhole\/issue-\d+$/.test(c))).toBe(true);
  });

  test('never emits `gh pr edit --base`, which silently no-ops on a classic-Projects repo', () => {
    const plan = planRepair(child(), 'main', 'o/r', '/repo');
    expect(plan.commands.some((c) => c.includes('pr edit'))).toBe(false);
  });

  test('refuses, with no commands, when the parent tip was never captured', () => {
    const plan = planRepair(child({ parentTipSha: null }), 'main', 'o/r', '/repo');
    expect(plan.commands).toEqual([]);
    expect(plan.refusal).toContain('no parent_tip_sha recorded for #2403');
  });

  test('refuses when the child has no PR to retarget', () => {
    const plan = planRepair(child({ pr: null }), 'main', 'o/r', '/repo');
    expect(plan.commands).toEqual([]);
    expect(plan.refusal).toContain('no PR recorded for #2403');
  });
});

describe('planRestack and recordStackEdge (pure)', () => {
  test('a restack computes the merge, then retargets onto the parent branch, then pushes', () => {
    const plan = planRestack(child(), 'blackhole/issue-2400', 'o/r', '/repo');
    expect(plan.commands[1]).toContain('merge-tree --write-tree --name-only blackhole/issue-2403 origin/blackhole/issue-2400');
    expect(plan.commands[3]).toBe('gh api -X PATCH repos/o/r/pulls/2403 -f base=blackhole/issue-2400');
    expect(plan.commands.at(-1)).toContain(' push origin ');
  });

  test('a child with no PR cannot be restacked', () => {
    expect(planRestack(child({ pr: null }), 'p', 'o/r', '/repo').refusal).toContain('no PR recorded');
  });

  test('writes the whole edge, so a parent with no queue issue leaves nothing of the previous one', () => {
    const queue = { issues: { '2403': { status: 'ready', stacked_on: 2400, stacked_on_pr: 10, parent_branch: 'blackhole/issue-2400', parent_tip_sha: 'old' } } };
    const edge = { stacked_on: null, stacked_on_pr: 157, parent_branch: 'feat/external', parent_tip_sha: 'new' };
    expect(recordStackEdge(queue, 2403, edge)).toBe(true);
    expect(queue.issues['2403']).toEqual({ status: 'ready', ...edge } as never);
  });

  test('an issue absent from the queue is reported, not invented', () => {
    expect(recordStackEdge({ issues: {} }, 1, { stacked_on: null, stacked_on_pr: 2, parent_branch: 'b', parent_tip_sha: 'x' })).toBe(false);
  });
});

describe('verifyRetarget (pure)', () => {
  test('passes only when the read-back base ref equals the expected base', () => {
    expect(verifyRetarget('main\n', 'main')).toEqual({ ok: true, reason: 'base.ref == main' });
  });

  test('fails, naming both refs, when the base did not actually change', () => {
    const verdict = verifyRetarget('blackhole/issue-2400', 'main');
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain('base.ref is "blackhole/issue-2400", expected "main"');
  });

  test('an empty read-back is a failure, not a pass', () => {
    expect(verifyRetarget('', 'main').ok).toBe(false);
  });
});

describe('verifyChildFileCount (pure)', () => {
  test('passes when the post-repair count returned to the pre-merge value', () => {
    expect(verifyChildFileCount(4, 4).ok).toBe(true);
  });

  test('fails, naming both counts, when the child still carries the parent files', () => {
    const verdict = verifyChildFileCount(4, 9);
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain('is 9, expected 4');
  });
});

describe('squashMergeWarning (pure)', () => {
  test('stays silent on a repo that cannot squash — stacking is lossless there', () => {
    expect(squashMergeWarning({ allow_squash_merge: false, allow_merge_commit: true })).toBeNull();
  });

  test('warns, and names the merge-commit escape hatch, when both strategies are allowed', () => {
    const warning = squashMergeWarning({ allow_squash_merge: true, allow_merge_commit: true });
    expect(warning).toContain('allows squash merges');
    expect(warning).toContain('merge commit');
  });

  test('warns harder when squash is the only strategy available', () => {
    const warning = squashMergeWarning({ allow_squash_merge: true, allow_merge_commit: false });
    expect(warning).toContain('WILL break');
    expect(warning).toContain('mandatory');
  });

  test('says the setting is unknown when the forge does not report it', () => {
    for (const settings of [{}, { allow_merge_commit: true }]) {
      expect(squashMergeWarning(settings)).toContain('did not report whether this repo allows squash merges');
    }
  });
});

describe('repair CLI (queue-driven, no forge access)', () => {
  let dir: string;
  const queuePath = () => `${dir}/queue.json`;
  const writeQueue = (issues: QueueIssues) =>
    fs.writeFileSync(queuePath(), JSON.stringify({ refreshed_at: '2026-09-04T00:00:00.000Z', issues }, null, 2));
  const repairArgs = (extra: string[] = []) => [
    'repair',
    '--queue',
    queuePath(),
    '--repo-root',
    dir,
    '--repo-slug',
    'o/r',
    '--base',
    'main',
    '--parent-issue',
    '2400',
    ...extra,
  ];

  beforeAll(() => {
    dir = makeTempDir('blackhole-stack-repair-cli');
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('a parent with no stacked children exits 0', () => {
    writeQueue({ '2403': { status: 'ready', pr: 2403 } });
    expect(main(repairArgs())).toBe(0);
  });

  test('a dry run over fully-recorded children exits 0', () => {
    writeQueue({ '2403': { status: 'ready', pr: 2403, stacked_on: 2400, parent_tip_sha: 'aaa111' } });
    expect(main(repairArgs())).toBe(0);
  });

  test('a dry run exits non-zero when a child has no recorded parent tip', () => {
    writeQueue({ '2403': { status: 'ready', pr: 2403, stacked_on: 2400 } });
    expect(main(repairArgs())).toBe(1);
  });

  test('--apply without --child-issue is refused, since the replay needs one child worktree', () => {
    writeQueue({ '2403': { status: 'ready', pr: 2403, stacked_on: 2400, parent_tip_sha: 'aaa111' } });
    expect(main(repairArgs(['--apply']))).toBe(2);
  });

  test('--apply refuses when a child has no recorded parent tip', () => {
    writeQueue({ '2403': { status: 'ready', pr: 2403, stacked_on: 2400 } });
    expect(main(repairArgs(['--apply', '--child-issue', '2403']))).toBe(1);
  });

  test.each([
    ['the landing of the parent cannot be told', null],
    ['the parent is still open', { state: 'open' }],
  ])('--apply stops before any git work when %s', (_name, row) => {
    writeQueue({ '2400': { status: 'ready', pr: 40 }, '2403': { status: 'ready', pr: 2403, stacked_on: 2400, parent_tip_sha: 'aaa111' } });
    const spawn = spyOn(childProcess, 'spawnSync');
    try {
      expect(main(repairArgs(['--apply', '--child-issue', '2403']), () => row)).toBe(1);
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      spawn.mockRestore();
    }
  });

  test.each([
    ['the parent branch cannot be fetched', 'fetch', 'git fetch origin blackhole/issue-2400 failed'],
    ['the fetched parent head cannot be resolved', 'rev-parse', 'cannot resolve origin/blackhole/issue-2400'],
  ])('restack --apply stops before retargeting when %s', (_name, failing, message) => {
    writeQueue({ '2403': { status: 'ready', pr: 2403, stacked_on: 2400, parent_tip_sha: 'aaa111' } });
    const errors: string[] = [];
    const error = spyOn(console, 'error').mockImplementation((line: string) => void errors.push(line));
    const spawn = spyOn(childProcess, 'spawnSync');
    try {
      const code = main(
        ['restack', '--queue', queuePath(), '--repo-root', dir, '--repo-slug', 'o/r', '--child-issue', '2403', '--parent-issue', '2400', '--apply'],
        () => null,
        (_root, args) => {
          const ok = !args.includes(failing);
          return { ok, code: ok ? 0 : 1, stdout: '', stderr: '' };
        },
      );
      expect(code).toBe(1);
      expect(errors.join('\n')).toContain(message);
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      spawn.mockRestore();
      error.mockRestore();
    }
  });

  test('an unknown subcommand exits 2 rather than doing nothing quietly', () => {
    expect(main(['rebase'])).toBe(2);
  });

  test('a restack dry run prints the plan and exits 0 without touching git or the forge', () => {
    writeQueue({ '2403': { status: 'ready', pr: 2403, stacked_on: 2400, parent_tip_sha: 'aaa111' } });
    expect(main(['restack', '--queue', queuePath(), '--repo-root', dir, '--repo-slug', 'o/r', '--child-issue', '2403', '--parent-issue', '2400'])).toBe(0);
  });

  test('a restack for a child absent from the queue exits 1', () => {
    writeQueue({});
    expect(main(['restack', '--queue', queuePath(), '--repo-root', dir, '--repo-slug', 'o/r', '--child-issue', '2403', '--parent-issue', '2400'])).toBe(1);
  });

  test('a missing required flag exits 2', () => {
    expect(main(['repair', '--queue', queuePath()])).toBe(2);
  });
});

describe('capture CLI (against a real repository, no forge access)', () => {
  let repo: string;
  const queuePath = () => `${repo}/queue.json`;
  const readIssue = () => JSON.parse(fs.readFileSync(queuePath(), 'utf-8')).issues['301'];
  const captureArgs = (extra: string[] = []) => [
    'capture',
    '--queue',
    queuePath(),
    '--repo-root',
    repo,
    '--child-issue',
    '301',
    '--parent-issue',
    '298',
    ...extra,
  ];

  beforeAll(() => {
    repo = makeTempDir('blackhole-stack-capture');
    const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf-8' });
    git('init', '-q', '-b', 'main', '.');
    git('config', 'user.email', 'campaign@example.invalid');
    git('config', 'user.name', 'campaign');
    fs.writeFileSync(`${repo}/base.txt`, 'base\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', childBranchFor(298));
    fs.writeFileSync(`${repo}/parent.txt`, 'p\n');
    git('add', '-A');
    git('commit', '-qm', 'parent work');
    git('checkout', '-q', 'main');
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  const writeQueue = () =>
    fs.writeFileSync(
      queuePath(),
      JSON.stringify({ refreshed_at: '2026-09-04T00:00:00.000Z', issues: { '301': { status: 'ready', pr: 43 } } }, null, 2),
    );

  test('a dry run resolves the parent tip and writes nothing', () => {
    writeQueue();
    expect(main(captureArgs())).toBe(0);
    expect(readIssue().parent_tip_sha).toBeUndefined();
  });

  test('--apply records stacked_on and the 40-char parent tip on the child entry', () => {
    writeQueue();
    expect(main(captureArgs(['--apply']))).toBe(0);
    const issue = readIssue();
    expect(issue.stacked_on).toBe(298);
    expect(issue.parent_tip_sha).toMatch(/^[0-9a-f]{40}$/);
  });

  test('an unresolvable parent branch exits 1 instead of recording a null boundary', () => {
    writeQueue();
    expect(main(captureArgs(['--parent-branch', 'blackhole/issue-does-not-exist', '--apply']))).toBe(1);
    expect(readIssue().parent_tip_sha).toBeUndefined();
  });

  test('a child absent from the queue exits 1 rather than inventing an entry', () => {
    writeQueue();
    const args = captureArgs(['--apply']).map((a) => (a === '301' ? '999' : a));
    expect(main(args)).toBe(1);
  });

  test('calls stacking lossless only when the forge reports that squash is off', () => {
    const printed = (settings: object) => {
      const logs: string[] = [];
      const spies = [
        spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m)),
        spyOn(ghCli, 'runGhApi').mockImplementation(() => ({ status: 0, stdout: JSON.stringify(settings), stderr: '', error: null })),
      ];
      try {
        writeQueue();
        expect(main(captureArgs(['--repo-slug', 'o/r']), () => null)).toBe(0);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      return logs.join('\n');
    };
    expect(printed({ allow_squash_merge: false })).toContain('lossless');
    const unknown = printed({ full_name: 'o/r' });
    expect(unknown).not.toContain('lossless');
    expect(unknown).toContain('did not report');
  });
});

// A real repository standing in for the observed incident: a multi-commit parent branch,
// a child branched off its tip, and a squash-merge that collapses the parent into one commit
// whose patch-id matches none of the originals. Everything below is measured, not asserted from
// the recipe's description.
describe('the replay merge against a squash-merged parent', () => {
  let repo: string;
  let parentTip: string;
  const parentBranch = childBranchFor(1);
  const childBranch = childBranchFor(2);

  const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf-8' });
  const writeFiles = (names: string[], content: string) => {
    for (const name of names) fs.writeFileSync(`${repo}/${name}`, `${content}\n`);
  };
  const commitAll = (message: string) => {
    git('add', '-A');
    git('commit', '-qm', message);
  };

  beforeAll(() => {
    repo = makeTempDir('blackhole-stack-repair');
    git('init', '-q', '-b', 'main', '.');
    git('config', 'user.email', 'campaign@example.invalid');
    git('config', 'user.name', 'campaign');
    writeFiles(['base.txt'], 'base');
    commitAll('base');

    git('checkout', '-qb', parentBranch);
    writeFiles(['parent1.txt', 'parent2.txt', 'parent3.txt'], 'p');
    commitAll('parent work 1');
    writeFiles(['parent1.txt', 'parent4.txt', 'parent5.txt'], 'p revised');
    commitAll('parent work 2');
    parentTip = git('rev-parse', 'HEAD').stdout.trim();

    git('checkout', '-qb', childBranch);
    writeFiles(['child1.txt', 'child2.txt', 'child3.txt', 'child4.txt'], 'c');
    commitAll('child work');

    git('checkout', '-q', 'main');
    git('merge', '--squash', '-q', parentBranch);
    commitAll('parent squashed');
    git('branch', '-qD', parentBranch);
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  test('the child claims the parent files the moment the parent squash-lands', () => {
    expect(changedFileCount(repo, 'main', childBranch, true)).toBe(9);
    expect(changedFileCount(repo, parentTip, childBranch)).toBe(4);
  });

  test('replayMerge restores the child to its pre-merge file count, with one merge commit and no rewrite', () => {
    const before = git('rev-parse', childBranch).stdout.trim();
    const expectedFiles = changedFileCount(repo, parentTip, childBranch);
    const result = replayMerge({ repoRoot: repo, child: childBranch, newBase: 'main', mergeBase: parentTip });
    if (result.status !== 'merged') throw new Error(JSON.stringify(result));

    const observedFiles = changedFileCount(repo, 'main', result.sha, true);
    expect(verifyChildFileCount(expectedFiles, observedFiles)).toEqual({
      ok: true,
      reason: 'changed-file count 4 matches the pre-merge value',
    });
    expect(result.reviewCarry).toBe(true);
    expect(git('merge-base', '--is-ancestor', before, result.sha).status).toBe(0);
    expect(git('rev-list', '--count', '--first-parent', `${before}..${result.sha}`).stdout.trim()).toBe('1');
  });

  test('parent-landed answers from the forge while ancestry says the squashed parent never landed', () => {
    expect(spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', parentTip, 'main']).status).toBe(1);
    const run = (...extra: string[]) => {
      const logs: string[] = [];
      const orig = console.log;
      console.log = (m: string) => logs.push(m);
      try {
        return { code: main(['parent-landed', '--parent-pr', '41', '--repo-slug', 'o/r', ...extra]), logs };
      } finally {
        console.log = orig;
      }
    };
    const merged = run('--parent-state', 'merged');
    expect(merged.code).toBe(0);
    expect(JSON.parse(merged.logs[0])).toMatchObject({ parentPr: 41, state: 'merged', landed: true });
    expect(run('--parent-state', 'open').code).toBe(1);
    expect(run('--parent-state', 'closed-unmerged').code).toBe(4);
    expect(run('--forge', 'gitlab').code).toBe(3);
  });

  test('verifyPublishedReplay measures the published sha, not the local branch', () => {
    const stale = git('rev-parse', childBranch).stdout.trim();
    const expectedFiles = changedFileCount(repo, parentTip, childBranch);
    const result = replayMerge({ repoRoot: repo, child: childBranch, newBase: 'main', mergeBase: parentTip });
    if (result.status !== 'merged') throw new Error(JSON.stringify(result));
    git('branch', '-f', childBranch, stale);
    expect(verifyPublishedReplay(repo, 'main', result.sha, expectedFiles).ok).toBe(true);
    expect(verifyChildFileCount(expectedFiles, changedFileCount(repo, 'main', childBranch, true)).ok).toBe(false);
  });
});

describe('stacked_on_pr edge (restack onto a campaign parent)', () => {
  test('restack bookkeeping makes findStackedChildren return the child', () => {
    const queue = { issues: { '7': { status: 'in-flight', pr: 70 }, '9': { status: 'in-flight', pr: 90, parent_tip_sha: 'aaa' } } };
    const parent = issueOfPr(queue.issues, 70);
    expect(parent).toBe(7);
    expect(issueOfPr(queue.issues, 999)).toBeUndefined();
    recordStackEdge(queue, 9, { stacked_on: parent ?? null, stacked_on_pr: 70, parent_branch: 'blackhole/issue-7', parent_tip_sha: 'bbb' });
    expect(findStackedChildren(queue.issues, 7).map((c) => c.issue)).toEqual([9]);
  });
});

describe('merge-method with unreadable settings', () => {
  test('holds (exit 3) when the PR has open stacked children, instead of a silent squash', () => {
    const dir = makeTempDir('merge-method-hold');
    const queuePath = `${dir}/queue.json`;
    fs.writeFileSync(queuePath, JSON.stringify({ issues: { '7': { status: 'in-flight', pr: 70 }, '9': { status: 'in-flight', pr: 90, stacked_on: 7 } } }));
    const lines: string[] = [];
    const orig = console.log;
    console.log = (m: string) => void lines.push(m);
    try {
      expect(main(['merge-method', '--queue', queuePath, '--repo-slug', 'o/r', '--forge', 'gitlab', '--issue', '7'])).toBe(3);
      expect(JSON.parse(lines[0])).toMatchObject({ hold: true, method: null, openChildren: [9] });
      lines.length = 0;
      expect(main(['merge-method', '--queue', queuePath, '--repo-slug', 'o/r', '--forge', 'gitlab', '--issue', '9'])).toBe(0);
      expect(JSON.parse(lines[0])).toMatchObject({ method: 'squash' });
    } finally {
      console.log = orig;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('parent-landed resolves the parent PR from the queue', () => {
  const withQueue = (issues: object, args: string[]) => {
    const dir = makeTempDir('blackhole-parent-landed');
    const queue = `${dir}/queue.json`;
    fs.writeFileSync(queue, JSON.stringify({ issues }));
    const logs: string[] = [];
    const orig = console.log;
    console.log = (m: string) => logs.push(m);
    try {
      return { code: main(['parent-landed', '--queue', queue, '--repo-slug', 'o/r', '--parent-state', 'merged', ...args]), logs };
    } finally {
      console.log = orig;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('through stacked_on_pr', () => {
    const r = withQueue({ '5': { pr: 55, stacked_on_pr: 99 } }, ['--child-issue', '5']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.logs[0]).parentPr).toBe(99);
  });

  test('through stacked_on to that issue\'s pr', () => {
    const r = withQueue({ '4': { pr: 44 }, '5': { pr: 55, stacked_on: 4 } }, ['--child-issue', '5']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.logs[0]).parentPr).toBe(44);
  });

  test('--parent-state with an inherited object key is a usage error, not a landing', () => {
    const orig = console.error;
    console.error = () => {};
    try {
      expect(main(['parent-landed', '--parent-pr', '1', '--repo-slug', 'o/r', '--parent-state', 'constructor'])).toBe(2);
    } finally {
      console.error = orig;
    }
  });

  test('without --parent-state, a squash row read through the injected fetcher exits 0', () => {
    const logs: string[] = [];
    const orig = console.log;
    console.log = (m: string) => logs.push(m);
    try {
      const row = { state: 'closed', merged: true, merged_at: '2026-01-02T03:04:05Z', merge_commit_sha: 'abc' };
      expect(main(['parent-landed', '--parent-pr', '41', '--repo-slug', 'o/r'], () => row)).toBe(0);
      expect(JSON.parse(logs[0])).toMatchObject({ parentPr: 41, state: 'merged', landed: true, mergeCommitSha: 'abc' });
      expect(main(['parent-landed', '--parent-pr', '41', '--repo-slug', 'o/r'], () => ({ state: 'open' }))).toBe(1);
    } finally {
      console.log = orig;
    }
  });

  test('a child with no parent edge is unreadable (3), not landed', () => {
    expect(withQueue({ '5': { pr: 55 } }, ['--child-issue', '5']).code).toBe(3);
  });
});

describe('Gitea parity: retarget, read-back, CI re-trigger notice and merge settings', () => {
  /** Answers the identity gate, then each `gt api` call with `reply(argv, stdin)`; a non-zero status mirrors `gt api` on a non-2xx. */
  const gtReply = (reply: (argv: string[], input?: string) => { status?: number; stdout?: unknown; stderr?: string }, origin?: string) => {
    gtCli.resetGtIdentityCache();
    return spyOn(childProcess, 'spawnSync').mockImplementation(((_tool: string, argv: string[], options?: { input?: string }) => {
      const base = { pid: 1, output: [], signal: null };
      if (_tool === 'git') return origin ? { ...base, status: 0, stdout: origin, stderr: '' } : { ...base, status: 1, stdout: '', stderr: 'no origin' };
      if (argv[0] === '--version') return { ...base, status: 0, stdout: 'gt version 2.0.0\nhttps://gitea.com/gitea/cli/releases/tag/v2.0.0\n', stderr: '' };
      if (argv[0] === 'auth') return { ...base, status: 0, stdout: '[{"host":"https://host"}]', stderr: '' };
      const r = reply(argv, options?.input);
      return { ...base, status: r.status ?? 0, stdout: JSON.stringify(r.stdout ?? {}), stderr: r.stderr ?? 'HTTP/1.1 200 OK\n' };
    }) as never);
  };
  const giteaPr = (baseRef: string) => ({
    number: 2403,
    title: 't',
    head: { ref: 'blackhole/issue-2403', sha: 'abc' },
    base: { ref: baseRef },
  });
  const captureLogs = <T>(fn: () => T): { value: T; logs: string[] } => {
    const logs: string[] = [];
    const [log, err] = [console.log, console.error];
    console.log = (m: string) => void logs.push(m);
    console.error = (m: string) => void logs.push(m);
    try {
      return { value: fn(), logs };
    } finally {
      console.log = log;
      console.error = err;
    }
  };

  test('stack-repair.ts spawns no gh directly: every forge call goes through the adapter', () => {
    expect(fs.readFileSync(new URL('./stack-repair.ts', import.meta.url), 'utf-8')).not.toMatch(/\brunGh\b/);
  });

  test('a Gitea plan names the gt api PATCH and its read-back, never gh', () => {
    const plan = planRepair(child(), 'main', 'git.example/owner/repo', '/repo', 'gitea');
    expect(plan.commands[1]).toBe(`gt api --host git.example -X PATCH repos/owner/repo/pulls/2403 --input - (stdin ${JSON.stringify({ base: 'main' })})`);
    expect(plan.commands[2]).toBe('gt api --host git.example repos/owner/repo/pulls/2403 (compare .base.ref)');
    const restack = planRestack(child(), 'blackhole/issue-2400', 'owner/repo', '/repo', 'gitea');
    expect([...plan.commands, ...restack.commands].some((c) => c.startsWith('gh '))).toBe(false);
  });

  test('a Gitea retarget PATCHes then reads the base back; equality passes', () => {
    const spy = gtReply((argv) => ({ stdout: argv.includes('PATCH') ? { number: 2403 } : giteaPr('main') }));
    try {
      const { value, logs } = captureLogs(() => retargetAndVerify(child(), 'main', 'host/owner/repo', 'gitea', '/work'));
      expect(value).toBe(true);
      expect(logs).toEqual(['#2403: retarget — base.ref == main']);
      const api = spy.mock.calls.filter((c) => (c[1] as string[])[0] === 'api');
      expect(api[0][1]).toEqual(['api', '-i', '-X', 'PATCH', 'repos/owner/repo/pulls/2403', '--input', '-']);
      expect((api[0][2] as { input?: string }).input).toBe('{"base":"main"}');
      expect(api[1][1]).toEqual(['api', '-i', '-X', 'GET', 'repos/owner/repo/pulls/2403']);
      expect((api[1][2] as { input?: string }).input).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  test('a Gitea retarget is sent to the instance of the checkout it is given', () => {
    const spy = gtReply((argv) => ({ stdout: argv.includes('PATCH') ? { number: 2403 } : giteaPr('main') }), 'https://host/owner/repo.git');
    try {
      expect(captureLogs(() => retargetAndVerify(child(), 'main', 'owner/repo', 'gitea', '/work')).value).toBe(true);
      const calls = spy.mock.calls as unknown as Array<[string, string[], { env?: NodeJS.ProcessEnv }]>;
      expect(calls.find(([tool]) => tool === 'git')?.[1]).toEqual(['-C', '/work', 'remote', 'get-url', 'origin']);
      expect(calls.filter(([, argv]) => argv[0] === 'api').map(([, , options]) => options.env?.GITEA_CLI_HOST)).toEqual(['https://host', 'https://host']);
    } finally {
      spy.mockRestore();
      gtCli.resetGtIdentityCache();
    }
  });

  test('a Gitea retarget whose read-back base differs is reported as a failure', () => {
    const spy = gtReply((argv) => ({ stdout: argv.includes('PATCH') ? { number: 2403 } : giteaPr('blackhole/issue-2400') }));
    try {
      const { value, logs } = captureLogs(() => retargetAndVerify(child(), 'main', 'owner/repo', 'gitea', '/work'));
      expect(value).toBe(false);
      expect(logs.join('\n')).toContain('retarget did not apply — base.ref is "blackhole/issue-2400", expected "main"');
    } finally {
      spy.mockRestore();
    }
  });

  test('a Gitea retarget whose PATCH fails is a failure, not an exception', () => {
    const spy = gtReply(() => ({ status: 1, stdout: { message: 'nope' }, stderr: 'HTTP/1.1 422 Unprocessable Entity\nError: validation failed (HTTP 422 PATCH /api/v1/repos/owner/repo/pulls/2403)\n' }));
    try {
      const { value, logs } = captureLogs(() => retargetAndVerify(child(), 'main', 'owner/repo', 'gitea', '/work'));
      expect(value).toBe(false);
      expect(logs.join('\n')).toContain('HTTP 422');
    } finally {
      spy.mockRestore();
    }
  });

  const ghPr = (baseRef: string) => ({
    number: 2403,
    title: 't',
    state: 'open',
    head: { ref: 'blackhole/issue-2403', sha: 'abc' },
    base: { ref: baseRef },
  });

  test('a GitHub retarget PATCHes then reads the base back; equality passes', () => {
    const spy = spyOn(ghCli, 'runGhApi').mockImplementation((method: string) => ({
      status: 0,
      stdout: JSON.stringify(method === 'PATCH' ? { number: 2403 } : ghPr('main')),
      stderr: '',
      error: null,
    }));
    try {
      const { value, logs } = captureLogs(() => retargetAndVerify(child(), 'main', 'owner/repo', 'github', '/work'));
      expect(value).toBe(true);
      expect(logs).toEqual(['#2403: retarget — base.ref == main']);
      const calls = spy.mock.calls.map((c) => [c[0], c[1], c[2]]);
      expect(calls).toEqual([
        ['PATCH', 'repos/owner/repo/pulls/2403', { base: 'main' }],
        ['GET', 'repos/owner/repo/pulls/2403', undefined],
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  test('a GitHub retarget whose PATCH errors fails closed without reading the base back', () => {
    const spy = spyOn(ghCli, 'runGhApi').mockReturnValue({
      status: 1,
      stdout: '',
      stderr: 'gh: Validation Failed (HTTP 422)',
      error: null,
    });
    try {
      const { value, logs } = captureLogs(() => retargetAndVerify(child(), 'main', 'owner/repo', 'github', '/work'));
      expect(value).toBe(false);
      expect(logs).toEqual(['#2403: retarget failed — base not read back: gh: Validation Failed (HTTP 422)']);
      expect(spy.mock.calls.map((c) => c[0])).toEqual(['PATCH']);
    } finally {
      spy.mockRestore();
    }
  });

  test('the ci-retrigger notice is pinned per landing kind on Gitea and absent on GitHub', () => {
    const noPush =
      'ci-retrigger: #2403 retargeted to main with no push (retarget-only) — Gitea does not re-run CI on a base change; ' +
      'push blackhole/issue-2403 to re-trigger it (this script calls no re-run endpoint)';
    expect(ciRetriggerNotice('gitea', child(), 'main', 'retarget-only', null)).toBe(noPush);
    expect(ciRetriggerNotice('gitea', child(), 'main', 'replay', 'f00d')).toBe(
      'ci-retrigger: #2403 retargeted to main and pushed f00d (replay) — that push re-triggers CI; nothing else to do',
    );
    expect(ciRetriggerNotice('gitea', child(), 'blackhole/issue-2400', 'restack', 'beef')).toBe(
      'ci-retrigger: #2403 retargeted to blackhole/issue-2400 and pushed beef (restack) — that push re-triggers CI; nothing else to do',
    );
    expect(ciRetriggerNotice('gitea', child(), 'main', 'replay', null)).toContain('with no push (replay)');
    for (const action of ['retarget-only', 'replay', 'restack'] as const) {
      expect(ciRetriggerNotice('github', child(), 'main', action, null)).toBeNull();
    }
  });

  const mergeMethodOn = (settings: Record<string, boolean>, issue: string) => {
    const dir = makeTempDir('merge-method-gitea');
    const queuePath = `${dir}/queue.json`;
    fs.writeFileSync(queuePath, JSON.stringify({ issues: { '7': { status: 'in-flight', pr: 70 }, '9': { status: 'in-flight', pr: 90, stacked_on: 7 } } }));
    const spy = gtReply(() => ({ stdout: settings }));
    try {
      const { value, logs } = captureLogs(() => main(['merge-method', '--queue', queuePath, '--repo-slug', 'host/owner/repo', '--forge', 'gitea', '--issue', issue]));
      expect(spy.mock.calls.find((c) => (c[1] as string[])[0] === 'api')?.[1]).toEqual(['api', '-i', '-X', 'GET', 'repos/owner/repo']);
      return { code: value, choice: JSON.parse(logs[0]) };
    } finally {
      spy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('merge-method reads Gitea allow_merge_commits: a parent with open children merges with a merge commit', () => {
    const { code, choice } = mergeMethodOn({ allow_squash_merge: true, allow_merge_commits: true, allow_rebase: true }, '7');
    expect(code).toBe(0);
    expect(choice).toMatchObject({ method: 'merge', openChildren: [9] });
  });

  test('merge-method reads Gitea allow_rebase: a rebase-only repo merges by rebase', () => {
    const { code, choice } = mergeMethodOn({ allow_squash_merge: false, allow_merge_commits: false, allow_rebase: true }, '9');
    expect(code).toBe(0);
    expect(choice).toMatchObject({ method: 'rebase' });
  });

  test('merge-method on a Gitea squash-only repo squashes even with open children', () => {
    const { choice } = mergeMethodOn({ allow_squash_merge: true, allow_merge_commits: false, allow_rebase: false }, '7');
    expect(choice).toMatchObject({ method: 'squash' });
  });
});

describe('deriveParentTips (pure)', () => {
  const HEAD = 'a'.repeat(40);
  const merged = { state: 'closed', merged: true, merged_at: '2026-01-02T03:04:05Z', head: { sha: HEAD } };
  const issues: QueueIssues = { '1': { status: 'merged', pr: 41 }, '2': { status: 'ready', pr: 42, stacked_on: 1 } };

  test('a child with no recorded tip takes the merged parent PR head, flagged as derived', () => {
    const asked: number[] = [];
    const [derived] = deriveParentTips([child({ issue: 2, pr: 42, parentTipSha: null })], issues, 1, 'github', 'o/r', (_f, _r, pr) => {
      asked.push(pr);
      return merged;
    });
    expect(asked).toEqual([41]);
    expect(derived).toMatchObject({ parentTipSha: HEAD, tipSource: 'merged-parent-head', parentPr: 41 });
  });

  test('a recorded tip wins; the parent head is attached only so the repair can cross-check it', () => {
    const recorded = child({ issue: 2, parentTipSha: 'b'.repeat(40) });
    const [kept] = deriveParentTips([recorded], issues, 1, 'github', 'o/r', () => merged);
    expect(kept).toMatchObject({ parentTipSha: 'b'.repeat(40), parentHead: HEAD, parentPr: 41 });
    expect(kept.tipSource).toBeUndefined();
  });

  test('a recorded tip stays untouched when the parent head cannot be read', () => {
    const recorded = child({ issue: 2, parentTipSha: 'b'.repeat(40) });
    expect(deriveParentTips([recorded], issues, 1, 'github', 'o/r', () => null)[0]).toMatchObject({ parentTipSha: 'b'.repeat(40), parentHead: null });
  });

  test('a child with no parent PR, or an unreadable parent head, stays null so the plan refuses', () => {
    const orphan: QueueIssues = { '2': { status: 'ready', pr: 42, stacked_on: 1 } };
    expect(deriveParentTips([child({ issue: 2, parentTipSha: null })], orphan, 1, 'github', 'o/r', () => merged)[0].parentTipSha).toBeNull();
    expect(deriveParentTips([child({ issue: 2, parentTipSha: null })], issues, 1, 'github', 'o/r', () => null)[0].parentTipSha).toBeNull();
  });

  test('stacked_on_pr names the parent PR when the parent has no queue issue', () => {
    expect(parentPrOf({ '2': { stacked_on_pr: 99 } }, 2, 1)).toBe(99);
  });

  test('memoizes parent PR head fetches across sibling children for both resolved and null responses (#3250)', () => {
    const siblings: QueueIssues = {
      '1': { status: 'merged', pr: 41 },
      '2': { status: 'ready', pr: 42, stacked_on: 1 },
      '3': { status: 'ready', pr: 43, stacked_on: 1 },
      '4': { status: 'ready', pr: 44, stacked_on_pr: 99 },
      '5': { status: 'ready', pr: 45, stacked_on_pr: 99 },
    };
    const asked: number[] = [];
    const out = deriveParentTips(
      [
        child({ issue: 2, pr: 42, parentTipSha: null }),
        child({ issue: 3, pr: 43, parentTipSha: 'b'.repeat(40) }),
        child({ issue: 4, pr: 44, parentTipSha: null }),
        child({ issue: 5, pr: 45, parentTipSha: null }),
      ],
      siblings,
      1,
      'github',
      'o/r',
      (_f, _r, pr) => {
        asked.push(pr);
        return pr === 41 ? merged : null;
      },
    );
    expect(asked).toEqual([41, 99]);
    expect(out[0]).toMatchObject({ issue: 2, parentTipSha: HEAD, tipSource: 'merged-parent-head', parentPr: 41, parentHead: HEAD });
    expect(out[1]).toMatchObject({ issue: 3, parentTipSha: 'b'.repeat(40), parentPr: 41, parentHead: HEAD });
    expect(out[2]).toMatchObject({ issue: 4, parentTipSha: null });
    expect(out[3]).toMatchObject({ issue: 5, parentTipSha: null });
  });
});

// The squash-replay recovery with no captured tip: a squashed parent, its branch deleted, a child
// with commits of its own. Origin keeps refs/pull/41/head, as a forge does after a merge.
describe('repair derives the merge base from the merged parent PR head', () => {
  const parentBranch = childBranchFor(1);
  const childBranch = childBranchFor(2);
  let root: string;
  let origin: string;
  let work: string;
  let parentTip: string;
  let queuePath: string;

  const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' });
  const writeFile = (name: string, content: string) => fs.writeFileSync(`${work}/${name}`, `${content}\n`);
  const commit = (message: string) => {
    git(work, 'add', '-A');
    git(work, 'commit', '-qm', message);
  };
  const quiet = <T>(fn: () => T): { value: T; logs: string[] } => {
    const logs: string[] = [];
    const [log, err] = [console.log, console.error];
    console.log = (m: string) => void logs.push(m);
    console.error = (m: string) => void logs.push(m);
    try {
      return { value: fn(), logs };
    } finally {
      console.log = log;
      console.error = err;
    }
  };

  let parentTip1: string;
  let child3Branch: string;
  type Scene = { conflict?: boolean; diverged?: boolean; twoChildren?: boolean };

  // The child is cut at the parent's FIRST commit, so the merge base is an earlier parent commit and
  // not the head: a derivation that simply used the head would pass a head-cut fixture by accident.
  const build = ({ conflict = false, diverged = false, twoChildren = false }: Scene = {}) => {
    root = makeTempDir('blackhole-stack-derive');
    origin = `${root}/origin.git`;
    work = `${root}/work`;
    child3Branch = childBranchFor(3);
    git(root, 'init', '-q', '--bare', '-b', 'main', origin);
    git(root, 'init', '-q', '-b', 'main', work);
    git(work, 'config', 'user.email', 'campaign@example.invalid');
    git(work, 'config', 'user.name', 'campaign');
    git(work, 'remote', 'add', 'origin', origin);
    writeFile('base.txt', 'base');
    writeFile('shared.txt', 'shared base');
    commit('base');
    git(work, 'push', '-q', 'origin', 'main');

    git(work, 'checkout', '-qb', parentBranch);
    writeFile('parent1.txt', 'p');
    writeFile('parent2.txt', 'p');
    commit('parent work 1');
    parentTip1 = git(work, 'rev-parse', 'HEAD').stdout.trim();
    writeFile('parent1.txt', 'p revised');
    commit('parent work 2');
    parentTip = git(work, 'rev-parse', 'HEAD').stdout.trim();
    git(work, 'push', '-q', 'origin', `${parentBranch}`);

    git(work, 'checkout', '-qb', childBranch, parentTip1);
    writeFile('child1.txt', 'c');
    writeFile('child2.txt', 'c');
    if (conflict) writeFile('shared.txt', 'shared from child');
    commit('child work');
    git(work, 'push', '-q', 'origin', childBranch);
    if (twoChildren) {
      git(work, 'checkout', '-qb', child3Branch, parentTip1);
      writeFile('child3a.txt', 'c');
      writeFile('child3b.txt', 'c');
      commit('second child work');
      git(work, 'push', '-q', 'origin', child3Branch);
    }

    git(work, 'checkout', '-q', 'main');
    if (diverged) {
      // The parent's author rebased onto a newer trunk and force-pushed before the squash: the head
      // the forge keeps shares nothing with the child except the old trunk.
      writeFile('trunk.txt', 'trunk moved');
      commit('trunk moves');
      git(work, 'push', '-q', 'origin', 'main');
      git(work, 'checkout', '-q', parentBranch);
      git(work, 'rebase', '-q', 'main');
      parentTip = git(work, 'rev-parse', 'HEAD').stdout.trim();
      git(work, 'push', '-qf', 'origin', parentBranch);
      git(work, 'checkout', '-q', 'main');
    }
    git(work, 'merge', '--squash', '-q', parentBranch);
    if (conflict) writeFile('shared.txt', 'shared from main');
    commit('parent squashed');
    git(work, 'push', '-q', 'origin', 'main');

    // The forge keeps the PR head ref after the merge; the branch itself is deleted.
    git(origin, 'update-ref', 'refs/pull/41/head', parentTip);
    git(work, 'push', '-q', 'origin', '--delete', parentBranch);
    git(work, 'branch', '-qD', parentBranch);
    git(work, 'checkout', '-q', childBranch);

    queuePath = `${root}/queue.json`;
    fs.writeFileSync(
      queuePath,
      JSON.stringify({
        issues: {
          '1': { status: 'merged', pr: 41 },
          '2': { status: 'ready', pr: 42, stacked_on: 1 },
          ...(twoChildren ? { '3': { status: 'ready', pr: 43, stacked_on: 1 } } : {}),
        },
      }),
    );
  };

  const runRepair = (childIssue = '2', gitRunner?: GitRunner, extra: string[] = []) => {
    const mergedParent = { state: 'closed', merged: true, merged_at: '2026-01-02T03:04:05Z', head: { sha: parentTip } };
    const gh = spyOn(ghCli, 'runGhApi').mockImplementation((method: string) => ({
      status: 0,
      stdout: JSON.stringify(
        method === 'PATCH' ? { number: 42 } : { number: 42, state: 'open', head: { ref: childBranch, sha: 'abc' }, base: { ref: 'main' } },
      ),
      stderr: '',
      error: null,
    }));
    try {
      return quiet(() =>
        main(
          ['repair', '--queue', queuePath, '--repo-root', work, '--repo-slug', 'o/r', '--base', 'main', '--parent-issue', '1', '--child-issue', childIssue, '--apply', ...extra],
          () => mergedParent,
          gitRunner,
        ),
      );
    } finally {
      gh.mockRestore();
    }
  };

  const afterEachScene = () => fs.rmSync(root, { recursive: true, force: true });

  test('replays the squash onto the child with the parent PR head as merge base and pushes one commit', () => {
    build();
    try {
      const before = git(origin, 'rev-parse', childBranch).stdout.trim();
      const { value, logs } = runRepair();
      expect(parentTip1).not.toBe(parentTip);
      expect(logs.join('\n')).toContain(`merge base ${parentTip1} derived from parent PR #41 head ${parentTip}`);
      expect(value).toBe(0);

      const after = git(origin, 'rev-parse', childBranch).stdout.trim();
      expect(after).not.toBe(before);
      expect(git(origin, 'rev-list', '--count', '--first-parent', `${before}..${after}`).stdout.trim()).toBe('1');
      expect(git(origin, 'merge-base', '--is-ancestor', before, after).status).toBe(0);
      expect(changedFileCount(work, 'main', after, true)).toBe(2);
    } finally {
      afterEachScene();
    }
  });

  test('a conflicting overlap with the landed work stops with nothing pushed', () => {
    build({ conflict: true });
    try {
      const before = git(origin, 'rev-parse', childBranch).stdout.trim();
      const { value, logs } = runRepair();
      expect(value).toBe(1);
      expect(logs.join('\n')).toContain('replay conflict');
      expect(git(origin, 'rev-parse', childBranch).stdout.trim()).toBe(before);
    } finally {
      afterEachScene();
    }
  });

  test('a parent head that did not fetch refuses with a reason and pushes nothing', () => {
    build();
    try {
      git(origin, 'update-ref', '-d', 'refs/pull/41/head');
      const before = git(origin, 'rev-parse', childBranch).stdout.trim();
      const { value, logs } = runRepair();
      expect(value).toBe(1);
      expect(logs.join('\n')).toContain('refs/pull/41/head did not fetch');
      expect(git(origin, 'rev-parse', childBranch).stdout.trim()).toBe(before);
    } finally {
      afterEachScene();
    }
  });

  test('on Gitea, a pull ref that does not exist keeps the refusal and pushes nothing', () => {
    build();
    try {
      git(origin, 'update-ref', '-d', 'refs/pull/41/head');
      const before = git(origin, 'rev-parse', childBranch).stdout.trim();
      const { value, logs } = runRepair('2', undefined, ['--forge', 'gitea']);
      expect(value).toBe(1);
      expect(logs.join('\n')).toContain('no merge base can be derived from parent PR #41');
      expect(git(origin, 'rev-parse', childBranch).stdout.trim()).toBe(before);
    } finally {
      afterEachScene();
    }
  });

  test('a parent rebased and force-pushed before the squash is refused naming both SHAs, with nothing pushed', () => {
    build({ diverged: true });
    try {
      const before = git(origin, 'rev-parse', childBranch).stdout.trim();
      const { value, logs } = runRepair();
      const text = logs.join('\n');
      expect(value).toBe(1);
      expect(text).toContain(parentTip);
      expect(text).toMatch(/derived merge base [0-9a-f]{40}/);
      expect(text).not.toContain('Repaired');
      expect(git(origin, 'rev-parse', childBranch).stdout.trim()).toBe(before);
    } finally {
      afterEachScene();
    }
  });

  test('a recorded tip that is not an ancestor of the fetched parent head is refused, naming both SHAs', () => {
    build();
    try {
      const stray = git(work, 'rev-parse', 'main').stdout.trim();
      const queue = JSON.parse(fs.readFileSync(queuePath, 'utf-8'));
      queue.issues['2'].parent_tip_sha = stray;
      fs.writeFileSync(queuePath, JSON.stringify(queue));
      const before = git(origin, 'rev-parse', childBranch).stdout.trim();
      const { value, logs } = runRepair();
      expect(value).toBe(1);
      expect(logs.join('\n')).toContain(stray);
      expect(logs.join('\n')).toContain(parentTip);
      expect(git(origin, 'rev-parse', childBranch).stdout.trim()).toBe(before);
    } finally {
      afterEachScene();
    }
  });

  test('a recorded tip behind the parent head stays the merge base', () => {
    build();
    try {
      const queue = JSON.parse(fs.readFileSync(queuePath, 'utf-8'));
      queue.issues['2'].parent_tip_sha = parentTip1;
      fs.writeFileSync(queuePath, JSON.stringify(queue));
      const { value, logs } = runRepair();
      expect(value).toBe(0);
      expect(logs.join('\n')).not.toContain('derived from parent PR');
    } finally {
      afterEachScene();
    }
  });

  test('refuses a dash-leading base before any git fetch', () => {
    const badBase = '-oFoo';
    build();
    try {
      const calls: string[][] = [];
      const recording: GitRunner = (repoRoot, args, input) => {
        calls.push(args);
        return realGit(repoRoot, args, input);
      };
      const { value, logs } = runRepair('2', recording, ['--base', badBase]);
      expect(value).not.toBe(0);
      expect(calls.filter((args) => args.includes(badBase))).toEqual([]);
      expect(logs.join('\n')).toContain(`refusing branch starting with '-': ${badBase}`);
    } finally {
      afterEachScene();
    }
  });

  test('restack refuses a dash-leading --parent-branch before git fetch', () => {
    build();
    try {
      const { value, logs } = quiet(() =>
        main(['restack', '--queue', queuePath, '--repo-root', work, '--repo-slug', 'o/r', '--child-issue', '2', '--parent-branch', '-oFoo', '--apply']),
      );
      expect(value).toBe(1);
      expect(logs.join('\n')).toContain("refusing branch starting with '-': -oFoo");
    } finally {
      afterEachScene();
    }
  });

  test('two stacked children are each repaired with exactly one push, through an injected git runner', () => {
    build({ twoChildren: true });
    try {
      const pushes: string[] = [];
      const counting: GitRunner = (repoRoot, args, input) => {
        if (args[0] === 'push') pushes.push(args[2]);
        return realGit(repoRoot, args, input);
      };
      expect(runRepair('2', counting).value).toBe(0);
      git(work, 'checkout', '-q', child3Branch);
      expect(runRepair('3', counting).value).toBe(0);

      expect(pushes).toHaveLength(2);
      expect(pushes.map((p) => p.split(':refs/heads/')[1])).toEqual([childBranch, child3Branch]);
      for (const branch of [childBranch, child3Branch]) {
        expect(git(origin, 'rev-list', '--count', '--first-parent', `${branch}~1..${branch}`).stdout.trim()).toBe('1');
      }
    } finally {
      afterEachScene();
    }
  });
});

describe('G1: a native stack member is never retargeted', () => {
  const campaignDir = (stackApi: string | null): string => {
    const dir = makeTempDir('stack-repair-g1-');
    if (stackApi !== null) fs.writeFileSync(`${dir}/run-context.json`, JSON.stringify({ stack_api: { status: stackApi, reason: null } }));
    return dir;
  };
  const stacksRow = (member: number) => [{ number: 7, open: true, base: { ref: 'main' }, pull_requests: [{ number: member, state: 'open', head: { ref: 'f', sha: 's' } }] }];
  const run = (stackApi: string | null, reply: (method: string, endpoint: string) => { status?: number; stdout?: unknown; stderr?: string }) => {
    const calls: string[] = [];
    const spy = spyOn(ghCli, 'runGhApi').mockImplementation((method: string, endpoint: string) => {
      calls.push(`${method} ${endpoint.split('?')[0]}`);
      const r = reply(method, endpoint);
      return { status: r.status ?? 0, stdout: JSON.stringify(r.stdout ?? {}), stderr: r.stderr ?? '', error: null } as never;
    });
    const errors: string[] = [];
    const err = console.error;
    console.error = (m: string) => void errors.push(m);
    try {
      return { ok: retargetAndVerify(child(), 'main', 'owner/repo', 'github', '/work', nativeRetargetGuard(campaignDir(stackApi))), calls, errors };
    } finally {
      console.error = err;
      spy.mockRestore();
    }
  };
  const patchOk = (method: string, endpoint: string) => ({
    stdout: endpoint.includes('/stacks') ? stacksRow(2403) : method === 'PATCH' ? { number: 2403 } : { number: 2403, state: 'open', head: { ref: 'x', sha: 'a' }, base: { ref: 'main' } },
  });

  test('a member of an open stack is refused with no PATCH call', () => {
    const r = run('available', patchOk);
    expect(r.ok).toBe(false);
    expect(r.calls).toEqual(['GET repos/owner/repo/stacks']);
    expect(r.errors.join('\n')).toContain('native stack #7');
  });

  test('a PR outside every stack is retargeted as before', () => {
    const r = run('available', (method, endpoint) => (endpoint.includes('/stacks') ? { stdout: stacksRow(999) } : patchOk(method, endpoint)));
    expect(r.ok).toBe(true);
    expect(r.calls).toContain('PATCH repos/owner/repo/pulls/2403');
  });

  test('a failed stack read refuses the retarget instead of assuming no stack', () => {
    const r = run('available', (_m, endpoint) => (endpoint.includes('/stacks') ? { status: 1, stderr: 'HTTP 403' } : patchOk('PATCH', endpoint)));
    expect(r.ok).toBe(false);
    expect(r.calls.some((c) => c.startsWith('PATCH'))).toBe(false);
  });

  test('stack_api unknown, unavailable or unrecorded reads no stacks and behaves exactly as before', () => {
    for (const recorded of ['unknown', 'unavailable', null]) {
      const r = run(recorded, patchOk);
      expect(r.calls.some((c) => c.includes('/stacks'))).toBe(false);
      expect(r.calls[0]).toBe('PATCH repos/owner/repo/pulls/2403');
    }
  });
});

describe('lane-prefixed branches & PR head.ref resolution (#2096)', () => {
  const quiet = <T>(fn: () => T): { value: T; logs: string[] } => {
    const logs: string[] = [];
    const [log, err] = [console.log, console.error];
    console.log = (m: string) => void logs.push(m);
    console.error = (m: string) => void logs.push(m);
    try {
      return { value: fn(), logs };
    } finally {
      console.log = log;
      console.error = err;
    }
  };

  test('findStackedChildren resolves lane from labels in pure mode and prefers readPrHeadRef when allowForge is true', () => {
    const issues: QueueIssues = {
      '2066': { status: 'ready', pr: 2070, stacked_on: 2065, parent_tip_sha: 'aaa111', labels: ['in-progress:antigravity'] },
      '2067': { status: 'ready', pr: 2071, stacked_on: 2065, parent_tip_sha: 'bbb222', labels: ['agent:cursor'] },
      '2068': { status: 'ready', pr: 2072, stacked_on: 2065, parent_tip_sha: 'ccc333' },
    };
    expect(findStackedChildren(issues, 2065).map((c) => c.branch)).toEqual([
      'antigravity/issue-2066',
      'cursor/issue-2067',
      'blackhole/issue-2068',
    ]);

    let fetched = 0;
    const fetchRow = (_f: unknown, _r: string, pr: number) => {
      fetched++;
      return pr === 2070 ? { head: { ref: 'codex/issue-2066-override' } } : null;
    };
    expect(
      findStackedChildren(issues, 2065, { repoSlug: 'o/r', forge: 'github', fetchRow, allowForge: false }).map((c) => c.branch),
    ).toEqual(['antigravity/issue-2066', 'cursor/issue-2067', 'blackhole/issue-2068']);
    expect(fetched).toBe(0);

    expect(
      findStackedChildren(issues, 2065, { repoSlug: 'o/r', forge: 'github', fetchRow, allowForge: true }).map((c) => c.branch),
    ).toEqual(['codex/issue-2066-override', 'cursor/issue-2067', 'blackhole/issue-2068']);
    expect(fetched).toBe(3);

    const askedPrs: number[] = [];
    const trackingFetch = (_f: unknown, _r: string, pr: number) => {
      askedPrs.push(pr);
      return pr === 2070 ? { head: { ref: 'codex/issue-2066-override' } } : null;
    };
    expect(
      findStackedChildren(issues, 2065, { repoSlug: 'o/r', forge: 'github', fetchRow: trackingFetch, allowForge: true, onlyIssue: 2066 }).map(
        (c) => ({ issue: c.issue, branch: c.branch }),
      ),
    ).toEqual([{ issue: 2066, branch: 'codex/issue-2066-override' }]);
    expect(askedPrs).toEqual([2070]);
  });

  test('capture resolves parent branch from queue labels or readPrHeadRef and falls back to origin/<parentBranch>', () => {
    const repo = makeTempDir('blackhole-capture-lane');
    try {
      const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf-8' });
      git('init', '-q', '-b', 'main', '.');
      git('config', 'user.email', 'campaign@example.invalid');
      git('config', 'user.name', 'campaign');
      fs.writeFileSync(`${repo}/base.txt`, 'base\n');
      git('add', '-A');
      git('commit', '-qm', 'base');

      git('checkout', '-qb', 'antigravity/issue-298');
      fs.writeFileSync(`${repo}/p1.txt`, 'p1\n');
      git('add', '-A');
      git('commit', '-qm', 'antigravity parent');
      const localTip = git('rev-parse', 'HEAD').stdout.trim();

      git('checkout', '-q', 'main');
      git('checkout', '-qb', 'tmp-remote');
      fs.writeFileSync(`${repo}/p2.txt`, 'p2\n');
      git('add', '-A');
      git('commit', '-qm', 'cursor parent');
      const remoteTip = git('rev-parse', 'HEAD').stdout.trim();
      git('update-ref', 'refs/remotes/origin/cursor/issue-299', remoteTip);
      git('checkout', '-q', 'main');
      git('branch', '-qD', 'tmp-remote');

      const queuePath = `${repo}/queue.json`;
      fs.writeFileSync(
        queuePath,
        JSON.stringify({
          refreshed_at: '2026-09-04T00:00:00.000Z',
          issues: {
            '298': { status: 'in-flight', pr: 1298, labels: ['in-progress:antigravity'] },
            '299': { status: 'in-flight', pr: 1299 },
            '301': { status: 'ready', pr: 1301 },
          },
        }),
      );

      const r1 = quiet(() =>
        main(['capture', '--queue', queuePath, '--repo-root', repo, '--child-issue', '301', '--parent-issue', '298', '--apply']),
      );
      expect(r1.value).toBe(0);
      expect(r1.logs.join('\n')).toContain(`parent_tip_sha = ${localTip} (antigravity/issue-298)`);

      const r2 = quiet(() =>
        main(
          ['capture', '--queue', queuePath, '--repo-root', repo, '--child-issue', '301', '--parent-issue', '299', '--repo-slug', 'o/r', '--apply'],
          (_f, _r, pr) => (pr === 1299 ? { head: { ref: 'cursor/issue-299' } } : null),
        ),
      );
      expect(r2.value).toBe(0);
      expect(r2.logs.join('\n')).toContain(`parent_tip_sha = ${remoteTip} (cursor/issue-299)`);
      const saved = JSON.parse(fs.readFileSync(queuePath, 'utf-8')).issues['301'];
      expect(saved.parent_tip_sha).toBe(remoteTip);
      expect(saved.stacked_on).toBe(299);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('restack dry-run resolves lane-prefixed branches with zero git/forge I/O and honors --child-branch and injected fetchRow', () => {
    const dir = makeTempDir('blackhole-restack-lane');
    const spawnSpy = spyOn(childProcess, 'spawnSync');
    try {
      const queuePath = `${dir}/queue.json`;
      fs.writeFileSync(
        queuePath,
        JSON.stringify({
          issues: {
            '2400': { status: 'in-flight', pr: 10, labels: ['in-progress:antigravity'] },
            '2403': { status: 'ready', pr: 11, labels: ['in-progress:cursor'], parent_tip_sha: 'aaa111' },
          },
        }),
      );

      const dry = quiet(() =>
        main(['restack', '--queue', queuePath, '--repo-root', dir, '--repo-slug', 'o/r', '--child-issue', '2403', '--parent-issue', '2400']),
      );
      expect(dry.value).toBe(0);
      expect(dry.logs.join('\n')).toContain('git -C ' + dir + ' fetch origin antigravity/issue-2400');
      expect(dry.logs.join('\n')).toContain('gh api -X PATCH repos/o/r/pulls/11 -f base=antigravity/issue-2400');
      expect(dry.logs.join('\n')).toContain('push origin <merge-commit>:refs/heads/cursor/issue-2403');
      expect(spawnSpy).not.toHaveBeenCalled();

      const overridden = quiet(() =>
        main([
          'restack',
          '--queue',
          queuePath,
          '--repo-root',
          dir,
          '--repo-slug',
          'o/r',
          '--child-issue',
          '2403',
          '--parent-issue',
          '2400',
          '--child-branch',
          'codex/issue-2403-alt',
        ]),
      );
      expect(overridden.value).toBe(0);
      expect(overridden.logs.join('\n')).toContain('push origin <merge-commit>:refs/heads/codex/issue-2403-alt');

      const fetched = quiet(() =>
        main(
          ['restack', '--queue', queuePath, '--repo-root', dir, '--repo-slug', 'o/r', '--child-issue', '2403', '--parent-issue', '2400'],
          (_f, _r, pr) =>
            pr === 10
              ? { head: { ref: 'antigravity/issue-2400-head' } }
              : pr === 11
                ? { head: { ref: 'cursor/issue-2403-head' } }
                : null,
        ),
      );
      expect(fetched.value).toBe(0);
      expect(fetched.logs.join('\n')).toContain('base=antigravity/issue-2400-head');
      expect(fetched.logs.join('\n')).toContain(':refs/heads/cursor/issue-2403-head');

      const externalPr = quiet(() =>
        main(
          ['restack', '--queue', queuePath, '--repo-root', dir, '--repo-slug', 'o/r', '--child-issue', '2403', '--parent-pr', '999'],
          (_f, _r, pr) => (pr === 999 ? { head: { ref: 'feat/external-parent' } } : null),
        ),
      );
      expect(externalPr.value).toBe(0);
      expect(externalPr.logs.join('\n')).toContain('base=feat/external-parent');

      // Matching stacked_on uses recorded parent_branch in dry-run; mismatched stacked_on ignores it.
      const edgeQueue = `${dir}/queue-edge.json`;
      fs.writeFileSync(
        edgeQueue,
        JSON.stringify({
          issues: {
            '2400': { status: 'in-flight', pr: 10 },
            '2401': { status: 'in-flight', pr: 12 },
            '2403': { status: 'ready', pr: 11, stacked_on: 2400, parent_branch: 'antigravity/issue-2400-saved' },
          },
        }),
      );
      const matchingEdge = quiet(() =>
        main(['restack', '--queue', edgeQueue, '--repo-root', dir, '--repo-slug', 'o/r', '--child-issue', '2403', '--parent-issue', '2400']),
      );
      expect(matchingEdge.value).toBe(0);
      expect(matchingEdge.logs.join('\n')).toContain('base=antigravity/issue-2400-saved');

      const mismatchedEdge = quiet(() =>
        main(['restack', '--queue', edgeQueue, '--repo-root', dir, '--repo-slug', 'o/r', '--child-issue', '2403', '--parent-issue', '2401']),
      );
      expect(mismatchedEdge.value).toBe(0);
      expect(mismatchedEdge.logs.join('\n')).toContain('base=blackhole/issue-2401');
    } finally {
      spawnSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('repair dry-run without --apply and without fetchRow makes zero git/forge calls and resolves child lane from labels', () => {
    const dir = makeTempDir('blackhole-repair-dry');
    const spawnSpy = spyOn(childProcess, 'spawnSync');
    try {
      const queuePath = `${dir}/queue.json`;
      fs.writeFileSync(
        queuePath,
        JSON.stringify({
          issues: {
            '2400': { status: 'merged' },
            '2403': { status: 'ready', pr: 11, stacked_on: 2400, parent_tip_sha: 'aaa111', labels: ['in-progress:antigravity'] },
          },
        }),
      );
      const dry = quiet(() =>
        main(['repair', '--queue', queuePath, '--repo-root', dir, '--repo-slug', 'o/r', '--base', 'main', '--parent-issue', '2400']),
      );
      expect(dry.value).toBe(0);
      expect(dry.logs.join('\n')).toContain(':refs/heads/antigravity/issue-2403');
      expect(spawnSpy).not.toHaveBeenCalled();
    } finally {
      spawnSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('repair --apply and restack --apply operate on antigravity/issue-N branches with injected fetchRow and git runner', () => {
    const root = makeTempDir('blackhole-lane-apply');
    const origin = `${root}/origin.git`;
    const work = `${root}/work`;
    const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' });
    let ghSpy: ReturnType<typeof spyOn> | undefined;
    try {
      git(root, 'init', '-q', '--bare', '-b', 'main', origin);
      git(root, 'init', '-q', '-b', 'main', work);
      git(work, 'config', 'user.email', 'campaign@example.invalid');
      git(work, 'config', 'user.name', 'campaign');
      git(work, 'remote', 'add', 'origin', origin);
      fs.writeFileSync(`${work}/base.txt`, 'base\n');
      git(work, 'add', '-A');
      git(work, 'commit', '-qm', 'base');
      git(work, 'push', '-q', 'origin', 'main');

      git(work, 'checkout', '-qb', 'antigravity/issue-1');
      fs.writeFileSync(`${work}/p1.txt`, 'p1\n');
      git(work, 'add', '-A');
      git(work, 'commit', '-qm', 'parent work');
      const parentHead = git(work, 'rev-parse', 'HEAD').stdout.trim();
      git(work, 'push', '-q', 'origin', 'antigravity/issue-1');

      git(work, 'checkout', '-q', 'main');
      git(work, 'checkout', '-qb', 'cursor/issue-2');
      fs.writeFileSync(`${work}/c2.txt`, 'c2\n');
      git(work, 'add', '-A');
      git(work, 'commit', '-qm', 'child work');
      git(work, 'push', '-q', 'origin', 'cursor/issue-2');

      const queuePath = `${root}/queue.json`;
      fs.writeFileSync(
        queuePath,
        JSON.stringify({
          issues: {
            '1': { status: 'in-flight', pr: 41 },
            '2': { status: 'ready', pr: 42 },
          },
        }),
      );

      const pushes: string[] = [];
      const recordingGit: GitRunner = (repoRoot, args, input) => {
        if (args[0] === 'push') pushes.push(args[2]);
        return realGit(repoRoot, args, input);
      };
      ghSpy = spyOn(ghCli, 'runGhApi').mockImplementation((method: string, endpoint: string) => ({
        status: 0,
        stdout: JSON.stringify(
          method === 'PATCH'
            ? { number: 42 }
            : {
                number: 42,
                state: 'open',
                head: { ref: 'cursor/issue-2', sha: 'abc' },
                base: { ref: endpoint.includes('42') ? 'antigravity/issue-1' : 'main' },
              },
        ),
        stderr: '',
        error: null,
      }));
      const fetchRow = (_f: unknown, _r: string, pr: number) =>
        pr === 41
          ? { state: 'open', head: { ref: 'antigravity/issue-1', sha: parentHead } }
          : { state: 'open', head: { ref: 'cursor/issue-2', sha: 'abc' } };

      const restackRes = quiet(() =>
        main(
          ['restack', '--queue', queuePath, '--repo-root', work, '--repo-slug', 'o/r', '--child-issue', '2', '--parent-pr', '41', '--apply'],
          fetchRow,
          recordingGit,
        ),
      );
      expect(restackRes.value).toBe(0);
      expect(pushes).toHaveLength(1);
      expect(pushes[0]).toMatch(/^[0-9a-f]{40}:refs\/heads\/cursor\/issue-2$/);
      const qAfterRestack = JSON.parse(fs.readFileSync(queuePath, 'utf-8'));
      expect(qAfterRestack.issues['2']).toMatchObject({
        stacked_on: 1,
        stacked_on_pr: 41,
        parent_branch: 'antigravity/issue-1',
        parent_tip_sha: parentHead,
      });

      // Now squash-merge parent PR #41 on origin/main and run repair --apply with injected fetchRow + gitRunner.
      git(work, 'checkout', '-q', 'main');
      git(work, 'merge', '--squash', '-q', 'antigravity/issue-1');
      git(work, 'commit', '-qm', 'parent squashed');
      git(work, 'push', '-q', 'origin', 'main');
      git(origin, 'update-ref', 'refs/pull/41/head', parentHead);
      git(work, 'checkout', '-q', 'cursor/issue-2');

      qAfterRestack.issues['1'].status = 'merged';
      fs.writeFileSync(queuePath, JSON.stringify(qAfterRestack));

      ghSpy.mockImplementation((method: string) => ({
        status: 0,
        stdout: JSON.stringify(
          method === 'PATCH'
            ? { number: 42 }
            : { number: 42, state: 'open', head: { ref: 'cursor/issue-2', sha: 'abc' }, base: { ref: 'main' } },
        ),
        stderr: '',
        error: null,
      }));
      const fetchRepair = (_f: unknown, _r: string, pr: number) =>
        pr === 41
          ? { state: 'closed', merged: true, merged_at: '2026-01-02T03:04:05Z', head: { ref: 'antigravity/issue-1', sha: parentHead } }
          : { state: 'open', head: { ref: 'cursor/issue-2', sha: 'abc' } };

      const repairRes = quiet(() =>
        main(
          ['repair', '--queue', queuePath, '--repo-root', work, '--repo-slug', 'o/r', '--base', 'main', '--parent-issue', '1', '--child-issue', '2', '--apply'],
          fetchRepair,
          recordingGit,
        ),
      );
      expect(repairRes.value).toBe(0);
      expect(pushes).toHaveLength(2);
      expect(pushes[1]).toMatch(/^[0-9a-f]{40}:refs\/heads\/cursor\/issue-2$/);
    } finally {
      ghSpy?.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('folded-into parent skips destructive replay', () => {
  test('repair --apply skips replay and emits no stack-parent-abandoned when parent closed with fold marker', () => {
    const dir = makeTempDir('stack-repair-folded');
    const queuePath = `${dir}/queue.json`;
    fs.writeFileSync(
      queuePath,
      JSON.stringify({
        issues: {
          '10': { status: 'in-flight', pr: 110 },
          '11': { status: 'in-flight', pr: 111, stacked_on: 10, parent_tip_sha: 'a'.repeat(40) },
        },
      }),
    );
    const gitCalls: string[][] = [];
    const stubGit: GitRunner = (_repoRoot, args) => {
      gitCalls.push(args);
      return { ok: true, code: 0, stdout: '', stderr: '' };
    };
    const fetchFolded = (_f: unknown, _r: string, pr: number) =>
      pr === 110
        ? { state: 'closed', merged: false, body: 'Closed as delivered.\n\nFolded-Into: #111' }
        : { state: 'open', head: { ref: 'blackhole/issue-11', sha: 'b'.repeat(40) } };
    const capture = <T,>(fn: () => T) => {
      const logs: string[] = [];
      const errs: string[] = [];
      const origLog = console.log;
      const origErr = console.error;
      console.log = (m: string) => logs.push(String(m));
      console.error = (m: string) => errs.push(String(m));
      try {
        return { value: fn(), logs, errs };
      } finally {
        console.log = origLog;
        console.error = origErr;
      }
    };
    try {
      const res = capture(() =>
        main(
          [
            'repair',
            '--queue',
            queuePath,
            '--repo-root',
            dir,
            '--repo-slug',
            'o/r',
            '--base',
            'main',
            '--parent-issue',
            '10',
            '--child-issue',
            '11',
            '--apply',
          ],
          fetchFolded,
          stubGit,
        ),
      );
      expect(res.value).toBe(0);
      const output = res.logs.join('\n') + '\n' + res.errs.join('\n');
      expect(output).toContain('folded-into');
      expect(output).toContain('skip-folded');
      expect(output).not.toContain('stack-parent-abandoned');
      expect(gitCalls).toEqual([]);
      expect(JSON.parse(fs.readFileSync(queuePath, 'utf-8')).issues['11']).toMatchObject({ stacked_on: 10, parent_tip_sha: 'a'.repeat(40) });

      const landed = capture(() => main(['parent-landed', '--parent-pr', '110', '--repo-slug', 'o/r'], fetchFolded));
      expect(landed.value).toBe(5);
      expect(JSON.parse(landed.logs[0])).toMatchObject({ parentPr: 110, state: 'folded-into', landed: false, foldedIntoPr: 111 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const setup = (body: string | null) => {
    const dir = makeTempDir('stack-repair-fold-neg');
    const queuePath = `${dir}/queue.json`;
    fs.writeFileSync(
      queuePath,
      JSON.stringify({
        issues: {
          '10': { status: 'closed', pr: 110, folded_into: 111 },
          '11': { status: 'in-flight', pr: 111, stacked_on: 10, parent_tip_sha: 'a'.repeat(40) },
        },
      }),
    );
    const fetchRow = (_f: unknown, _r: string, pr: number) =>
      pr === 110 ? { state: 'closed', merged: false, body } : { state: 'open', head: { ref: 'blackhole/issue-11', sha: 'b'.repeat(40) } };
    const gitCalls: string[][] = [];
    const git: GitRunner = (_root, args) => {
      gitCalls.push(args);
      return { ok: false, code: 1, stdout: '', stderr: 'stub' };
    };
    const argv = ['repair', '--queue', queuePath, '--repo-root', dir, '--repo-slug', 'o/r', '--base', 'main', '--parent-issue', '10', '--child-issue', '11', '--apply'];
    return { dir, argv, fetchRow, git, gitCalls };
  };

  test('a prose mention or a queue folded_into alone never skips replay (fail closed)', () => {
    for (const body of ['Abandoned; folded into #111', null]) {
      const t = setup(body);
      const origErr = console.error;
      const origLog = console.log;
      console.error = () => {};
      console.log = () => {};
      try {
        expect(main(t.argv, t.fetchRow as never, t.git)).toBe(1);
        expect(t.gitCalls.length).toBeGreaterThan(0);
      } finally {
        console.error = origErr;
        console.log = origLog;
        fs.rmSync(t.dir, { recursive: true, force: true });
      }
    }
  });

  test('--parent-state folded-into is no longer accepted', () => {
    const t = setup('Folded-Into: #111');
    try {
      const origErr = console.error;
      console.error = () => {};
      try {
        expect(main([...t.argv, '--parent-state', 'folded-into'], t.fetchRow as never, t.git)).toBe(2);
      } finally {
        console.error = origErr;
      }
    } finally {
      fs.rmSync(t.dir, { recursive: true, force: true });
    }
  });
});

describe('restack --apply against a parent head that moved', () => {
  const parentBranch = childBranchFor(1);
  const childBranch = childBranchFor(2);

  // The child is cut at the parent's tip, then `move` changes the parent, which is pushed again.
  const restackAfter = (move: (work: string, git: (...args: string[]) => string) => void) => {
    const root = makeTempDir('blackhole-restack-moved');
    const work = `${root}/work`;
    const queuePath = `${root}/queue.json`;
    const run = (cwd: string, ...args: string[]) => {
      const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const git = (...args: string[]) => run(work, ...args);
    const commit = (files: Record<string, string>, message: string) => {
      for (const [name, content] of Object.entries(files)) fs.writeFileSync(`${work}/${name}`, content);
      git('add', '-A');
      git('commit', '-qm', message);
    };
    const logs: string[] = [];
    const spies = [
      spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m)),
      spyOn(console, 'error').mockImplementation((m: string) => void logs.push(m)),
      spyOn(ghCli, 'runGhApi').mockImplementation(() => ({
        status: 0,
        stdout: JSON.stringify({ number: 42, state: 'open', head: { ref: childBranch, sha: 'abc' }, base: { ref: parentBranch } }),
        stderr: '',
        error: null,
      })),
    ];
    try {
      run(root, 'init', '-q', '--bare', '-b', 'main', `${root}/origin.git`);
      run(root, 'init', '-q', '-b', 'main', work);
      git('config', 'user.email', 'campaign@example.invalid');
      git('config', 'user.name', 'campaign');
      git('remote', 'add', 'origin', `${root}/origin.git`);
      commit({ 'shared.txt': 'base\n' }, 'base');
      git('checkout', '-qb', parentBranch);
      commit({ 'kept.txt': 'p\n', 'dropped.txt': 'p\n' }, 'parent work');
      const oldTip = git('rev-parse', 'HEAD');
      git('checkout', '-qb', childBranch);
      commit({ 'child.txt': 'c\n', 'shared.txt': 'from the child\n' }, 'child work');
      git('push', '-q', 'origin', 'main', parentBranch, childBranch);
      git('checkout', '-q', parentBranch);
      move(work, git);
      git('push', '-qf', 'origin', parentBranch);
      const newTip = git('rev-parse', 'HEAD');
      git('checkout', '-q', childBranch);

      const queueBefore = JSON.stringify({ issues: { '1': { status: 'in-flight', pr: 41 }, '2': { status: 'ready', pr: 42, stacked_on: 1, parent_tip_sha: oldTip } } });
      fs.writeFileSync(queuePath, queueBefore);
      const childBefore = git('ls-remote', 'origin', childBranch).slice(0, 40);
      const code = main(
        ['restack', '--queue', queuePath, '--repo-root', work, '--repo-slug', 'o/r', '--child-issue', '2', '--parent-branch', parentBranch, '--apply'],
        () => null,
      );
      const childAfter = git('ls-remote', 'origin', childBranch).slice(0, 40);
      return {
        code,
        newTip,
        childBefore,
        childAfter,
        childFiles: git('ls-tree', '--name-only', childAfter).split('\n'),
        ownFiles: git('diff', '--name-only', newTip, childAfter).split('\n'),
        firstParent: git('rev-parse', `${childAfter}^1`),
        queueBefore,
        queue: fs.readFileSync(queuePath, 'utf-8'),
        output: logs.join('\n'),
      };
    } finally {
      for (const spy of spies) spy.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  };

  test('a rewritten parent takes its old commit out of the child, which keeps only its own files', () => {
    const r = restackAfter((work, git) => {
      fs.rmSync(`${work}/dropped.txt`);
      git('add', '-A');
      git('commit', '-q', '--amend', '-m', 'parent work, rewritten');
    });
    expect(r.code).toBe(0);
    expect(r.childFiles).toEqual(['child.txt', 'kept.txt', 'shared.txt']);
    expect(r.ownFiles).toEqual(['child.txt', 'shared.txt']);
    expect(r.firstParent).toBe(r.childBefore);
    expect(JSON.parse(r.queue).issues['2'].parent_tip_sha).toBe(r.newTip);
  });

  test('a parent that conflicts with the child exits 1 with nothing pushed and the queue unchanged', () => {
    const r = restackAfter((work, git) => {
      fs.writeFileSync(`${work}/shared.txt`, 'from the parent\n');
      git('commit', '-qam', 'more parent work');
    });
    expect(r.code).toBe(1);
    expect(r.output).toContain('restack conflict in: shared.txt — nothing pushed');
    expect(r.childAfter).toBe(r.childBefore);
    expect(r.queue).toBe(r.queueBefore);
  });
});

describe('a child that changes parent', () => {
  type Edge = Record<'stacked_on' | 'stacked_on_pr' | 'parent_branch' | 'parent_tip_sha', unknown>;
  const [first, childBranch, second] = [1, 2, 3].map((n) => childBranchFor(n));

  /** `first` changes a.txt and carries the child; `second` changes b.txt and is cut from the same trunk. `run` gets the CLI and the forge's base of PR 42. */
  const withRepo = (
    issues: (tips: { first: string; second: string }) => QueueIssues,
    run: (h: {
      tips: { first: string; second: string };
      git: (...args: string[]) => string;
      write: (file: string, text: string) => void;
      commit: (message: string) => void;
      landFirst: () => void;
      cli: (...args: string[]) => number;
      base: () => string;
      setParentBase: (ref: string) => void;
      /** The forge answers a change to this base with an error. */
      refuseBase: (ref: string) => void;
      /** The forge no longer answers the read of PR 42 that precedes a base change. */
      hideBase: () => void;
      /** Another session's commit on the remote child, which the local branch does not have. */
      moveRemoteChild: () => void;
      output: () => string;
      edge: () => Edge;
      published: (file: string) => string;
    }) => void,
  ) => {
    const root = makeTempDir('blackhole-parent-change');
    const work = `${root}/work`;
    const queuePath = `${root}/queue.json`;
    const exec = (cwd: string, ...args: string[]) => {
      const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const git = (...args: string[]) => exec(work, ...args);
    const write = (file: string, text: string) => fs.writeFileSync(`${work}/${file}`, text);
    const commit = (message: string) => {
      git('add', '-A');
      git('commit', '-qm', message);
    };
    let prBase = first;
    let parentBase: string | null = null;
    let refusedBase: string | null = null;
    let isBaseHidden = false;
    const logs: string[] = [];
    const log = (m: string) => void logs.push(m);
    const spies = [
      spyOn(console, 'log').mockImplementation(log),
      spyOn(console, 'error').mockImplementation(log),
      spyOn(ghCli, 'runGhApi').mockImplementation((method: string, _endpoint: string, body?: unknown) => {
        if (method === 'PATCH') {
          const { base } = body as { base: string };
          if (base === refusedBase) return { status: 1, stdout: '', stderr: 'HTTP 422: base refused', error: null };
          prBase = base;
        }
        return {
          status: 0,
          stdout: JSON.stringify({ number: 42, state: 'open', head: { ref: childBranch, sha: 'abc' }, base: { ref: prBase } }),
          stderr: '',
          error: null,
        };
      }),
    ];
    try {
      exec(root, 'init', '-q', '--bare', '-b', 'main', `${root}/origin.git`);
      exec(root, 'init', '-q', '-b', 'main', work);
      git('config', 'user.email', 'campaign@example.invalid');
      git('config', 'user.name', 'campaign');
      git('remote', 'add', 'origin', `${root}/origin.git`);
      for (const file of ['a.txt', 'b.txt', 'c.txt']) write(file, '0\n');
      commit('base');
      git('checkout', '-qb', second);
      write('b.txt', 'second\n');
      commit('second work');
      git('checkout', '-qb', first, 'main');
      write('a.txt', 'first\n');
      commit('first work');
      git('checkout', '-qb', childBranch);
      write('c.txt', 'child\n');
      commit('child work');
      git('push', '-q', 'origin', 'main', first, second, childBranch);
      const tips = { first: git('rev-parse', first), second: git('rev-parse', second) };
      fs.writeFileSync(queuePath, JSON.stringify({ issues: issues(tips) }));
      const flags = ['--queue', queuePath, '--repo-root', work, '--repo-slug', 'o/r', '--child-issue', '2', '--apply'];
      run({
        tips,
        git,
        write,
        commit,
        landFirst: () => {
          git('checkout', '-q', 'main');
          write('trunk.txt', 'trunk\n');
          commit('trunk moves');
          git('merge', '--squash', '-q', first);
          commit('first squashed');
          git('push', '-q', 'origin', 'main');
          git('checkout', '-q', childBranch);
        },
        cli: (subcommand, ...args) =>
          main([subcommand, ...flags, ...args], (_forge, _repo, pr) => {
            const ownBase = isBaseHidden ? null : prBase;
            const ref = pr === 42 ? ownBase : parentBase;
            return ref === null ? null : { base: { ref } };
          }),
        base: () => prBase,
        setParentBase: (ref) => void (parentBase = ref),
        refuseBase: (ref) => void (refusedBase = ref),
        hideBase: () => void (isBaseHidden = true),
        moveRemoteChild: () => {
          write('d.txt', 'other session\n');
          commit('other session');
          git('push', '-q', 'origin', childBranch);
          git('reset', '-q', '--hard', 'HEAD~1');
        },
        output: () => logs.join('\n'),
        edge: () => {
          const { stacked_on, stacked_on_pr, parent_branch, parent_tip_sha } = JSON.parse(fs.readFileSync(queuePath, 'utf-8')).issues['2'];
          return { stacked_on, stacked_on_pr, parent_branch, parent_tip_sha };
        },
        published: (file) => {
          git('fetch', '-q', 'origin');
          return git('show', `origin/${childBranch}:${file}`);
        },
      });
    } finally {
      for (const spy of spies) spy.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  };

  const onFirst = (tips: { first: string }): QueueIssues => ({
    '1': { status: 'in-flight', pr: 41 },
    '2': { status: 'ready', pr: 42, stacked_on: 1, stacked_on_pr: 41, parent_branch: first, parent_tip_sha: tips.first },
  });
  const noEdge = { stacked_on: null, stacked_on_pr: null, parent_branch: null, parent_tip_sha: null };
  const repairOffFirst = ['repair', '--base', 'main', '--parent-issue', '1', '--parent-state', 'merged'] as const;
  const restackOnSecond = ['restack', '--parent-pr', '43', '--parent-branch', second] as const;

  test('a repair onto the target branch clears the edge, and the next restack takes the new parent', () => {
    withRepo(
      (tips) => ({ ...onFirst(tips), '3': { status: 'in-flight', pr: 43 } }),
      (h) => {
        h.landFirst();
        expect(h.cli(...repairOffFirst)).toBe(0);
        expect(h.edge()).toEqual(noEdge);
        expect(h.base()).toBe('main');

        expect(h.cli(...restackOnSecond)).toBe(0);
        expect(h.edge()).toEqual({ stacked_on: 3, stacked_on_pr: 43, parent_branch: second, parent_tip_sha: h.tips.second });
        expect(h.base()).toBe(second);
        expect(['a.txt', 'b.txt', 'c.txt'].map(h.published)).toEqual(['first', 'second', 'child']);
      },
    );
  });

  test('a tip recorded for another parent is never the merge base of a restack', () => {
    withRepo(
      (tips) => ({ ...onFirst(tips), '3': { status: 'in-flight', pr: 43 } }),
      (h) => {
        expect(h.cli(...restackOnSecond)).toBe(0);
        expect(['a.txt', 'b.txt', 'c.txt'].map(h.published)).toEqual(['first', 'second', 'child']);
      },
    );
  });

  test('a parent PR outside the queue replaces the previous parent, whose merge then leaves the child alone', () => {
    withRepo(onFirst, (h) => {
      expect(h.cli(...restackOnSecond)).toBe(0);
      expect(h.edge()).toEqual({ stacked_on: null, stacked_on_pr: 43, parent_branch: second, parent_tip_sha: h.tips.second });
      h.landFirst();
      expect(h.cli(...repairOffFirst)).toBe(0);
      expect(h.output()).toContain('nothing to repair');
      expect(h.base()).toBe(second);
      expect(h.published('b.txt')).toBe('second');
    });
  });

  test('a parent named by its campaign branch alone is recorded with its issue and PR', () => {
    withRepo(
      (tips) => ({ ...onFirst(tips), '3': { status: 'in-flight', pr: 43 } }),
      (h) => {
        expect(h.cli('restack', '--parent-branch', second)).toBe(0);
        expect(h.edge()).toEqual({ stacked_on: 3, stacked_on_pr: 43, parent_branch: second, parent_tip_sha: h.tips.second });
      },
    );
  });

  test('a refused restack leaves the PR base and the edge where they were', () => {
    withRepo(
      () => ({ '1': { status: 'in-flight', pr: 41 }, '2': { status: 'ready', pr: 42, stacked_on: 1, stacked_on_pr: 41, parent_branch: first, parent_tip_sha: 'f'.repeat(40) } }),
      (h) => {
        const before = h.edge();
        expect(h.cli('restack', '--parent-pr', '41', '--parent-branch', first)).toBe(1);
        expect(h.output()).toContain('restack refused (unresolved-rev)');
        h.git('branch', 'spare');
        expect(h.cli(...restackOnSecond, '--child-branch', 'spare')).toBe(1);
        expect(h.output()).toContain('restack refused (unowned)');
        expect(h.base()).toBe(first);
        expect(h.edge()).toEqual(before);
      },
    );
  });

  test('a conflicting restack moves the base and records the parent once the worker has merged it', () => {
    withRepo(
      (tips) => ({ ...onFirst(tips), '3': { status: 'in-flight', pr: 43 } }),
      (h) => {
        const before = h.edge();
        h.write('b.txt', 'child\n');
        h.commit('child edits b');
        expect(h.cli(...restackOnSecond)).toBe(1);
        expect(h.output()).toContain('restack conflict in: b.txt — nothing pushed');
        expect(h.base()).toBe(second);
        expect(h.edge()).toEqual(before);

        h.git('merge', '-q', '-X', 'ours', '--no-edit', second);
        h.git('push', '-q', 'origin', childBranch);
        expect(h.cli(...restackOnSecond)).toBe(0);
        expect(h.edge()).toEqual({ stacked_on: 3, stacked_on_pr: 43, parent_branch: second, parent_tip_sha: h.tips.second });
      },
    );
  });

  test('a rejected push puts the previous base back, and the run after the local branch is updated succeeds', () => {
    withRepo(
      (tips) => ({ ...onFirst(tips), '3': { status: 'in-flight', pr: 43 } }),
      (h) => {
        const before = h.edge();
        h.moveRemoteChild();
        expect(h.cli(...restackOnSecond)).toBe(1);
        expect(h.output()).toContain('restack refused (push-rejected)');
        expect(h.output()).toContain(`merge it into the local ${childBranch} before the command is run again`);
        expect(h.base()).toBe(first);
        expect(h.edge()).toEqual(before);

        h.git('fetch', '-q', 'origin');
        h.git('merge', '-q', '--ff-only', `origin/${childBranch}`);
        expect(h.cli(...restackOnSecond)).toBe(0);
        expect(h.base()).toBe(second);
        expect(h.edge()).toEqual({ stacked_on: 3, stacked_on_pr: 43, parent_branch: second, parent_tip_sha: h.tips.second });
        expect(['b.txt', 'd.txt'].map(h.published)).toEqual(['second', 'other session']);
      },
    );
  });

  test('a rejected push names the base to restore when the forge refuses to put it back', () => {
    withRepo(
      (tips) => ({ ...onFirst(tips), '3': { status: 'in-flight', pr: 43 } }),
      (h) => {
        h.moveRemoteChild();
        h.refuseBase(first);
        expect(h.cli(...restackOnSecond)).toBe(1);
        expect(h.base()).toBe(second);
        expect(h.output()).toContain(`the PR base was moved to ${second} and not put back: set it to ${first} by hand`);
      },
    );
  });

  test('a rejected push says so when the base before it could not be read', () => {
    withRepo(
      (tips) => ({ ...onFirst(tips), '3': { status: 'in-flight', pr: 43 } }),
      (h) => {
        h.moveRemoteChild();
        h.hideBase();
        expect(h.cli(...restackOnSecond)).toBe(1);
        expect(h.output()).toContain(`the PR base is now ${second}, and the one before the run could not be read`);
        expect(h.output()).not.toContain('was moved');
      },
    );
  });

  test('an outside PR whose branch looks like a campaign one is not taken for that issue', () => {
    withRepo(
      (tips) => ({ ...onFirst(tips), '3': { status: 'in-flight', pr: 12 } }),
      (h) => {
        const outside = { stacked_on: null, stacked_on_pr: 43, parent_branch: second, parent_tip_sha: h.tips.second };
        expect(h.cli(...restackOnSecond)).toBe(0);
        expect(h.edge()).toEqual(outside);
        // Run again by branch alone: the recorded PR still says whose branch it is.
        expect(h.cli('restack', '--parent-branch', second)).toBe(0);
        expect(h.edge()).toEqual(outside);
      },
    );
  });

  test('a parent built on the child is refused, so the bases never form a cycle', () => {
    withRepo(
      () => ({ '2': { status: 'ready', pr: 42 }, '3': { status: 'in-flight', pr: 43 } }),
      (h) => {
        h.git('checkout', '-q', second);
        h.git('merge', '-q', '--no-edit', childBranch);
        h.git('push', '-q', 'origin', second);
        h.git('checkout', '-q', childBranch);
        expect(h.cli(...restackOnSecond)).toBe(1);
        expect(h.output()).toContain('restack refused (cycle)');
        expect(h.base()).toBe(first);
        expect(h.edge().parent_branch).toBeUndefined();
      },
    );
  });

  test('a parent stacked on the child stays refused after the child gets another commit', () => {
    withRepo(
      () => ({ '2': { status: 'ready', pr: 42 }, '3': { status: 'in-flight', pr: 43, stacked_on: 2 } }),
      (h) => {
        expect(h.cli(...restackOnSecond)).toBe(1);
        expect(h.output()).toContain('restack refused (cycle)');
        expect(h.base()).toBe(first);
      },
    );
    // Outside the queue only the forge knows what the parent stands on.
    withRepo(
      () => ({ '2': { status: 'ready', pr: 42 } }),
      (h) => {
        h.setParentBase(childBranch);
        expect(h.cli(...restackOnSecond)).toBe(1);
        expect(h.output()).toContain('restack refused (cycle)');
      },
    );
  });

  test('work a rewritten parent dropped is named until the child lets go of it', () => {
    withRepo(
      () => ({ '1': { status: 'in-flight', pr: 41 }, '2': { status: 'ready', pr: 42 } }),
      (h) => {
        const restackOnFirst = ['restack', '--parent-pr', '41', '--parent-branch', first] as const;
        const rest = 'b\nc\nd\ne\nf\ng\n';
        h.git('checkout', '-q', first);
        h.write('shared.txt', `a\n${rest}`);
        h.commit('kept');
        const kept = h.git('rev-parse', 'HEAD');
        h.write('dropped.txt', 'parent\n');
        h.write('shared.txt', `dropped\n${rest}`);
        h.commit('to be dropped');
        h.git('push', '-q', 'origin', first);
        h.git('checkout', '-q', childBranch);
        expect(h.cli(...restackOnFirst)).toBe(0);
        h.git('fetch', '-q', 'origin');
        h.git('merge', '-q', '--ff-only', `origin/${childBranch}`);
        h.write('shared.txt', `dropped\n${rest}child\n`);
        h.commit('the child edits the same file elsewhere');
        h.git('push', '-q', 'origin', childBranch);

        h.git('checkout', '-q', '-B', first, kept);
        h.write('c.txt', 'parent\n');
        h.commit('rewritten');
        h.git('push', '-qf', 'origin', first);
        h.git('checkout', '-q', childBranch);
        expect(h.cli(...restackOnFirst)).toBe(1);
        h.git('merge', '-q', '-X', 'ours', '--no-edit', first);
        h.git('push', '-q', 'origin', childBranch);
        expect(h.cli(...restackOnFirst)).toBe(1);
        expect(h.output()).toContain('restack refused (stale-parent-work)');
        expect(h.output()).toContain('dropped, in dropped.txt, shared.txt;');

        h.git('rm', '-q', 'dropped.txt');
        h.write('shared.txt', `a\n${rest}child\n`);
        h.git('commit', '-qam', 'let go of the dropped work');
        h.git('push', '-q', 'origin', childBranch);
        expect(h.cli(...restackOnFirst)).toBe(0);
        expect(h.edge().parent_tip_sha).toBe(h.git('rev-parse', first));
      },
    );
  });

  test('a child may undo a change of a parent that only moved forward', () => {
    withRepo(onFirst, (h) => {
      h.git('checkout', '-q', first);
      h.write('b.txt', 'parent\n');
      h.commit('more parent work');
      h.git('push', '-q', 'origin', first);
      h.git('checkout', '-q', childBranch);
      h.git('merge', '-q', '--no-edit', first);
      h.write('b.txt', '0\n');
      h.commit('undo it here');
      h.git('push', '-q', 'origin', childBranch);
      expect(h.cli('restack', '--parent-pr', '41', '--parent-branch', first)).toBe(0);
      expect(h.published('b.txt')).toBe('0');
    });
  });

  test('a rewritten parent that conflicts is recorded once the worker has merged it', () => {
    withRepo(onFirst, (h) => {
      h.write('a.txt', 'child\n');
      h.commit('child edits a');
      h.git('push', '-q', 'origin', childBranch);
      h.git('checkout', '-q', first);
      h.write('a.txt', 'rewritten\n');
      h.git('commit', '-qa', '--amend', '-m', 'first work, rewritten');
      h.git('push', '-qf', 'origin', first);
      const rewritten = h.git('rev-parse', first);
      h.git('checkout', '-q', childBranch);
      const restackOnFirst = ['restack', '--parent-pr', '41', '--parent-branch', first] as const;
      expect(h.cli(...restackOnFirst)).toBe(1);
      expect(h.output()).toContain('restack conflict in: a.txt');
      h.git('merge', '-q', '-X', 'ours', '--no-edit', first);
      h.git('push', '-q', 'origin', childBranch);
      expect(h.cli(...restackOnFirst)).toBe(0);
      expect(h.edge().parent_tip_sha).toBe(rewritten);
      expect(h.published('a.txt')).toBe('child');
    });
  });

  test('a parent cut back to an older commit still takes its dropped commit out of the child', () => {
    withRepo(onFirst, (h) => {
      h.git('push', '-qf', 'origin', `main:${first}`);
      expect(h.cli('restack', '--parent-pr', '41', '--parent-branch', first)).toBe(0);
      expect(['a.txt', 'c.txt'].map(h.published)).toEqual(['0', 'child']);
    });
  });

  test('capture replaces every field of an earlier edge', () => {
    withRepo(
      (tips) => ({ ...onFirst(tips), '3': { status: 'in-flight', pr: 43 } }),
      (h) => {
        expect(h.cli('capture', '--parent-issue', '3', '--parent-branch', second)).toBe(0);
        expect(h.edge()).toEqual({ stacked_on: 3, stacked_on_pr: 43, parent_branch: second, parent_tip_sha: h.tips.second });
      },
    );
  });
});

describe('merge-method squash body', () => {
  const claudeCommit = { message: 'fix: a\n\nwhy', author: { name: 'Claude', email: 'noreply@anthropic.com' } };
  const ownCommit = { message: 'fix: a', author: { name: 'Owner', email: 'owner@example.com', login: 'owner' } };

  const run = (
    read: Parameters<typeof mergeMethod>[1],
    extra: Record<string, string> = {},
    repoSettings: () => unknown = () => ({ allow_squash_merge: true }),
    children: Record<string, unknown> = {},
  ) => {
    const dir = makeTempDir('merge-method-body');
    const queuePath = `${dir}/queue.json`;
    const bodyFile = `${dir}/body.md`;
    fs.writeFileSync(queuePath, JSON.stringify({ issues: { '7': { status: 'in-flight', pr: 70 }, ...children } }));
    const lines: string[] = [];
    const log = spyOn(console, 'log').mockImplementation((m: string) => void lines.push(m));
    const err = spyOn(console, 'error').mockImplementation(() => {});
    const api = spyOn(ghCli, 'runGhApiRestJson').mockImplementation(repoSettings as never);
    try {
      const code = mergeMethod({ queue: queuePath, 'repo-slug': 'o/r', issue: '7', pr: '70', 'body-file': bodyFile, ...extra }, read);
      return { code, out: JSON.parse(lines[0]!), body: fs.existsSync(bodyFile) ? fs.readFileSync(bodyFile, 'utf-8') : null, bodyFile };
    } finally {
      log.mockRestore();
      err.mockRestore();
      api.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('a commit authored as Claude: writes the explicit body and names its file', () => {
    const { code, out, body, bodyFile } = run(() => ({ commits: [claudeCommit], prBody: '', prAuthorLogin: 'owner' }));
    expect(code).toBe(0);
    expect(out).toMatchObject({ method: 'squash', bodyFile });
    expect(body).toBe('why');
  });

  test('ordinary authors: no body file, the merge is sent as before', () => {
    const { code, out, body } = run(() => ({ commits: [ownCommit], prBody: '', prAuthorLogin: 'owner' }));
    expect(code).toBe(0);
    expect(out.bodyFile).toBeUndefined();
    expect(body).toBeNull();
  });

  test('unreadable commits hold the merge (exit 3)', () => {
    const { code, out } = run(() => {
      throw new Error('HTTP 502');
    });
    expect(code).toBe(3);
    expect(out).toMatchObject({ hold: true, method: null });
    expect(out.reason).toContain('HTTP 502');
  });

  test('unreadable settings: holds when only the PR body carries attribution, merges a clean PR', () => {
    const dirty = () => ({ commits: [ownCommit], prBody: 'Claude-Session: https://example.com/s', prAuthorLogin: 'owner' });
    const clean = () => ({ commits: [ownCommit], prBody: '', prAuthorLogin: 'owner' });
    const unreadable = () => {
      throw new Error('HTTP 502');
    };
    const held = run(dirty, {}, unreadable);
    expect(held.code).toBe(3);
    expect(held.out).toMatchObject({ hold: true, method: null });
    expect(held.body).toBeNull();
    const passed = run(clean, {}, unreadable);
    expect(passed.code).toBe(0);
    expect(passed.out.bodyFile).toBeUndefined();
  });

  test('a non-GitHub forge or a merge commit reads no commits and names no body file', () => {
    const never = () => {
      throw new Error('commits must not be read');
    };
    const gitlab = run(never, { forge: 'gitlab' });
    expect(gitlab.code).toBe(0);
    expect(gitlab.out.bodyFile).toBeUndefined();
    const stacked = run(never, {}, () => ({ allow_squash_merge: true, allow_merge_commit: true }), {
      '8': { status: 'in-flight', pr: 80, stacked_on_pr: 70 },
    });
    expect(stacked.code).toBe(0);
    expect(stacked.out).toMatchObject({ method: 'merge' });
    expect(stacked.out.bodyFile).toBeUndefined();
  });

  test('--pr and --body-file come together', () => {
    const read = () => ({ commits: [ownCommit], prBody: '', prAuthorLogin: 'owner' });
    expect(() => mergeMethod({ queue: 'q', 'repo-slug': 'o/r', issue: '7', pr: '70' }, read)).toThrow('--body-file');
  });

  test('reads every commit page of the pull request, and holds when the forge lists fewer than it counts', () => {
    const row = { commit: { message: 'fix: a', author: { name: 'A', email: 'a@example.com' } }, author: null };
    const rest = (total: number) => (_method: unknown, endpoint: string) => {
      if (endpoint.endsWith('page=1')) return Array(100).fill(row);
      if (endpoint.endsWith('page=2')) return [row];
      return { body: null, user: { login: 'owner' }, commits: total };
    };
    const api = spyOn(ghCli, 'runGhApiRestJson').mockImplementation(rest(101) as never);
    try {
      expect(readSquashSource('o/r', 70).commits).toHaveLength(101);
      api.mockImplementation(rest(300) as never);
      expect(() => readSquashSource('o/r', 70)).toThrow('101 of 300');
    } finally {
      api.mockRestore();
    }
  });
});
