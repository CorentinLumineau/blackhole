import { describe, expect, test } from 'bun:test';
import type { OpenPrSnapshot, SnapshotPr } from '../open-pr-snapshot.ts';
import * as barrel from '../native-stack.ts';
import {
  applyNativeStack,
  decideNativeStack,
  dissolveNativeStack,
  parentFromSnapshot,
  type NativeStackParent,
} from './mutate.ts';

describe('native-stack/mutate barrel re-export parity', () => {
  test('barrel re-exports identical mutate runtime functions', () => {
    expect(barrel.decideNativeStack).toBe(decideNativeStack);
    expect(barrel.parentFromSnapshot).toBe(parentFromSnapshot);
    expect(barrel.applyNativeStack).toBe(applyNativeStack);
    expect(barrel.dissolveNativeStack).toBe(dissolveNativeStack);
  });
});

describe('decideNativeStack', () => {
  const repo = 'owner/repo';
  const available = { status: 'available', reason: null } as const;
  const baseParent = (over: Partial<NativeStackParent> = {}): NativeStackParent => ({
    pr: 10,
    headRepo: repo,
    baseRef: 'main',
    headRef: 'feat/a',
    nativeStack: null,
    openChildren: [11],
    ...over,
  });

  test('creates on target branch and extends at top of stack', () => {
    expect(
      decideNativeStack({ stackApi: available, repo, targetBranch: 'main', child: { pr: 11, headRepo: repo }, parent: baseParent() }),
    ).toMatchObject({ action: 'create' });

    expect(
      decideNativeStack({
        stackApi: available,
        repo,
        targetBranch: 'main',
        child: { pr: 11, headRepo: repo },
        parent: baseParent({ baseRef: 'feat/root', nativeStack: { number: 4, position: 2, size: 2, base: 'main' } }),
      }),
    ).toMatchObject({ action: 'extend', stack: 4 });
  });

  test('returns manual when position < 1 even if position === size', () => {
    const res = decideNativeStack({
      stackApi: available,
      repo,
      targetBranch: 'main',
      child: { pr: 11, headRepo: repo },
      parent: baseParent({ nativeStack: { number: 4, position: 0, size: 0, base: 'main' } }),
    });
    expect(res.action).toBe('manual');
    expect(res.reason).toContain('not the top');
  });
});

describe('parentFromSnapshot', () => {
  const mkPr = (number: number, headRefName: string, baseRefName: string, extra: Partial<SnapshotPr> = {}): SnapshotPr => ({
    number,
    headRefName,
    headSha: 'abc',
    baseRefName,
    isFork: false,
    draft: false,
    createdAt: null,
    files: [],
    ...extra,
  });
  const snap = (prs: SnapshotPr[]): OpenPrSnapshot & { status: 'ok' } => ({ status: 'ok', prs, filesSource: 'rest' });

  test('reports position 0 and size 0 when the bottom PR is not present in the snapshot', () => {
    const s = snap([mkPr(10, 'b', 'a', { nativeStack: { number: 5, position: 2, size: 2, bottom: 9 } })]);
    expect(parentFromSnapshot(s, 'o/r', 10)?.nativeStack).toEqual({ number: 5, position: 0, size: 0, base: '' });
  });
});

describe('applyNativeStack', () => {
  test('uses fallback message when stderr is empty on failure', () => {
    const res = applyNativeStack(
      { action: 'create', reason: 'linear' },
      { repo: 'o/r', parentPr: 1, childPr: 2, call: () => ({ status: 1, stdout: '', stderr: '   ' }) },
    );
    expect(res).toEqual({ action: 'manual', reason: 'native stack call failed after 1 attempt(s): native stack call failed', attempts: 1 });
  });
});

describe('dissolveNativeStack', () => {
  test('rejects invalid repo slugs without invoking DELETE', () => {
    let called = false;
    const res = dissolveNativeStack({
      repo: '../bad',
      stack: 5,
      topPr: 11,
      call: () => {
        called = true;
        return { status: 0, stdout: '', stderr: '' };
      },
      stillMember: () => false,
    });
    expect(called).toBe(false);
    expect(res).toEqual({ dissolved: false, reason: 'invalid repository slug', attempts: 0 });
  });

  test('retries HTTP 409 and accepts HTTP 410 when re-probe confirms non-membership', () => {
    let calls = 0;
    const res = dissolveNativeStack({
      repo: 'o/r',
      stack: 5,
      topPr: 11,
      call: () =>
        ++calls === 1
          ? { status: 1, stdout: '', stderr: 'gh: Conflict (HTTP 409)' }
          : { status: 1, stdout: '', stderr: 'gh: Gone (HTTP 410)' },
      stillMember: () => false,
    });
    expect(calls).toBe(2);
    expect(res).toMatchObject({ dissolved: true, attempts: 2 });
  });

  test('uses fallback message when DELETE fails with empty stderr', () => {
    const res = dissolveNativeStack({
      repo: 'o/r',
      stack: 5,
      topPr: 11,
      call: () => ({ status: 1, stdout: '', stderr: '' }),
      stillMember: () => false,
    });
    expect(res).toEqual({
      dissolved: false,
      reason: 'could not dissolve native stack #5 after 1 attempt(s): native stack dissolve failed',
      attempts: 1,
    });
  });
});
