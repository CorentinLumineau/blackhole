import { describe, expect, test } from 'bun:test';
import { parseFoldMarker, prLandingFromRow } from './forge-adapter/pr-landing.ts';
import type { OpenPrSnapshot, SnapshotPr } from './open-pr-snapshot.ts';
import {
  forgeParentState,
  parentLandedReport,
  parentMergeMethod,
  recheckStack,
  snapshotParentFiles,
  type RecheckOptions,
} from './stack-lifecycle.ts';

const spr = (number: number, files: string[] | null, extra: Partial<SnapshotPr> = {}): SnapshotPr => ({
  number,
  headRefName: `blackhole/issue-${number}`,
  headSha: `sha${number}`,
  baseRefName: 'main',
  isFork: false,
  draft: false,
  createdAt: null,
  files,
  ...extra,
});

const snapshot = (...prs: SnapshotPr[]): OpenPrSnapshot => ({ status: 'ok', prs, filesSource: 'refs' });

const opts = (verdict: 'conflict' | 'clean' | 'unknown' = 'conflict'): RecheckOptions => ({
  conflicts: () => verdict,
  isOwned: (b) => b.startsWith('blackhole/issue-'),
});

describe('parentMergeMethod (D2)', () => {
  test('a parent with open children gets a merge commit when the repo allows one', () => {
    const c = parentMergeMethod({ hasOpenChildren: true, settings: { allow_squash_merge: true, allow_merge_commit: true } });
    expect(c.method).toBe('merge');
    expect(c.flag).toBe('--merge');
  });

  test('a parent with open children falls back to squash when merge commits are off', () => {
    const c = parentMergeMethod({ hasOpenChildren: true, settings: { allow_squash_merge: true, allow_merge_commit: false } });
    expect(c.method).toBe('squash');
    expect(c.reason).toContain('mandatory');
  });

  test('a PR with no open children keeps squash even when merge commits are allowed', () => {
    const c = parentMergeMethod({ hasOpenChildren: false, settings: { allow_squash_merge: true, allow_merge_commit: true } });
    expect(c.method).toBe('squash');
  });

  test("Gitea's plural merge-commit key is honoured", () => {
    const c = parentMergeMethod({ hasOpenChildren: true, settings: { allow_squash_merge: true, allow_merge_commits: true } });
    expect(c.method).toBe('merge');
  });

  test('unreadable settings fall back to squash and say so', () => {
    const c = parentMergeMethod({ hasOpenChildren: true, settings: null });
    expect(c.method).toBe('squash');
    expect(c.reason).toContain('unreadable');
  });

  test('a repo without squash gets the next allowed method', () => {
    expect(parentMergeMethod({ hasOpenChildren: false, settings: { allow_squash_merge: false, allow_merge_commit: true } }).method).toBe('merge');
    expect(parentMergeMethod({ hasOpenChildren: false, settings: { allow_squash_merge: false, allow_merge_commit: false, allow_rebase_merge: true } }).method).toBe('rebase');
  });
});

describe('recheckStack', () => {
  test('a PR that newly overlaps an older open PR is restacked onto it', () => {
    const snap = snapshot(spr(7, ['a.ts']), spr(9, ['a.ts']));
    expect(recheckStack(9, snap, opts())).toEqual({ action: 'restack', parent: 7, parentBranch: 'blackhole/issue-7', alsoOverlaps: [] });
  });

  test('a parent in an unsupported native stack defers with the native-stack reason, not the depth cap', () => {
    const snap = snapshot(spr(7, ['a.ts'], { nativeStack: { number: 3, position: 0, size: 0, unsupported: true } }), spr(9, ['a.ts']));
    const d = recheckStack(9, snap, opts());
    expect(d.action).toBe('defer');
    expect(d).toEqual({ action: 'defer', reason: 'native stack parent #7 is not a supported stack member' });
  });

  test('a younger overlapping PR triggers nothing for the older one', () => {
    const snap = snapshot(spr(7, ['a.ts']), spr(9, ['a.ts']));
    expect(recheckStack(7, snap, opts())).toEqual({ action: 'none' });
  });

  test('a PR already based on the older PR needs nothing', () => {
    const snap = snapshot(spr(7, ['a.ts']), spr(9, ['a.ts'], { baseRefName: 'blackhole/issue-7' }));
    expect(recheckStack(9, snap, opts())).toEqual({ action: 'none' });
  });

  test('a clean merge-tree means no restack', () => {
    const snap = snapshot(spr(7, ['a.ts']), spr(9, ['a.ts']));
    expect(recheckStack(9, snap, opts('clean'))).toEqual({ action: 'none' });
  });

  test('an external PR is never moved', () => {
    const snap = snapshot(spr(7, ['a.ts']), spr(9, ['a.ts'], { headRefName: 'someone/feature' }));
    expect(recheckStack(9, snap, opts())).toEqual({ action: 'none' });
  });

  test('a fork parent holds the PR with a named reason', () => {
    const snap = snapshot(spr(7, ['a.ts'], { isFork: true }), spr(9, ['a.ts']));
    expect(recheckStack(9, snap, opts())).toEqual({ action: 'hold', reason: 'unstackable-parent:fork:#7' });
  });

  test('two older chains: the lowest root is the parent and the other is reported', () => {
    const snap = snapshot(spr(5, ['a.ts']), spr(7, ['a.ts']), spr(9, ['a.ts']));
    expect(recheckStack(9, snap, opts())).toMatchObject({ action: 'restack', parent: 5, alsoOverlaps: [7] });
  });

  /** Applies each turn's decision to the snapshot, as the orchestrator does, and returns the base of #3 after every turn. */
  const basesOver = (turns: number, base: string, linearize: boolean): { bases: string[]; last: ReturnType<typeof recheckStack> } => {
    const prs = [spr(1, ['a.ts']), spr(2, ['b.ts']), spr(3, ['a.ts', 'b.ts'], { baseRefName: base })];
    const bases: string[] = [];
    let last: ReturnType<typeof recheckStack> = { action: 'none' };
    for (let turn = 0; turn < turns; turn++) {
      last = recheckStack(3, snapshot(...prs), opts());
      if (last.action === 'restack') prs[2].baseRefName = last.parentBranch;
      if (linearize && (last.action === 'restack' || last.action === 'keep')) {
        for (const n of last.alsoOverlaps) prs[n - 1].baseRefName = last.parentBranch;
      }
      bases.push(prs[2].baseRefName);
    }
    return { bases, last };
  };
  const [one, two] = ['blackhole/issue-1', 'blackhole/issue-2'];

  test('two unrelated older PRs: the PR takes one parent and keeps it on every later turn', () => {
    const { bases, last } = basesOver(4, 'main', false);
    expect(bases).toEqual([one, one, one, one]);
    expect(last).toEqual({ action: 'keep', parent: 1, parentBranch: one, alsoOverlaps: [2] });
    expect(basesOver(4, two, false).bases).toEqual([two, two, two, two]);
  });

  test('linearizing the other chain onto the kept parent ends in one line', () => {
    expect(basesOver(4, one, true)).toEqual({ bases: [one, two, two, two], last: { action: 'none' } });
  });

  test('an unknown snapshot is unknown, never none', () => {
    expect(recheckStack(9, { status: 'unknown', reason: 'list failed' }, opts())).toEqual({ action: 'unknown', reason: 'list failed' });
  });

  test('a PR missing from the snapshot is unknown', () => {
    expect(recheckStack(9, snapshot(spr(7, ['a.ts'])), opts()).action).toBe('unknown');
  });

  test('a merge-tree that cannot decide is unknown', () => {
    const snap = snapshot(spr(7, ['a.ts']), spr(9, ['a.ts']));
    expect(recheckStack(9, snap, opts('unknown')).action).toBe('unknown');
  });
});

