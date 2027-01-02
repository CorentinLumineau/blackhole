import { describe, expect, test } from 'bun:test';
import { parseArgv } from './fake-forge-argv.ts';
import { CORE_ROUTES, dispatchApiRoute, matchPattern, type RouteDef } from './fake-forge-routes.ts';
import { UNSCRIPTED_STATUS, ok, type ForgeContext, type ForgeState } from './fake-forge-state.ts';

const seedState = (): ForgeState => ({
  repo: 'acme/widgets',
  user: { login: 'bot' },
  issues: [
    { number: 1, title: 'First', labels: ['bug', 'p1'], assignees: [{ login: 'alice' }] },
    { number: 2, title: 'Second', state: 'closed', labels: ['docs'] },
  ],
  prs: [{ number: 10, title: 'PR 10' }],
  comments: { '10': [{ id: 1, body: 'owner note' }] },
  branches: { main: 'a'.repeat(40) },
  checkRuns: { ['a'.repeat(40)]: [{ id: 1, name: 'ci', status: 'completed', conclusion: 'success' }] },
  statuses: {
    ['a'.repeat(40)]: [{ context: 'lint', state: 'pending' }],
    ['b'.repeat(40)]: [{ context: 'lint', state: 'failure' }],
  },
  workflowRuns: { ['a'.repeat(40)]: [{ id: 55, conclusion: 'success' }] },
  workflowJobs: { '55': [{ id: 77, name: 'build' }] },
  jobLogs: { '77': 'raw log line\n' },
  stacks: [{ number: 1, open: true }],
});

const run = (state: ForgeState, argv: string[], stdin = '', ctx: ForgeContext = {}, routes: RouteDef[] = CORE_ROUTES) => {
  const req = parseArgv(argv);
  if (!req) throw new Error(`parseArgv failed for ${argv.join(' ')}`);
  return dispatchApiRoute(state, argv, req, stdin, ctx, routes);
};

