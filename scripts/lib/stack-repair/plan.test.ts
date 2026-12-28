import { describe, expect, test } from 'bun:test';
import {
  deriveParentTips,
  findStackedChildren,
  issueOfBranch,
  issueOfPr,
  parentPrOf,
  planRepair,
  planRestack,
  recordStackEdge,
  resolveIssueBranch,
  type QueueIssues,
  type StackedChild,
} from './plan.ts';

const sampleChild = (overrides: Partial<StackedChild> = {}): StackedChild => ({
  issue: 20,
  pr: 200,
  branch: 'blackhole/issue-20',
  parentTipSha: 'a'.repeat(40),
  ...overrides,
});

describe('resolveIssueBranch', () => {
  test('honors precedence: explicit > forge head ref > recorded parent_branch > label lane > default', () => {
    const entry = { pr: 42, labels: ['in-progress:antigravity'] };
    const fetchRow = () => ({ head: { ref: 'forge/issue-20' } });

    expect(
      resolveIssueBranch({
        issueId: 20,
        entry,
        explicitBranch: 'custom/branch',
        recordedParentBranch: 'recorded/branch',
        repoSlug: 'o/r',
        allowForge: true,
        fetchRow,
      }),
    ).toBe('custom/branch');

    expect(
      resolveIssueBranch({
        issueId: 20,
        entry,
        recordedParentBranch: 'recorded/branch',
        repoSlug: 'o/r',
        allowForge: true,
        fetchRow,
      }),
    ).toBe('forge/issue-20');

    expect(
      resolveIssueBranch({
        issueId: 20,
        entry,
        recordedParentBranch: 'recorded/branch',
        repoSlug: 'o/r',
        allowForge: false,
        fetchRow,
      }),
    ).toBe('recorded/branch');

    expect(resolveIssueBranch({ issueId: 20, entry })).toBe('antigravity/issue-20');
    expect(resolveIssueBranch({ issueId: 20 })).toBe('blackhole/issue-20');
  });
});

describe('findStackedChildren & parentPrOf', () => {
  const issues: QueueIssues = {
    '10': { status: 'in-flight', pr: 100 },
    '12': { status: 'ready', pr: 120, stacked_on: 10, parent_tip_sha: 'tip12' },
    '11': { status: 'in-flight', pr: 110, stacked_on: 10, stacked_on_pr: 999 },
    '13': { status: 'merged', pr: 130, stacked_on: 10 },
    '14': { status: 'closed', pr: 140, stacked_on: 10 },
  };

  test('returns open children sorted ascending and supports onlyIssue filter', () => {
    expect(findStackedChildren(issues, 10).map((c) => c.issue)).toEqual([11, 12]);
    expect(findStackedChildren(issues, 10, { onlyIssue: 12 }).map((c) => c.issue)).toEqual([12]);
  });

  test('parentPrOf prefers child stacked_on_pr over parent issue pr', () => {
    expect(parentPrOf(issues, 11, 10)).toBe(999);
    expect(parentPrOf(issues, 12, 10)).toBe(100);
    expect(parentPrOf({}, 12, 10)).toBeNull();
  });
});

describe('deriveParentTips', () => {
  test('memoizes parent head fetches across siblings and preserves recorded tips', () => {
    const head = 'b'.repeat(40);
    const issues: QueueIssues = {
      '1': { status: 'merged', pr: 10 },
      '2': { status: 'ready', pr: 20, stacked_on: 1 },
      '3': { status: 'ready', pr: 30, stacked_on: 1 },
    };
    const asked: number[] = [];
    const out = deriveParentTips(
      [sampleChild({ issue: 2, pr: 20, parentTipSha: null }), sampleChild({ issue: 3, pr: 30, parentTipSha: 'c'.repeat(40) })],
      issues,
      1,
      'github',
      'o/r',
      (_f, _r, pr) => {
        asked.push(pr);
        return { head: { sha: head } };
      },
    );
    expect(asked).toEqual([10]);
    expect(out[0]).toMatchObject({ parentTipSha: head, tipSource: 'merged-parent-head', parentPr: 10, parentHead: head });
    expect(out[1]).toMatchObject({ parentTipSha: 'c'.repeat(40), parentPr: 10, parentHead: head });
    expect(out[1]!.tipSource).toBeUndefined();
  });
});

describe('planRepair & planRestack', () => {
  test('refuses missing parentTipSha or missing PR', () => {
    expect(planRepair(sampleChild({ parentTipSha: null }), 'main', 'o/r', '/repo').refusal).toContain('no parent_tip_sha');
    expect(planRepair(sampleChild({ pr: null }), 'main', 'o/r', '/repo').refusal).toContain('no PR recorded');
    expect(planRestack(sampleChild({ pr: null }), 'parent', 'o/r', '/repo').refusal).toContain('no PR recorded');
  });

  test('formats GitHub and Gitea retarget commands accurately', () => {
    const gh = planRepair(sampleChild(), 'main', 'o/r', '/repo', 'github');
    expect(gh.refusal).toBeNull();
    expect(gh.commands[1]).toBe('gh api -X PATCH repos/o/r/pulls/200 -f base=main');

    const gt = planRestack(sampleChild(), 'p', 'git.example/o/r', '/repo', 'gitea');
    expect(gt.refusal).toBeNull();
    expect(gt.commands[3]).toBe('gt api --host git.example -X PATCH repos/o/r/pulls/200 --input - (stdin {"base":"p"})');
  });

  test('refuses dry-run planning for forges without a retarget channel such as gitlab', () => {
    const glRepair = planRepair(sampleChild(), 'main', 'o/r', '/repo', 'gitlab');
    expect(glRepair.commands).toEqual([]);
    expect(glRepair.refusal).toBe('no retarget channel for forge "gitlab"');

    const glRestack = planRestack(sampleChild(), 'parent', 'o/r', '/repo', 'gitlab');
    expect(glRestack.commands).toEqual([]);
    expect(glRestack.refusal).toBe('no retarget channel for forge "gitlab"');
  });
});

describe('issueOfPr, issueOfBranch & recordStackEdge', () => {
  const issues: QueueIssues = {
    '7': { status: 'in-flight', pr: 70 },
    '8': { status: 'in-flight', pr: 80 },
  };

  test('maps PR numbers and campaign branches back to queue issues', () => {
    expect(issueOfPr(issues, 70)).toBe(7);
    expect(issueOfPr(issues, undefined)).toBeUndefined();
    expect(issueOfPr(issues, 999)).toBeUndefined();

    expect(issueOfBranch(issues, 'blackhole/issue-7', undefined)).toBe(7);
    expect(issueOfBranch(issues, 'antigravity/issue-7', 70)).toBe(7);
    expect(issueOfBranch(issues, 'blackhole/issue-7', 999)).toBeUndefined();
    expect(issueOfBranch(issues, null, undefined)).toBeUndefined();
    expect(issueOfBranch(issues, 'feat/outside', undefined)).toBeUndefined();
  });

  test('recordStackEdge mutates existing issue and returns false when absent', () => {
    const queue = { issues: { '7': { status: 'ready' } } };
    const edge = { stacked_on: 1, stacked_on_pr: 10, parent_branch: 'b', parent_tip_sha: 'sha' };
    expect(recordStackEdge(queue, 7, edge)).toBe(true);
    expect(queue.issues['7']).toMatchObject(edge);
    expect(recordStackEdge(queue, 99, edge)).toBe(false);
  });
});
