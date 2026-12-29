import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import { createRequire } from 'module';
import * as path from 'path';
import {
  TRACKING_ISSUE_LABEL,
  TRACKING_ISSUE_TITLE,
  buildFailureBody,
  buildRunUrl,
  closeTrackingIssue,
  findOpenTrackingIssue,
  reportFailureIssue,
} from './release-cadence-issue.cjs';

const REPO = path.join(import.meta.dirname, '..', '..');
const WORKFLOW = path.join(REPO, '.github', 'workflows', 'release-cadence.yml');

type IssueRecord = {
  number: number;
  title: string;
  pull_request?: Record<string, unknown>;
};

type Context = {
  serverUrl: string;
  repo: { owner: string; repo: string };
  runId: number;
};

const defaultContext = (overrides: Partial<Context> = {}): Context => ({
  serverUrl: 'https://github.com',
  repo: { owner: 'acme', repo: 'widgets' },
  runId: 987654321,
  ...overrides,
});

function createStubs(pages: IssueRecord[][], createdNumber = 500) {
  const paginateCalls: Array<{ fn: unknown; params: Record<string, unknown> }> = [];
  const commentCalls: Array<Record<string, unknown>> = [];
  const updateCalls: Array<Record<string, unknown>> = [];
  const createCalls: Array<Record<string, unknown>> = [];
  const notices: string[] = [];

  const listForRepo = () => {
    throw new Error('listForRepo should be called via github.paginate');
  };

  const github = {
    paginate: async (fn: unknown, params: Record<string, unknown>) => {
      paginateCalls.push({ fn, params });
      return pages.flat();
    },
    rest: {
      issues: {
        listForRepo,
        createComment: async (params: Record<string, unknown>) => {
          commentCalls.push(params);
          return { data: {} };
        },
        update: async (params: Record<string, unknown>) => {
          updateCalls.push(params);
          return { data: {} };
        },
        create: async (params: Record<string, unknown>) => {
          createCalls.push(params);
          return { data: { number: createdNumber } };
        },
      },
    },
  };

  const core = {
    notice: (msg: string) => {
      notices.push(msg);
    },
  };

  return {
    github,
    core,
    listForRepo,
    paginateCalls,
    commentCalls,
    updateCalls,
    createCalls,
    notices,
  };
}

describe('release-cadence-issue helpers', () => {
  test('constants and buildRunUrl match expected format', () => {
    expect(TRACKING_ISSUE_TITLE).toBe('release-cadence cut is failing on main');
    expect(TRACKING_ISSUE_LABEL).toBe('blackhole/backlog');
    expect(buildRunUrl(defaultContext())).toBe('https://github.com/acme/widgets/actions/runs/987654321');
  });

  test('buildFailureBody distinguishes cut failure vs publish failure and cancelled publish', () => {
    const runUrl = 'https://github.com/acme/widgets/actions/runs/42';

    const cutBody = buildFailureBody({ runUrl, publishResult: 'skipped', tag: '' });
    expect(cutBody).toBe(
      [
        'The release-cadence cut job failed. No release will be cut until this is fixed.',
        '',
        `Failing run: ${runUrl}`,
        '',
        'See documentation/runbooks/release-cadence.md.',
        '',
        'Pareto: gain=8 effort=3 priority=64',
      ].join('\n'),
    );

    const publishFailedBody = buildFailureBody({ runUrl, publishResult: 'failure', tag: 'v1.2.3' });
    expect(publishFailedBody).toBe(
      [
        'The publish job of the release cadence failed: v1.2.3 is tagged and has no GitHub Release.',
        '',
        `Failing run: ${runUrl}`,
        '',
        'See documentation/runbooks/release-cadence.md.',
        '',
        'Pareto: gain=8 effort=3 priority=64',
      ].join('\n'),
    );

    const publishCancelledBody = buildFailureBody({ runUrl, publishResult: 'cancelled', tag: 'v1.2.4' });
    expect(publishCancelledBody).toContain(
      'The publish job of the release cadence failed: v1.2.4 is tagged and has no GitHub Release.',
    );
  });

  test('findOpenTrackingIssue filters by label, ignores PRs, and finds matches across pages', async () => {
    const stubs = createStubs([
      [
        { number: 10, title: 'unrelated issue' },
        { number: 11, title: TRACKING_ISSUE_TITLE, pull_request: { url: 'https://api.github.com/repos/acme/widgets/pulls/11' } },
      ],
      [
        { number: 12, title: 'another issue' },
        { number: 13, title: TRACKING_ISSUE_TITLE },
      ],
    ]);

    const found = await findOpenTrackingIssue({ github: stubs.github, context: defaultContext() });

    expect(found).toEqual({ number: 13, title: TRACKING_ISSUE_TITLE });
    expect(stubs.paginateCalls).toHaveLength(1);
    expect(stubs.paginateCalls[0]!.fn).toBe(stubs.listForRepo);
    expect(stubs.paginateCalls[0]!.params).toEqual({
      owner: 'acme',
      repo: 'widgets',
      state: 'open',
      labels: 'blackhole/backlog',
      per_page: 100,
    });
  });
});