describe('fake-forge-routes', () => {
  test('matchPattern matches literals and captures :params', () => {
    expect(matchPattern(['issues', ':id', 'labels', ':name'], ['issues', '4', 'labels', 'bug'])).toEqual({ id: '4', name: 'bug' });
    expect(matchPattern(['issues', ':id'], ['issues', '4', 'extra'])).toBeNull();
    expect(matchPattern(['issues', ':id'], ['pulls', '4'])).toBeNull();
  });

  test('dispatchApiRoute handles top-level /user, /rate_limit, wrong repo, and custom OCP routes', () => {
    const state = seedState();
    expect(JSON.parse(run(state, ['api', 'user']).stdout)).toEqual({ login: 'bot' });
    expect(JSON.parse(run(state, ['api', 'rate_limit']).stdout).rate.limit).toBe(5000);
    expect(run(state, ['api', 'repos/other/repo/issues']).status).toBe(UNSCRIPTED_STATUS);

    const custom: RouteDef[] = [{ method: 'GET', pattern: ['ping', ':tag'], run: ({ state: s, segments }) => ok(s, { pong: segments.tag }) }];
    expect(JSON.parse(run(state, ['api', 'repos/acme/widgets/ping/v1'], '', {}, custom).stdout)).toEqual({ pong: 'v1' });
  });

  test('ISSUE_ROUTES handle list filtering, patch, comments on PRs, labels, and assignees', () => {
    const state = seedState();
    const filtered = JSON.parse(run(state, ['api', 'repos/acme/widgets/issues?state=all&labels=bug,p1']).stdout);
    expect(filtered.map((i: { number: number }) => i.number)).toEqual([1]);

    const patched = run(state, ['api', '-X', 'PATCH', 'repos/acme/widgets/issues/1', '--input', '-'], JSON.stringify({ title: 'Updated' }));
    expect(patched.write).toEqual({ op: 'issue-edit', number: 1, fields: ['title'] });
    expect(JSON.parse(patched.stdout).title).toBe('Updated');

    // Comments endpoint supports PR numbers as GitHub's issues/:id/comments API does.
    expect(JSON.parse(run(state, ['api', 'repos/acme/widgets/issues/10/comments']).stdout)).toEqual([{ id: 1, body: 'owner note' }]);
    const posted = run(state, ['api', '-X', 'POST', 'repos/acme/widgets/issues/10/comments', '--input', '-'], JSON.stringify({ body: 'LGTM' }));
    expect(posted.write).toEqual({ op: 'comment', number: 10, body: 'LGTM' });
    expect(run(state, ['api', 'repos/acme/widgets/issues/999/comments']).status).toBe(1);

    const assigned = run(state, ['api', '-X', 'POST', 'repos/acme/widgets/issues/1/assignees', '--input', '-'], JSON.stringify({ assignees: ['alice', 'bob'] }));
    expect(JSON.parse(assigned.stdout).assignees).toEqual([{ login: 'alice' }, { login: 'bob' }]);
  });

  test('patchIssue normalizes string[] and object assignees and preserves them across subsequent POST /assignees', () => {
    const state: ForgeState = {
      ...seedState(),
      issues: [{ number: 1, title: 'First', labels: ['bug'] }],
    };

    // GitHub REST sends string[] for PATCH assignees; both returned row and stored state must hold { login } objects.
    const patchedStr = run(
      state,
      ['api', '-X', 'PATCH', 'repos/acme/widgets/issues/1', '--input', '-'],
      JSON.stringify({ assignees: ['alice'] }),
    );
    expect(patchedStr.status).toBe(0);
    expect(JSON.parse(patchedStr.stdout).assignees).toEqual([{ login: 'alice' }]);
    expect(patchedStr.state.issues[0].assignees).toEqual([{ login: 'alice' }]);

    // Subsequent POST /assignees reads state.issues[0].assignees and must keep "alice" alongside "bob".
    const addedBob = run(
      patchedStr.state,
      ['api', '-X', 'POST', 'repos/acme/widgets/issues/1/assignees', '--input', '-'],
      JSON.stringify({ assignees: ['bob'] }),
    );
    expect(addedBob.status).toBe(0);
    expect(JSON.parse(addedBob.stdout).assignees).toEqual([{ login: 'alice' }, { login: 'bob' }]);
    expect(addedBob.state.issues[0].assignees).toEqual([{ login: 'alice' }, { login: 'bob' }]);

    // Object-shaped assignees and clearing via [] also work cleanly.
    const patchedObj = run(
      addedBob.state,
      ['api', '-X', 'PATCH', 'repos/acme/widgets/issues/1', '--input', '-'],
      JSON.stringify({ assignees: [{ login: 'alice' }] }),
    );
    expect(JSON.parse(patchedObj.stdout).assignees).toEqual([{ login: 'alice' }]);
    expect(patchedObj.state.issues[0].assignees).toEqual([{ login: 'alice' }]);

    const cleared = run(
      patchedObj.state,
      ['api', '-X', 'PATCH', 'repos/acme/widgets/issues/1', '--input', '-'],
      JSON.stringify({ assignees: [] }),
    );
    expect(JSON.parse(cleared.stdout).assignees).toEqual([]);
    expect(cleared.state.issues[0].assignees).toEqual([]);
  });

  test('patchIssue whitelists editable fields, protects primary key, normalizes state, and logs only applied fields', () => {
    const state = seedState();

    // Immutable primary key `number` and arbitrary unknown keys must not overwrite stored issue state or appear in write.fields.
    const guarded = run(
      state,
      ['api', '-X', 'PATCH', 'repos/acme/widgets/issues/1', '--input', '-'],
      JSON.stringify({ number: 99, title: 'Updated', unknown_key: 'injected' }),
    );
    expect(guarded.status).toBe(0);
    expect(guarded.write).toEqual({ op: 'issue-edit', number: 1, fields: ['title'] });
    expect(JSON.parse(guarded.stdout)).toMatchObject({ number: 1, title: 'Updated' });
    expect(guarded.state.issues[0].number).toBe(1);
    expect('unknown_key' in guarded.state.issues[0]).toBe(false);

    // Subsequent GET /issues/1 still finds the issue; GET /issues/99 remains 404.
    const fetched = run(guarded.state, ['api', 'repos/acme/widgets/issues/1']);
    expect(fetched.status).toBe(0);
    expect(JSON.parse(fetched.stdout)).toMatchObject({ number: 1, title: 'Updated' });
    expect(run(guarded.state, ['api', 'repos/acme/widgets/issues/99']).status).toBe(1);

    // All whitelisted editable fields update cleanly, including state_reason (used by issueClose) and numeric milestone.
    const editedAll = run(
      guarded.state,
      ['api', '-X', 'PATCH', 'repos/acme/widgets/issues/1', '--input', '-'],
      JSON.stringify({
        title: 'Re-titled',
        body: 'New body',
        state: 'closed',
        state_reason: 'completed',
        labels: ['triage', { name: 'ready' }],
        assignees: ['carol'],
        milestone: 2,
      }),
    );
    expect(editedAll.status).toBe(0);
    expect(editedAll.write).toEqual({
      op: 'issue-edit',
      number: 1,
      fields: ['title', 'body', 'state', 'state_reason', 'labels', 'assignees', 'milestone'],
    });
    expect(JSON.parse(editedAll.stdout)).toMatchObject({
      number: 1,
      title: 'Re-titled',
      body: 'New body',
      state: 'closed',
      state_reason: 'completed',
      labels: [{ name: 'triage' }, { name: 'ready' }],
      assignees: [{ login: 'carol' }],
      milestone: { number: 2, title: '2' },
    });
    // Assert stored state directly so turning normalizeNamedList or normalizeMilestone into a pass-through fails.
    expect(editedAll.state.issues[0].labels).toEqual([{ name: 'triage' }, { name: 'ready' }]);
    expect(editedAll.state.issues[0].assignees).toEqual([{ login: 'carol' }]);
    expect(editedAll.state.issues[0].milestone).toEqual({ number: 2, title: '2' });
    expect(editedAll.state.issues[0].state_reason).toBe('completed');
    expect(JSON.parse(run(editedAll.state, ['api', 'repos/acme/widgets/issues/1']).stdout).state_reason).toBe('completed');

    // Invalid entries in labels, assignees, milestone, and state_reason leave existing state intact and are omitted from write.fields.
    const invalidPayloads: Array<Record<string, unknown>> = [
      { assignees: [123] },
      { assignees: ['dave', 123] },
      { assignees: [{ name: 'wrong-key' }] },
      { assignees: 'dave' },
      { labels: [123] },
      { labels: ['bug', null] },
      { labels: [{ login: 'wrong-key' }] },
      { labels: 'bug' },
      { milestone: { number: 3, title: 'v2.0' } },
      { milestone: 0 },
      { milestone: -1 },
      { milestone: 1.5 },
      { milestone: '2' },
      { state_reason: 42 },
    ];
    for (const payload of invalidPayloads) {
      const res = run(editedAll.state, ['api', '-X', 'PATCH', 'repos/acme/widgets/issues/1', '--input', '-'], JSON.stringify(payload));
      expect(res.status).toBe(0);
      expect(res.write).toEqual({ op: 'issue-edit', number: 1, fields: [] });
      expect(res.state.issues[0].labels).toEqual([{ name: 'triage' }, { name: 'ready' }]);
      expect(res.state.issues[0].assignees).toEqual([{ login: 'carol' }]);
      expect(res.state.issues[0].milestone).toEqual({ number: 2, title: '2' });
      expect(res.state.issues[0].state_reason).toBe('completed');
    }

    // Clearing nullable fields (`body: null`, `milestone: null`, `state_reason: null`) and `labels: []` also works.
    const clearedNullable = run(
      editedAll.state,
      ['api', '-X', 'PATCH', 'repos/acme/widgets/issues/1', '--input', '-'],
      JSON.stringify({ body: null, milestone: null, state_reason: null, labels: [] }),
    );
    expect(clearedNullable.status).toBe(0);
    expect(clearedNullable.write).toEqual({ op: 'issue-edit', number: 1, fields: ['body', 'state_reason', 'labels', 'milestone'] });
    expect(JSON.parse(clearedNullable.stdout)).toMatchObject({
      number: 1,
      title: 'Re-titled',
      body: '',
      milestone: null,
      state_reason: null,
      labels: [],
    });
    expect(clearedNullable.state.issues[0].milestone).toBeNull();
    expect(clearedNullable.state.issues[0].state_reason).toBeNull();
    expect(clearedNullable.state.issues[0].labels).toEqual([]);
  });

  test('ISSUE_ROUTES add and remove labels on PRs, preserve issue labeling, and 404 unknown ids', () => {
    const state: ForgeState = {
      ...seedState(),
      prs: [{ number: 10, title: 'PR 10', labels: [{ name: 'existing' }] }],
    };

    // Add labels to a PR (deduplicating against existing labels and preserving them).
    const addedPr = run(
      state,
      ['api', '-X', 'POST', 'repos/acme/widgets/issues/10/labels', '--input', '-'],
      JSON.stringify({ labels: ['existing', 'phase:review', 'ready', 'ready'] }),
    );
    expect(addedPr.status).toBe(0);
    expect(JSON.parse(addedPr.stdout)).toEqual([{ name: 'existing' }, { name: 'phase:review' }, { name: 'ready' }]);
    expect(addedPr.write).toEqual({ op: 'label-add', number: 10, labels: ['existing', 'phase:review', 'ready', 'ready'] });
    expect(addedPr.state.prs[0].labels).toEqual(['existing', 'phase:review', 'ready']);
    // Original state is not mutated.
    expect(state.prs[0].labels).toEqual([{ name: 'existing' }]);

    // Remove a URL-encoded label (phase%3Areview) from a PR.
    const removedPr = run(addedPr.state, ['api', '-X', 'DELETE', 'repos/acme/widgets/issues/10/labels/phase%3Areview']);
    expect(removedPr.status).toBe(0);
    expect(JSON.parse(removedPr.stdout)).toEqual([{ name: 'existing' }, { name: 'ready' }]);
    expect(removedPr.write).toEqual({ op: 'label-remove', number: 10, label: 'phase:review' });
    expect(removedPr.state.prs[0].labels).toEqual(['existing', 'ready']);

    // Issue labeling remains intact when both issues and PRs exist in state.
    const addedIssue = run(
      removedPr.state,
      ['api', '-X', 'POST', 'repos/acme/widgets/issues/1/labels', '--input', '-'],
      JSON.stringify({ labels: ['bug', 'triage'] }),
    );
    expect(addedIssue.status).toBe(0);
    expect(JSON.parse(addedIssue.stdout)).toEqual([{ name: 'bug' }, { name: 'p1' }, { name: 'triage' }]);
    expect(addedIssue.state.issues[0].labels).toEqual(['bug', 'p1', 'triage']);
    expect(addedIssue.state.prs[0].labels).toEqual(['existing', 'ready']);

    const removedIssue = run(addedIssue.state, ['api', '-X', 'DELETE', 'repos/acme/widgets/issues/1/labels/p1']);
    expect(removedIssue.status).toBe(0);
    expect(JSON.parse(removedIssue.stdout)).toEqual([{ name: 'bug' }, { name: 'triage' }]);
    expect(removedIssue.state.issues[0].labels).toEqual(['bug', 'triage']);
    expect(removedIssue.state.prs[0].labels).toEqual(['existing', 'ready']);

    // Unknown IDs still return HTTP 404 for both add and remove.
    const addMissing = run(state, ['api', '-X', 'POST', 'repos/acme/widgets/issues/999/labels', '--input', '-'], JSON.stringify({ labels: ['bug'] }));
    expect(addMissing.status).toBe(1);
    expect(addMissing.stderr).toContain('HTTP 404');

    const removeMissing = run(state, ['api', '-X', 'DELETE', 'repos/acme/widgets/issues/999/labels/bug']);
    expect(removeMissing.status).toBe(1);
    expect(removeMissing.stderr).toContain('HTTP 404');
  });

  test('CHECK_ACTION_ROUTES and REPO_ROUTES handle commit tips, statuses, check-runs, actions, and stacks', () => {
    const state = seedState();
    expect(JSON.parse(run(state, ['api', 'repos/acme/widgets']).stdout).default_branch).toBe('main');
    expect(JSON.parse(run(state, ['api', 'repos/acme/widgets/stacks']).stdout)).toEqual([{ number: 1, open: true }]);

    expect(JSON.parse(run(state, ['api', 'repos/acme/widgets/commits/main']).stdout)).toEqual({ sha: 'a'.repeat(40) });
    expect(run(state, ['api', 'repos/acme/widgets/commits/unknown']).status).toBe(UNSCRIPTED_STATUS);

    expect(JSON.parse(run(state, ['api', `repos/acme/widgets/commits/${'a'.repeat(40)}/status`]).stdout).state).toBe('pending');
    expect(JSON.parse(run(state, ['api', `repos/acme/widgets/commits/${'b'.repeat(40)}/status`]).stdout).state).toBe('failure');
    expect(JSON.parse(run(state, ['api', `repos/acme/widgets/commits/${'c'.repeat(40)}/status`]).stdout).state).toBe('success');

    expect(run(state, ['api', 'repos/acme/widgets/actions/runs']).status).toBe(UNSCRIPTED_STATUS);
    expect(JSON.parse(run(state, ['api', `repos/acme/widgets/actions/runs?head_sha=${'a'.repeat(40)}`]).stdout).workflow_runs).toHaveLength(1);
    expect(JSON.parse(run(state, ['api', 'repos/acme/widgets/actions/runs/55/jobs']).stdout).jobs).toEqual([{ id: 77, name: 'build' }]);
    expect(run(state, ['api', 'repos/acme/widgets/actions/jobs/77/logs']).stdout).toBe('raw log line\n');
    expect(run(state, ['api', 'repos/acme/widgets/actions/jobs/999/logs']).status).toBe(1);
  });
});
