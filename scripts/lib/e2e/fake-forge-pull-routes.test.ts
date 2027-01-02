import { describe, expect, test } from 'bun:test';
import { handle } from './fake-forge.ts';
import { parseArgv } from './fake-forge-argv.ts';
import { PULL_ROUTES } from './fake-forge-pull-routes.ts';
import { dispatchApiRoute } from './fake-forge-routes.ts';
import { FIXED_TIME, UNSCRIPTED_STATUS, prRow, type ForgeContext, type ForgeState } from './fake-forge-state.ts';

const seedPrState = (): ForgeState => ({
  repo: 'acme/widgets',
  issues: [{ number: 1, title: 'Issue 1' }],
  prs: [
    {
      number: 10,
      title: 'Feature PR',
      body: 'Closes #1',
      head: { ref: 'feat/1', sha: 'a'.repeat(40), repo: { full_name: 'acme/widgets' } },
      base: { ref: 'main', repo: { full_name: 'acme/widgets' } },
      mergeable: true,
    },
  ],
  prFiles: { '10': ['src/a.ts', 'src/b.ts'] },
});

const run = (state: ForgeState, argv: string[], stdin = '', ctx: ForgeContext = {}) => {
  const req = parseArgv(argv);
  if (!req) throw new Error(`parseArgv failed for ${argv.join(' ')}`);
  return dispatchApiRoute(state, argv, req, stdin, ctx, PULL_ROUTES);
};

