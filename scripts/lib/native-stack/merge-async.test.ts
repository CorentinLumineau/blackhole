import { describe, expect, test } from 'bun:test';
import * as barrel from '../native-stack.ts';
import {
  decideMergeStacksTransport,
  enqueueMergeAsync,
  handleFoldTransition,
  merge_stacks,
  parseMergeAsyncPoll,
  pollMergeAsync,
  type MergeAsyncCall,
} from './merge-async.ts';

describe('native-stack/merge-async barrel re-export parity', () => {
  test('barrel re-exports identical merge-async runtime functions', () => {
    expect(barrel.decideMergeStacksTransport).toBe(decideMergeStacksTransport);
    expect(barrel.parseMergeAsyncPoll).toBe(parseMergeAsyncPoll);
    expect(barrel.merge_stacks).toBe(merge_stacks);
  });
});

describe('handleFoldTransition', () => {
  const stack = { number: 5, position: 3, size: 3, bottom: 9 };

  test('advises sync with combined reason when dissolve succeeds', () => {
    const res = handleFoldTransition(
      {
        repo: 'o/r',
        pr: 11,
        nativeStack: stack,
        dissolveCall: () => ({ status: 0, stdout: '', stderr: '' }),
        stillMember: () => false,
      },
      'top PR folding',
    );
    expect(res).toEqual({
      transport: 'sync',
      status: 'advised',
      reason: 'top PR folding; dissolved native stack #5 for fold delivery of PR #11',
      attempts: 0,
    });
  });

  test('refuses fold when dissolve fails', () => {
    const res = handleFoldTransition(
      {
        repo: 'o/r',
        pr: 11,
        nativeStack: stack,
        dissolveCall: () => ({ status: 1, stdout: '', stderr: 'HTTP 403' }),
        stillMember: () => false,
      },
      'top PR folding',
    );
    expect(res).toMatchObject({ transport: 'refused', status: 'refused', attempts: 0 });
    expect(res.reason).toContain('403');
  });
});

describe('enqueueMergeAsync', () => {
  test('returns done: false with uuid when enqueued', () => {
    const res = enqueueMergeAsync(
      () => ({ status: 0, stdout: '{"status":"enqueued","details":{"uuid":"u-1"}}', stderr: '' }),
      'repos/o/r/pulls/9/merge-async',
      { sha: 'a'.repeat(40), mergeMethod: 'squash' },
    );
    expect(res).toEqual({ done: false, uuid: 'u-1' });
  });

  test('handles immediate merge with custom message and missing uuid/stderr fallbacks', () => {
    expect(
      enqueueMergeAsync(
        () => ({ status: 0, stdout: '{"status":"merged","details":{"message":"Instant merge","uuid":"u-0"}}', stderr: '' }),
        'repos/o/r/pulls/9/merge-async',
        { sha: 'a'.repeat(40), mergeMethod: 'merge' },
      ),
    ).toEqual({
      done: true,
      result: { transport: 'async', status: 'merged', reason: 'Instant merge', uuid: 'u-0', attempts: 1 },
    });

    expect(
      enqueueMergeAsync(
        () => ({ status: 1, stdout: '', stderr: '   ' }),
        'repos/o/r/pulls/9/merge-async',
        { sha: 'a'.repeat(40), mergeMethod: 'rebase' },
      ),
    ).toEqual({
      done: true,
      result: { transport: 'async', status: 'failed', reason: 'merge-async enqueue failed', uuid: '', attempts: 1 },
    });
  });
});

describe('pollMergeAsync', () => {
  test('keeps polling across empty/pending states until merged and sleeps between attempts', () => {
    const responses = ['{}', '{"status":"enqueued"}', '{"status":"merged"}'];
    const sleeps: number[] = [];
    let i = 0;
    const res = pollMergeAsync(
      () => ({ status: 0, stdout: responses[i++]!, stderr: '' }),
      'repos/o/r/pulls/9/merge-async',
      'u-2',
      { pollAttempts: 4, pollIntervalMs: 10, sleep: (ms) => sleeps.push(ms) },
    );
    expect(res).toEqual({ transport: 'async', status: 'merged', reason: 'merged', uuid: 'u-2', attempts: 3 });
    expect(sleeps).toEqual([10, 10]);
  });

  test('reports failed status with custom details message and pending with empty stderr fallback', () => {
    expect(
      pollMergeAsync(
        () => ({ status: 0, stdout: '{"status":"failed","details":{"message":"head changed"}}', stderr: '' }),
        'repos/o/r/pulls/9/merge-async',
        'u-3',
        { pollAttempts: 2, pollIntervalMs: 0 },
      ),
    ).toEqual({ transport: 'async', status: 'failed', reason: 'head changed', uuid: 'u-3', attempts: 1 });

    expect(
      pollMergeAsync(
        () => ({ status: 1, stdout: '', stderr: '' }),
        'repos/o/r/pulls/9/merge-async',
        'u-4',
        { pollAttempts: 2, pollIntervalMs: 0 },
      ),
    ).toEqual({ transport: 'async', status: 'pending', reason: 'merge-async poll failed', uuid: 'u-4', attempts: 1 });
  });
});

describe('merge_stacks edge cases', () => {
  test('refuses invalid repo slug before calling merge-async', () => {
    let called = false;
    const call: MergeAsyncCall = () => {
      called = true;
      return { status: 0, stdout: '{}', stderr: '' };
    };
    const res = merge_stacks({
      repo: '../bad',
      pr: 9,
      sha: 'a'.repeat(40),
      mergeMethod: 'squash',
      nativeStack: { number: 5, position: 1, size: 2, bottom: 9 },
      call,
    });
    expect(called).toBe(false);
    expect(res).toEqual({ transport: 'refused', status: 'refused', reason: 'invalid repository slug', attempts: 0 });
  });

  test('parseMergeAsyncPoll handles empty string as empty object', () => {
    expect(parseMergeAsyncPoll('')).toEqual({});
  });
});
