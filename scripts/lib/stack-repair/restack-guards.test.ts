import { describe, expect, spyOn, test } from 'bun:test';
import type { GitRunner } from '../stack-merge.ts';
import type { QueueIssues, StackedChild } from './plan.ts';
import {
  buildRestackChild,
  checkStaleParentWork,
  fetchParentHead,
  hasRestackCycle,
  resolveParentBranch,
  resolveParentIdentity,
  type RestackForgeContext,
} from './restack-guards.ts';

const ctx = (overrides: Partial<RestackForgeContext> = {}): RestackForgeContext => ({
  repoSlug: 'o/r',
  forge: 'github',
  rows: () => null,
  allowForge: false,
  ...overrides,
});

describe('resolveParentIdentity & resolveParentBranch', () => {
  const issues: QueueIssues = {
    '1': { status: 'in-flight', pr: 11, labels: ['in-progress:antigravity'] },
    '2': { status: 'ready', pr: 22, stacked_on: 1, stacked_on_pr: 11, parent_branch: 'antigravity/issue-1-custom' },
  };

  test('resolves parent issue via --parent-pr, campaign branch, or recorded edge', () => {
    const idByPr = resolveParentIdentity({ 'parent-pr': '11' }, issues, issues['2']);
    expect(idByPr).toMatchObject({ parentIssue: 1, effectiveParentPr: 11, matchingEdge: true });
    expect(resolveParentBranch({ 'parent-pr': '11' }, idByPr, issues['2'], ctx())).toBe('antigravity/issue-1-custom');

    const idByExternal = resolveParentIdentity({ 'parent-pr': '999' }, issues, issues['2']);
    expect(idByExternal.parentIssue).toBeUndefined();
    expect(
      resolveParentBranch(
        { 'parent-pr': '999' },
        idByExternal,
        issues['2'],
        ctx({ allowForge: true, rows: () => ({ head: { ref: 'feat/ext' } }) }),
      ),
    ).toBe('feat/ext');
  });

  test('buildRestackChild honors --child-branch override', () => {
    const child = buildRestackChild({ 'child-branch': 'custom/child' }, 2, issues['2']!, ctx());
    expect(child).toMatchObject({ issue: 2, pr: 22, branch: 'custom/child' });
  });
});

describe('fetchParentHead', () => {
  test('returns sha on success and null when fetch or rev-parse fails', () => {
    const errs: string[] = [];
    const spy = spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m));
    try {
      const okGit: GitRunner = (_r, args) =>
        args[0] === 'rev-parse'
          ? { ok: true, code: 0, stdout: 'abc123\n', stderr: '' }
          : { ok: true, code: 0, stdout: '', stderr: '' };
      expect(fetchParentHead('/repo', 2, 'p', okGit)).toBe('abc123');

      const failRev: GitRunner = (_r, args) => ({ ok: args[0] === 'fetch', code: 0, stdout: '', stderr: '' });
      expect(fetchParentHead('/repo', 2, 'p', failRev)).toBeNull();
      expect(errs.join('\n')).toContain('cannot resolve origin/p');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('hasRestackCycle', () => {
  const child: StackedChild = { issue: 2, pr: 22, branch: 'blackhole/issue-2', parentTipSha: null };
  const noAncestor: GitRunner = () => ({ ok: false, code: 1, stdout: '', stderr: '' });

  test('detects cycle via git ancestry, forge base ref, and queue stacked_on chain', () => {
    const identity = resolveParentIdentity({ 'parent-issue': '3', 'parent-pr': '33' }, { '2': { pr: 22 }, '3': { pr: 33, stacked_on: 2 } }, { pr: 22 });

    expect(
      hasRestackCycle({
        repoRoot: '/repo',
        issues: { '2': { pr: 22 }, '3': { pr: 33 } },
        child,
        childHead: 'aaa',
        parentHead: 'bbb',
        identity,
        ctx: ctx(),
        git: () => ({ ok: true, code: 0, stdout: '', stderr: '' }),
      }),
    ).toBe(true);

    expect(
      hasRestackCycle({
        repoRoot: '/repo',
        issues: { '2': { pr: 22 }, '3': { pr: 33 } },
        child,
        childHead: 'aaa',
        parentHead: 'bbb',
        identity,
        ctx: ctx({ rows: () => ({ base: { ref: 'blackhole/issue-2' } }) }),
        git: noAncestor,
      }),
    ).toBe(true);

    expect(
      hasRestackCycle({
        repoRoot: '/repo',
        issues: { '2': { pr: 22 }, '3': { pr: 33, stacked_on: 2 } },
        child,
        childHead: 'aaa',
        parentHead: 'bbb',
        identity,
        ctx: ctx(),
        git: noAncestor,
      }),
    ).toBe(true);

    expect(
      hasRestackCycle({
        repoRoot: '/repo',
        issues: { '2': { pr: 22 }, '3': { pr: 33 } },
        child,
        childHead: 'aaa',
        parentHead: 'bbb',
        identity,
        ctx: ctx(),
        git: noAncestor,
      }),
    ).toBe(false);
  });
});

describe('checkStaleParentWork', () => {
  test('drops recordedTip when targeting a different parent branch', () => {
    const res = checkStaleParentWork({
      repoRoot: '/repo',
      entry: { parent_branch: 'blackhole/issue-1' },
      child: { issue: 2, pr: 22, branch: 'blackhole/issue-2', parentTipSha: 'oldtip' },
      childHead: 'childsha',
      parentBranch: 'blackhole/issue-3',
      parentHead: 'parentsha',
      matchingEdge: false,
      git: () => ({ ok: false, code: 1, stdout: '', stderr: '' }),
    });
    expect(res).toEqual({ ok: true, recordedTip: null });
  });

  test('keeps recordedTip when targeting the same parent and not merged by hand', () => {
    const res = checkStaleParentWork({
      repoRoot: '/repo',
      entry: { parent_branch: 'blackhole/issue-1' },
      child: { issue: 2, pr: 22, branch: 'blackhole/issue-2', parentTipSha: 'oldtip' },
      childHead: 'childsha',
      parentBranch: 'blackhole/issue-1',
      parentHead: 'parentsha',
      matchingEdge: true,
      git: () => ({ ok: false, code: 1, stdout: '', stderr: '' }),
    });
    expect(res).toEqual({ ok: true, recordedTip: 'oldtip' });
  });
});