describe('snapshotParentFiles', () => {
  test('maps queue issues to their PR files and leaves unknown files out', () => {
    const snap = snapshot(spr(7, ['a.ts']), spr(8, null));
    const files = snapshotParentFiles({ '1': { pr: 7 }, '2': { pr: 8 }, '3': { pr: null }, '4': {} }, snap);
    expect(files).toEqual({ '1': ['a.ts'] });
  });

  test('an unknown snapshot yields no files', () => {
    expect(snapshotParentFiles({ '1': { pr: 7 } }, { status: 'unknown', reason: 'x' })).toEqual({});
  });
});

describe('forgeParentState', () => {
  test('maps the landing vocabulary onto the one ForgeParentState classifyParentLanding reads', () => {
    expect(forgeParentState({ state: 'merged', mergedAt: 't', mergeCommitSha: 's' })).toEqual({ state: 'closed', merged: true });
    expect(forgeParentState({ state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null })).toEqual({ state: 'closed', merged: false });
    expect(forgeParentState({ state: 'open', mergedAt: null, mergeCommitSha: null })).toEqual({ state: 'open', merged: false });
  });
});

describe('parentLandedReport', () => {
  test('exit codes: 0 merged, 1 open, 4 closed unmerged, 3 unreadable', () => {
    const merged = parentLandedReport(12, { state: 'merged', mergedAt: '2026-01-02T03:04:05Z', mergeCommitSha: 'abc' });
    expect(merged.exit).toBe(0);
    expect(merged.report).toEqual({ parentPr: 12, state: 'merged', landed: true, mergedAt: '2026-01-02T03:04:05Z', mergeCommitSha: 'abc' });
    const open = parentLandedReport(12, { state: 'open', mergedAt: null, mergeCommitSha: null });
    expect(open.exit).toBe(1);
    expect(open.report?.landed).toBe(false);
    const closed = parentLandedReport(12, { state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null });
    expect(closed.exit).toBe(4);
    expect(closed.report?.landed).toBe(false);
    const folded = parentLandedReport(12, { state: 'folded-into', mergedAt: null, mergeCommitSha: null, foldedIntoPr: 99 });
    expect(folded.exit).toBe(5);
    expect(folded.report).toEqual({
      parentPr: 12,
      state: 'folded-into',
      landed: false,
      mergedAt: null,
      mergeCommitSha: null,
      foldedIntoPr: 99,
    });
    expect(parentLandedReport(12, null)).toEqual({ report: null, exit: 3 });
  });
});

describe('folded-into classification from PR row', () => {
  test('classifies closed PRs with fold markers as folded-into instead of closed-unmerged', () => {
    expect(parseFoldMarker('Folded-Into: #99')).toBe(99);
    expect(parseFoldMarker('Abandoned without merge')).toBeNull();

    const row = prLandingFromRow({ state: 'closed', merged: false, body: 'Summary\n\nFolded-Into: #99' }, () => ({ state: 'open' }));
    expect(row).toEqual({ state: 'folded-into', mergedAt: null, mergeCommitSha: null, foldedIntoPr: 99 });
    expect(forgeParentState(row!)).toEqual({ state: 'closed', merged: false, foldedInto: 99 });

    const abandoned = prLandingFromRow({ state: 'closed', merged: false, body: 'Superseded manually' });
    expect(abandoned).toEqual({ state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null });
  });
});