describe('fake-forge-pull-routes', () => {
  test('listPulls strips mergeable, filters by owner:ref, and leaves bare head ref unscripted', () => {
    const state = seedPrState();
    const listed = JSON.parse(run(state, ['api', 'repos/acme/widgets/pulls?head=acme:feat/1']).stdout);
    expect(listed).toHaveLength(1);
    expect('mergeable' in listed[0]).toBe(false);
    expect(run(state, ['api', 'repos/acme/widgets/pulls?head=feat/1']).status).toBe(UNSCRIPTED_STATUS);
    expect(JSON.parse(run(state, ['api', 'repos/acme/widgets/pulls/10']).stdout).mergeable).toBe(true);
    expect(run(state, ['api', 'repos/acme/widgets/pulls/999']).status).toBe(1);
  });

  test('createPull, patchPull, listPullFiles, and reviews update state cleanly', () => {
    const state = seedPrState();
    const created = run(
      state,
      ['api', '-X', 'POST', 'repos/acme/widgets/pulls', '--input', '-'],
      JSON.stringify({ title: 'Second', head: 'feat/2', base: 'main' }),
      { headSha: () => 'b'.repeat(40) },
    );
    expect(created.write).toMatchObject({ op: 'pr-create', number: 11, head: 'feat/2' });
    expect(JSON.parse(created.stdout).head.sha).toBe('b'.repeat(40));

    const patched = run(
      created.state,
      ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/10', '--input', '-'],
      JSON.stringify({ title: 'Renamed', base: 'release' }),
    );
    expect(patched.write).toEqual({ op: 'pr-edit', number: 10, fields: ['title', 'base'] });
    expect(JSON.parse(patched.stdout)).toMatchObject({ title: 'Renamed', base: { ref: 'release' } });

    expect(JSON.parse(run(state, ['api', 'repos/acme/widgets/pulls/10/files']).stdout)).toEqual([
      { filename: 'src/a.ts' },
      { filename: 'src/b.ts' },
    ]);

    const reviewed = run(
      state,
      ['api', '-X', 'POST', 'repos/acme/widgets/pulls/10/reviews', '--input', '-'],
      JSON.stringify({ event: 'APPROVE', body: 'Ship it' }),
    );
    expect(reviewed.write).toEqual({ op: 'pr-review', number: 10, state: 'APPROVED', body: 'Ship it' });
    expect(JSON.parse(run(reviewed.state, ['api', 'repos/acme/widgets/pulls/10/reviews']).stdout)).toHaveLength(1);
  });

  test('mergePull and updatePullBranch enforce head sha guards and origin merge outcomes', () => {
    const state = seedPrState();
    const stale = run(state, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge', '--input', '-'], JSON.stringify({ sha: 'bad' }));
    expect(stale).toMatchObject({ status: 1, stderr: 'gh: Head branch was modified (HTTP 409)\n' });

    const conflict = run(state, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge', '--input', '-'], '{}', { merge: () => ({ conflict: true }) });
    expect(conflict).toMatchObject({ status: 1, stderr: 'gh: Pull Request is not mergeable (HTTP 405)\n' });

    const failed = run(state, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge', '--input', '-'], '{}', { merge: () => ({ failed: 'disk full' }) });
    expect(failed).toMatchObject({ status: 1, stderr: 'gh: disk full (HTTP 500)\n', write: { op: 'pr-merge-failed', number: 10, reason: 'disk full' } });

    const staleBranch = run(
      state,
      ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/update-branch', '--input', '-'],
      JSON.stringify({ expected_head_sha: 'wrong' }),
    );
    expect(staleBranch).toMatchObject({ status: 1, stderr: 'gh: expected head sha does not match (HTTP 422)\n' });

    const updated = run(
      state,
      ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/update-branch', '--input', '-'],
      JSON.stringify({ expected_head_sha: 'a'.repeat(40) }),
    );
    expect(updated.status).toBe(0);
    expect(prRow(updated.state.prs[0], state.repo).head.sha).not.toBe('a'.repeat(40));
  });

  test('mergePull refuses closed-unmerged and already-merged PRs with HTTP 405 without merging or closing issues', () => {
    const base = seedPrState();

    // 1. REST merge on a closed-unmerged PR (both without sha and with a stale sha; HTTP 405 takes precedence over 409)
    const closedState: ForgeState = { ...base, prs: [{ ...base.prs[0], state: 'closed' }] };
    for (const payload of ['{}', JSON.stringify({ sha: 'stale-sha' })]) {
      let closedMergeCalled = false;
      const closedRes = run(closedState, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge', '--input', '-'], payload, {
        merge: () => {
          closedMergeCalled = true;
          return { sha: 'c'.repeat(40) };
        },
      });
      expect(closedRes).toMatchObject({ status: 1, stdout: '', stderr: 'gh: Pull Request is not mergeable (HTTP 405)\n' });
      expect(closedRes.write).toBeUndefined();
      expect(closedMergeCalled).toBe(false);
      expect(closedRes.state).toEqual(closedState);
      expect(closedRes.state.prs[0].merged_at).toBeUndefined();
      expect(closedRes.state.issues[0].state).toBeUndefined();
    }

    // 2. REST merge on already-merged PRs (both with state: 'closed' and without explicit state)
    for (const mergedPr of [
      { ...base.prs[0], state: 'closed', merged_at: FIXED_TIME },
      { ...base.prs[0], merged_at: FIXED_TIME },
    ]) {
      const mergedState: ForgeState = { ...base, prs: [mergedPr] };
      let mergedCallCount = 0;
      const mergedRes = run(
        mergedState,
        ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge', '--input', '-'],
        '{}',
        {
          merge: () => {
            mergedCallCount += 1;
            return { sha: 'd'.repeat(40) };
          },
        },
      );
      expect(mergedRes).toMatchObject({ status: 1, stdout: '', stderr: 'gh: Pull Request is not mergeable (HTTP 405)\n' });
      expect(mergedRes.write).toBeUndefined();
      expect(mergedCallCount).toBe(0);
      expect(mergedRes.state).toEqual(mergedState);
      expect(mergedRes.state.issues[0].state).toBeUndefined();
    }

    // 3. Porcelain `gh pr merge` on a closed-unmerged PR refuses without merging or closing linked issues
    let porcelainMergeCalled = false;
    const porcelainRes = handle(closedState, ['pr', 'merge', '10', '--squash'], '', {
      merge: () => {
        porcelainMergeCalled = true;
        return { sha: 'e'.repeat(40) };
      },
    });
    expect(porcelainRes).toMatchObject({ status: 1, stdout: '', stderr: 'gh: Pull Request is not mergeable (HTTP 405)\n' });
    expect(porcelainRes.write).toBeUndefined();
    expect(porcelainMergeCalled).toBe(false);
    expect(porcelainRes.state).toEqual(closedState);
    expect(porcelainRes.state.prs[0].merged_at).toBeUndefined();
    expect(porcelainRes.state.issues[0].state).toBeUndefined();

    // 4. Open PR merge continues to succeed and close linked issues
    let openMergeCalled = false;
    const openRes = run(
      base,
      ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge', '--input', '-'],
      JSON.stringify({ merge_method: 'squash', sha: 'a'.repeat(40) }),
      {
        merge: () => {
          openMergeCalled = true;
          return { sha: 'f'.repeat(40) };
        },
      },
    );
    expect(openRes.status).toBe(0);
    expect(openMergeCalled).toBe(true);
    expect(JSON.parse(openRes.stdout)).toEqual({
      sha: 'f'.repeat(40),
      merged: true,
      message: 'Pull Request successfully merged',
    });
    expect(openRes.state.prs[0]).toMatchObject({ state: 'closed', merged_at: FIXED_TIME });
    expect(openRes.state.issues[0]).toMatchObject({ number: 1, state: 'closed' });
  });

  test('merge-async handles refused, failed, immediate merged, and multi-poll transitions', () => {
    const sha = 'a'.repeat(40);
    const refusedState: ForgeState = { ...seedPrState(), mergeAsync: { '10': { status: 'refused' } } };
    expect(run(refusedState, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }))).toMatchObject({
      status: 1,
      stderr: 'gh: Pull request cannot be merged (HTTP 409)\n',
    });

    const failedState: ForgeState = { ...seedPrState(), mergeAsync: { '10': { status: 'failed', uuid: 'u-fail', message: 'boom' } } };
    const failRes = run(failedState, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    expect(JSON.parse(failRes.stdout)).toEqual({ status: 'failed', details: { uuid: 'u-fail', message: 'boom' } });

    const asyncState: ForgeState = { ...seedPrState(), mergeAsync: { '10': { uuid: 'u-1', pollsUntilMerged: 2 } } };
    const enq = run(asyncState, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    expect(JSON.parse(enq.stdout).status).toBe('enqueued');

    expect(run(enq.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/wrong-uuid']).status).toBe(1);
    const poll1 = run(enq.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-1']);
    expect(JSON.parse(poll1.stdout).status).toBe('pending');
    const poll2 = run(poll1.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-1']);
    expect(JSON.parse(poll2.stdout).status).toBe('merged');
    expect(poll2.state.prs[0].merged_at).toBeTruthy();
  });

  test('enqueueMergeAsync refuses closed-unmerged and already-merged PRs with HTTP 405 without merging or recording a write', () => {
    const base = seedPrState();
    const sha = 'a'.repeat(40);

    // 1. Closed-unmerged PR: HTTP 405 for matching sha, stale sha, and omitted sha (405 precedes 409)
    const closedState: ForgeState = { ...base, prs: [{ ...base.prs[0], state: 'closed' }] };
    for (const payload of [JSON.stringify({ sha }), JSON.stringify({ sha: 'stale-sha' }), '{}']) {
      const res = run(closedState, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], payload);
      expect(res).toMatchObject({ status: 1, stdout: '', stderr: 'gh: Pull Request is not mergeable (HTTP 405)\n' });
      expect(res.write).toBeUndefined();
      expect(res.state).toEqual(closedState);
      expect(res.state.prs[0].merged_at).toBeUndefined();
      expect(res.state.issues[0].state).toBeUndefined();
    }

    // 2. Already-merged PRs (both with state: 'closed' and without explicit state)
    for (const mergedPr of [
      { ...base.prs[0], state: 'closed', merged_at: FIXED_TIME },
      { ...base.prs[0], merged_at: FIXED_TIME },
    ]) {
      const mergedState: ForgeState = { ...base, prs: [mergedPr] };
      const res = run(mergedState, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
      expect(res).toMatchObject({ status: 1, stdout: '', stderr: 'gh: Pull Request is not mergeable (HTTP 405)\n' });
      expect(res.write).toBeUndefined();
      expect(res.state).toEqual(mergedState);
      expect(res.state.issues[0].state).toBeUndefined();
    }

    // 3. Re-enqueuing an immediately-merged PR refuses with HTTP 405 and no duplicate write
    const first = run(base, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    expect(first.status).toBe(0);
    expect(first.write).toMatchObject({ op: 'pr-merge-async', number: 10 });
    const duplicate = run(first.state, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    expect(duplicate).toMatchObject({ status: 1, stdout: '', stderr: 'gh: Pull Request is not mergeable (HTTP 405)\n' });
    expect(duplicate.write).toBeUndefined();
    expect(duplicate.state).toEqual(first.state);
  });

  test('pollMergeAsync fails closed-before-completion PRs without merging while preserving idempotent merged re-polls', () => {
    const sha = 'a'.repeat(40);

    // 1. PR closed after enqueue and before completion returns failed without calling markPrMerged or closing issues
    const asyncState: ForgeState = { ...seedPrState(), mergeAsync: { '10': { uuid: 'u-close', pollsUntilMerged: 1 } } };
    const enq = run(asyncState, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    expect(JSON.parse(enq.stdout).status).toBe('enqueued');

    const closed = run(enq.state, ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/10', '--input', '-'], JSON.stringify({ state: 'closed' }));
    expect(closed.status).toBe(0);

    const pollAfterClose = run(closed.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-close']);
    expect(pollAfterClose.status).toBe(0);
    expect(JSON.parse(pollAfterClose.stdout)).toEqual({
      status: 'failed',
      details: { uuid: 'u-close', message: 'Pull Request is not mergeable' },
    });
    expect(pollAfterClose.state.prs[0].merged_at).toBeUndefined();
    expect(pollAfterClose.state.issues[0].state).toBeUndefined();
    expect(pollAfterClose.state.mergeAsync?.['10']?.status).toBe('failed');

    // Subsequent poll stays failed with the same message
    const repollFailed = run(pollAfterClose.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-close']);
    expect(repollFailed.status).toBe(0);
    expect(JSON.parse(repollFailed.stdout)).toEqual({
      status: 'failed',
      details: { uuid: 'u-close', message: 'Pull Request is not mergeable' },
    });
    expect(repollFailed.state.prs[0].merged_at).toBeUndefined();
    expect(repollFailed.state.issues[0].state).toBeUndefined();

    // 2. PR closed while pending (after an intermediate poll) also fails without merging
    const pendingState: ForgeState = { ...seedPrState(), mergeAsync: { '10': { uuid: 'u-pend', pollsUntilMerged: 2 } } };
    const enqPending = run(pendingState, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    const firstPoll = run(enqPending.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-pend']);
    expect(JSON.parse(firstPoll.stdout).status).toBe('pending');
    const closedWhilePending = run(firstPoll.state, ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/10', '--input', '-'], JSON.stringify({ state: 'closed' }));
    const secondPoll = run(closedWhilePending.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-pend']);
    expect(secondPoll.status).toBe(0);
    expect(JSON.parse(secondPoll.stdout)).toEqual({
      status: 'failed',
      details: { uuid: 'u-pend', message: 'Pull Request is not mergeable' },
    });
    expect(secondPoll.state.prs[0].merged_at).toBeUndefined();
    expect(secondPoll.state.issues[0].state).toBeUndefined();

    // 3. Idempotent re-polling of an already-merged async job continues to return merged
    const openAsync: ForgeState = { ...seedPrState(), mergeAsync: { '10': { uuid: 'u-ok', pollsUntilMerged: 1 } } };
    const enqOk = run(openAsync, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    const mergedPoll = run(enqOk.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-ok']);
    expect(JSON.parse(mergedPoll.stdout).status).toBe('merged');
    expect(mergedPoll.state.prs[0]).toMatchObject({ state: 'closed', merged_at: FIXED_TIME });
    expect(mergedPoll.state.issues[0]).toMatchObject({ number: 1, state: 'closed' });

    const repollMerged = run(mergedPoll.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-ok']);
    expect(repollMerged.status).toBe(0);
    expect(JSON.parse(repollMerged.stdout)).toEqual({
      status: 'merged',
      details: { uuid: 'u-ok', message: 'Pull request was merged.' },
    });
  });

  test('immediate merge-async saves merged status so subsequent polls return merged', () => {
    const sha = 'a'.repeat(40);

    // 1. Pre-configured immediate merge (pollsUntilMerged: 0)
    const immediateState: ForgeState = { ...seedPrState(), mergeAsync: { '10': { uuid: 'u0', pollsUntilMerged: 0 } } };
    const enq = run(immediateState, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    expect(enq.status).toBe(0);
    expect(JSON.parse(enq.stdout)).toEqual({
      status: 'merged',
      details: { uuid: 'u0', message: 'Pull request was merged.' },
    });
    expect(enq.state.prs[0]).toMatchObject({ state: 'closed', merged_at: FIXED_TIME });
    expect(enq.state.issues[0]).toMatchObject({ number: 1, state: 'closed' });
    expect(enq.state.mergeAsync?.['10']?.status).toBe('merged');

    const pollAfterImmediate = run(enq.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u0']);
    expect(pollAfterImmediate.status).toBe(0);
    expect(JSON.parse(pollAfterImmediate.stdout)).toEqual({
      status: 'merged',
      details: { uuid: 'u0', message: 'Pull request was merged.' },
    });

    // 2. Direct immediate merge with no pre-configured mergeAsync entry
    const direct = run(seedPrState(), ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    expect(direct.status).toBe(0);
    expect(JSON.parse(direct.stdout)).toEqual({
      status: 'merged',
      details: { uuid: 'merge-async-10', message: 'Pull request was merged.' },
    });
    const pollAfterDirect = run(direct.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/merge-async-10']);
    expect(pollAfterDirect.status).toBe(0);
    expect(JSON.parse(pollAfterDirect.stdout)).toEqual({
      status: 'merged',
      details: { uuid: 'merge-async-10', message: 'Pull request was merged.' },
    });
  });

  test('pollMergeAsync fails without calling markPrMerged when the PR is merged externally between enqueue and poll', () => {
    const sha = 'a'.repeat(40);
    const externalMergedAt = '2025-12-31T00:00:00Z';

    // 1. PR externally marked merged (both with state: 'closed' and with state still open)
    for (const [uuid, externalPatch] of [
      ['u-ext-closed', { state: 'closed', merged_at: externalMergedAt }],
      ['u-ext-open', { merged_at: externalMergedAt }],
    ] as const) {
      const asyncState: ForgeState = { ...seedPrState(), mergeAsync: { '10': { uuid, pollsUntilMerged: 1 } } };
      const enq = run(asyncState, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
      expect(JSON.parse(enq.stdout).status).toBe('enqueued');

      const externallyMerged: ForgeState = {
        ...enq.state,
        prs: [{ ...enq.state.prs[0], ...externalPatch }],
      };
      const poll = run(externallyMerged, ['api', `repos/acme/widgets/pulls/10/merge-async/${uuid}`]);
      expect(poll.status).toBe(0);
      expect(JSON.parse(poll.stdout)).toEqual({
        status: 'failed',
        details: { uuid, message: 'Pull Request is not mergeable' },
      });
      // markPrMerged was NOT called: original merged_at and unclosed linked issue stay untouched
      expect(poll.state.prs[0].merged_at).toBe(externalMergedAt);
      expect(poll.state.issues[0].state).toBeUndefined();
      expect(poll.state.mergeAsync?.['10']?.status).toBe('failed');
    }

    // 2. PR merged externally via synchronous PUT /pulls/10/merge between enqueue and poll
    const syncRaceState: ForgeState = { ...seedPrState(), mergeAsync: { '10': { uuid: 'u-ext-sync', pollsUntilMerged: 1 } } };
    const enqSync = run(syncRaceState, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    const mergedSync = run(enqSync.state, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge', '--input', '-'], JSON.stringify({ sha }));
    expect(mergedSync.status).toBe(0);
    const pollAfterSyncMerge = run(mergedSync.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-ext-sync']);
    expect(pollAfterSyncMerge.status).toBe(0);
    expect(JSON.parse(pollAfterSyncMerge.stdout)).toEqual({
      status: 'failed',
      details: { uuid: 'u-ext-sync', message: 'Pull Request is not mergeable' },
    });
  });

  test('reopening a PR after a failed merge-async poll allows a fresh enqueue and merge without poisoning', () => {
    const sha = 'a'.repeat(40);
    const asyncState: ForgeState = { ...seedPrState(), mergeAsync: { '10': { uuid: 'u-reopen', pollsUntilMerged: 1 } } };

    // Enqueue -> close -> poll (fails)
    const enq1 = run(asyncState, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    expect(JSON.parse(enq1.stdout).status).toBe('enqueued');
    const closed = run(enq1.state, ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/10', '--input', '-'], JSON.stringify({ state: 'closed' }));
    const failedPoll = run(closed.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-reopen']);
    expect(JSON.parse(failedPoll.stdout)).toEqual({
      status: 'failed',
      details: { uuid: 'u-reopen', message: 'Pull Request is not mergeable' },
    });

    // Reopen -> polling the old failed job before re-enqueue remains failed
    const reopened = run(failedPoll.state, ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/10', '--input', '-'], JSON.stringify({ state: 'open' }));
    const stalePoll = run(reopened.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-reopen']);
    expect(JSON.parse(stalePoll.stdout)).toEqual({
      status: 'failed',
      details: { uuid: 'u-reopen', message: 'Pull Request is not mergeable' },
    });

    // Re-enqueue on the reopened PR clears the prior poll failure and merges cleanly on poll
    const enq2 = run(stalePoll.state, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    expect(enq2.status).toBe(0);
    expect(JSON.parse(enq2.stdout)).toEqual({
      status: 'enqueued',
      details: { uuid: 'u-reopen', message: 'Merge enqueued.' },
    });
    const mergedPoll = run(enq2.state, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-reopen']);
    expect(mergedPoll.status).toBe(0);
    expect(JSON.parse(mergedPoll.stdout)).toEqual({
      status: 'merged',
      details: { uuid: 'u-reopen', message: 'Pull request was merged.' },
    });
    expect(mergedPoll.state.prs[0]).toMatchObject({ state: 'closed', merged_at: FIXED_TIME });
    expect(mergedPoll.state.issues[0]).toMatchObject({ number: 1, state: 'closed' });

    // Scripted status: 'failed' continues to return failed on enqueue even after polling
    const scriptedFailed: ForgeState = { ...seedPrState(), mergeAsync: { '10': { status: 'failed', uuid: 'u-scripted', message: 'boom' } } };
    const polledScripted = run(scriptedFailed, ['api', 'repos/acme/widgets/pulls/10/merge-async/u-scripted']);
    const enqScripted = run(polledScripted.state, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/10/merge-async', '--input', '-'], JSON.stringify({ sha }));
    expect(JSON.parse(enqScripted.stdout)).toEqual({
      status: 'failed',
      details: { uuid: 'u-scripted', message: 'boom' },
    });
  });
});