describe('closeTrackingIssue', () => {
  test('comments, closes with state_reason=completed, and emits notice when matching issue exists', async () => {
    const stubs = createStubs([
      [{ number: 77, title: TRACKING_ISSUE_TITLE }],
    ]);

    const closed = await closeTrackingIssue({
      github: stubs.github,
      context: defaultContext(),
      core: stubs.core,
    });

    expect(closed).toBe(77);
    expect(stubs.commentCalls).toEqual([
      {
        owner: 'acme',
        repo: 'widgets',
        issue_number: 77,
        body: 'A later cut succeeded: https://github.com/acme/widgets/actions/runs/987654321. Closing.',
      },
    ]);
    expect(stubs.updateCalls).toEqual([
      {
        owner: 'acme',
        repo: 'widgets',
        issue_number: 77,
        state: 'closed',
        state_reason: 'completed',
      },
    ]);
    expect(stubs.notices).toEqual(['Closed tracking issue #77']);
  });

  test('is a no-op when no open tracking issue exists', async () => {
    const stubs = createStubs([[{ number: 1, title: 'some other issue' }]]);

    const closed = await closeTrackingIssue({
      github: stubs.github,
      context: defaultContext(),
      core: stubs.core,
    });

    expect(closed).toBeNull();
    expect(stubs.commentCalls).toEqual([]);
    expect(stubs.updateCalls).toEqual([]);
    expect(stubs.notices).toEqual([]);
  });

  test('ignores pull requests sharing the tracking issue title', async () => {
    const stubs = createStubs([
      [{ number: 88, title: TRACKING_ISSUE_TITLE, pull_request: {} }],
    ]);

    const closed = await closeTrackingIssue({
      github: stubs.github,
      context: defaultContext(),
      core: stubs.core,
    });

    expect(closed).toBeNull();
    expect(stubs.commentCalls).toEqual([]);
    expect(stubs.updateCalls).toEqual([]);
    expect(stubs.notices).toEqual([]);
  });

  test('closes a tracking issue returned on a later page from github.paginate', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, title: `issue ${i + 1}` }));
    const page2 = [{ number: 205, title: TRACKING_ISSUE_TITLE }];
    const stubs = createStubs([page1, page2]);

    const closed = await closeTrackingIssue({
      github: stubs.github,
      context: defaultContext(),
      core: stubs.core,
    });

    expect(closed).toBe(205);
    expect(stubs.commentCalls).toHaveLength(1);
    expect(stubs.updateCalls[0]!.issue_number).toBe(205);
    expect(stubs.notices).toEqual(['Closed tracking issue #205']);
  });
});

describe('reportFailureIssue', () => {
  test('creates a new issue with blackhole/backlog label when none exists (cut failure)', async () => {
    const stubs = createStubs([[]], 321);

    const result = await reportFailureIssue({
      github: stubs.github,
      context: defaultContext(),
      core: stubs.core,
      publishResult: 'skipped',
      tag: '',
    });

    expect(result).toEqual({ action: 'created', issueNumber: 321 });
    expect(stubs.commentCalls).toEqual([]);
    expect(stubs.createCalls).toEqual([
      {
        owner: 'acme',
        repo: 'widgets',
        title: TRACKING_ISSUE_TITLE,
        body: [
          'The release-cadence cut job failed. No release will be cut until this is fixed.',
          '',
          'Failing run: https://github.com/acme/widgets/actions/runs/987654321',
          '',
          'See documentation/runbooks/release-cadence.md.',
          '',
          'Pareto: gain=8 effort=3 priority=64',
        ].join('\n'),
        labels: ['blackhole/backlog'],
      },
    ]);
    expect(stubs.notices).toEqual(['Opened tracking issue #321']);
  });

  test('comments on an existing open tracking issue on publish failure with tag', async () => {
    const stubs = createStubs([[{ number: 99, title: TRACKING_ISSUE_TITLE }]]);

    const result = await reportFailureIssue({
      github: stubs.github,
      context: defaultContext(),
      core: stubs.core,
      publishResult: 'failure',
      tag: 'v1.22.0',
    });

    expect(result).toEqual({ action: 'commented', issueNumber: 99 });
    expect(stubs.createCalls).toEqual([]);
    expect(stubs.commentCalls).toEqual([
      {
        owner: 'acme',
        repo: 'widgets',
        issue_number: 99,
        body: [
          'The publish job of the release cadence failed: v1.22.0 is tagged and has no GitHub Release.',
          '',
          'Failing run: https://github.com/acme/widgets/actions/runs/987654321',
          '',
          'See documentation/runbooks/release-cadence.md.',
          '',
          'Pareto: gain=8 effort=3 priority=64',
        ].join('\n'),
      },
    ]);
    expect(stubs.notices).toEqual(['Commented on existing tracking issue #99']);
  });

  test('comments with publish failure body when publishResult is cancelled', async () => {
    const stubs = createStubs([[{ number: 100, title: TRACKING_ISSUE_TITLE }]]);

    const result = await reportFailureIssue({
      github: stubs.github,
      context: defaultContext(),
      core: stubs.core,
      publishResult: 'cancelled',
      tag: 'v1.22.1',
    });

    expect(result).toEqual({ action: 'commented', issueNumber: 100 });
    expect(stubs.commentCalls[0]!.body).toContain(
      'The publish job of the release cadence failed: v1.22.1 is tagged and has no GitHub Release.',
    );
    expect(stubs.notices).toEqual(['Commented on existing tracking issue #100']);
  });

  test('ignores pull requests with the same title and opens a new issue instead', async () => {
    const stubs = createStubs(
      [[{ number: 44, title: TRACKING_ISSUE_TITLE, pull_request: { html_url: 'https://github.com/acme/widgets/pull/44' } }]],
      45,
    );

    const result = await reportFailureIssue({
      github: stubs.github,
      context: defaultContext(),
      core: stubs.core,
      publishResult: '',
      tag: '',
    });

    expect(result).toEqual({ action: 'created', issueNumber: 45 });
    expect(stubs.commentCalls).toEqual([]);
    expect(stubs.createCalls).toHaveLength(1);
    expect(stubs.paginateCalls[0]!.params.labels).toBe('blackhole/backlog');
    expect(stubs.notices).toEqual(['Opened tracking issue #45']);
  });
});

describe('release-cadence.yml workflow contract', () => {
  type Step = {
    name?: string;
    uses?: string;
    if?: string;
    env?: Record<string, string>;
    with?: { script?: string; 'fetch-depth'?: number; 'persist-credentials'?: boolean };
  };
  type Job = {
    permissions?: Record<string, string>;
    steps: Step[];
  };
  const parsed = Bun.YAML.parse(fs.readFileSync(WORKFLOW, 'utf-8')) as { jobs: Record<string, Job> };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
    ...args: string[]
  ) => (...values: unknown[]) => Promise<unknown>;
  const repoRequire = createRequire(path.join(REPO, 'package.json'));

  test('report-failure checks out the repo with contents: read and issues: write', () => {
    const cutCheckout = parsed.jobs.cut.steps.find((s) => s.uses?.startsWith('actions/checkout@'));
    const report = parsed.jobs['report-failure'];
    const reportCheckout = report.steps.find((s) => s.uses?.startsWith('actions/checkout@'));

    expect(report.permissions).toEqual({ contents: 'read', issues: 'write' });
    expect(reportCheckout).toBeDefined();
    expect(reportCheckout?.uses).toBe(cutCheckout?.uses);
    expect(reportCheckout?.with?.['persist-credentials']).toBe(false);
    expect(reportCheckout?.with?.['fetch-depth']).toBe(1);
    expect(report.steps.indexOf(reportCheckout!)).toBeLessThan(
      report.steps.findIndex((s) => s.name === 'Report the failing job'),
    );
  });

  test('cut close-issue step script executes the shared module cleanly', async () => {
    const step = parsed.jobs.cut.steps.find((s) => s.name === 'Close the failing-cut issue');
    expect(step?.with?.script).toContain('./scripts/lib/release-cadence-issue.cjs');

    const stubs = createStubs([[{ number: 55, title: TRACKING_ISSUE_TITLE }]]);
    const fn = new AsyncFunction('github', 'context', 'core', 'require', step!.with!.script!);
    await fn(stubs.github, defaultContext(), stubs.core, repoRequire);

    expect(stubs.commentCalls).toHaveLength(1);
    expect(stubs.updateCalls).toHaveLength(1);
    expect(stubs.notices).toEqual(['Closed tracking issue #55']);
  });

  test('report-failure step script executes the shared module cleanly', async () => {
    const step = parsed.jobs['report-failure'].steps.find((s) => s.name === 'Report the failing job');
    expect(step?.with?.script).toContain('./scripts/lib/release-cadence-issue.cjs');

    const stubs = createStubs([[]], 601);
    const fn = new AsyncFunction('github', 'context', 'core', 'require', 'process', step!.with!.script!);
    await fn(stubs.github, defaultContext(), stubs.core, repoRequire, {
      env: { PUBLISH_RESULT: 'failure', DISPATCH_VERIFY_RESULT: 'success', TAG: 'v2.0.0' },
    });

    expect(stubs.createCalls).toHaveLength(1);
    expect(stubs.createCalls[0]!.body).toContain('v2.0.0 is tagged and has no GitHub Release.');
    expect(stubs.notices).toEqual(['Opened tracking issue #601']);

    const dispatchStubs = createStubs([[]], 602);
    await fn(dispatchStubs.github, defaultContext(), dispatchStubs.core, repoRequire, {
      env: { PUBLISH_RESULT: 'success', DISPATCH_VERIFY_RESULT: 'failure', TAG: 'v2.0.0' },
    });

    expect(dispatchStubs.createCalls).toHaveLength(1);
    expect(dispatchStubs.createCalls[0]!.body).toContain('The dispatch-verify job of the release cadence failed: v2.0.0');
    expect(dispatchStubs.notices).toEqual(['Opened tracking issue #602']);
  });
});
