import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import { EventEmitter } from 'events';
import { listCheckRunsSnapshot, listCheckRunsSnapshotAsync, listIssueComments, listLabelEvents, listRunJobs, listWorkflowRunsForSha, listWorkflowRunsForShaAsync, viewBranchHeadSha, viewCommitSummary, viewHeadArrivalTime } from './github-rest.ts';

// Same `gh api` mock as github.test.ts: answers by endpoint, records each one.

// A head with `total` check runs across `suites` check suites, answered by endpoint.
const busyHead = (total: number, suites: number) => (endpoint: string): unknown => {
  if (endpoint.includes('/check-suites')) return { total_count: suites, check_suites: [] };
  const first = (Number(/&page=(\d+)/.exec(endpoint)![1]) - 1) * 100;
  const length = Math.max(0, Math.min(100, total - first));
  return { total_count: total, check_runs: Array.from({ length }, (_, i) => ({ name: `c${first + i}`, status: 'completed', conclusion: 'success' })) };
};

describe('readiness readers (REST)', () => {
  let spy: ReturnType<typeof spyOn<typeof childProcess, 'spawnSync'>>;
  const endpoints: string[] = [];
  afterEach(() => {
    spy?.mockRestore();
    endpoints.length = 0;
  });
  const mockApi = (reply: (endpoint: string) => unknown): void => {
    spy = spyOn(childProcess, 'spawnSync').mockImplementation((_cmd, args) => {
      const endpoint = (args as string[])[3];
      endpoints.push(endpoint);
      return { status: 0, stdout: JSON.stringify(reply(endpoint)), stderr: '' } as never;
    });
  };

  test('listCheckRunsSnapshot returns every row with its count', () => {
    mockApi(() => ({ total_count: 2, check_runs: [{ name: 'a', status: 'completed', conclusion: 'success' }, { name: 'b', status: 'queued', conclusion: null }] }));
    const snap = listCheckRunsSnapshot('o/r', 'abc');
    expect(snap.check_runs.map((c) => c.name)).toEqual(['a', 'b']);
    expect(snap.check_runs_total_count).toBe(2);
    expect(endpoints).toEqual(['repos/o/r/commits/abc/check-runs?per_page=100&page=1']);
  });

  test('listCheckRunsSnapshot reads a head that carries more than 1000 check runs to its last row', () => {
    mockApi(busyHead(1175, 1000));
    const snap = listCheckRunsSnapshot('o/r', 'abc');
    expect(snap.check_runs_total_count).toBe(1175);
    expect(snap.check_runs.at(-1)?.name).toBe('c1174');
    expect(endpoints).toHaveLength(13);
    expect(endpoints.at(-1)).toBe('repos/o/r/commits/abc/check-suites?per_page=1');
  });

  test('a head past the check-suite limit is refused, though its rows match total_count', () => {
    mockApi(busyHead(1175, 1001));
    expect(() => listCheckRunsSnapshot('o/r', 'abc')).toThrow('check runs of abc: 1001 check suites, over the REST limit of 1000');
  });

  test('listWorkflowRunsForSha keeps name, status, conclusion and the producer fields of the head runs', () => {
    mockApi(() => ({ workflow_runs: [{ name: 'pr-fast-gate', status: 'completed', conclusion: 'failure', id: 9 }] }));
    expect(listWorkflowRunsForSha('o/r', 'abc')).toEqual([{ name: 'pr-fast-gate', status: 'completed', conclusion: 'failure', id: 9 }]);
    expect(endpoints).toEqual(['repos/o/r/actions/runs?head_sha=abc&per_page=100']);
    mockApi(() => ({}));
    expect(() => listWorkflowRunsForSha('o/r', 'abc')).toThrow('no workflow_runs array');
  });

  test('#2872 listRunJobs returns the jobs of a run and refuses a partial or malformed read', () => {
    mockApi(() => ({ total_count: 1, jobs: [{ name: 'unit', status: 'completed', conclusion: 'failure', id: 3 }] }));
    expect(listRunJobs('o/r', 9)).toEqual([{ name: 'unit', status: 'completed', conclusion: 'failure' }]);
    expect(endpoints).toEqual(['repos/o/r/actions/runs/9/jobs?per_page=100']);
    for (const body of [{ total_count: 101, jobs: [] }, {}]) {
      mockApi(() => body);
      expect(() => listRunJobs('o/r', 9)).toThrow('jobs of run 9');
    }
  });

  test('listIssueComments keeps the author role, and refuses a list it cannot read to the end', () => {
    mockApi(() => [{ id: 5, body: 'hi', created_at: '2026-12-01T09:00:00Z', author_association: 'OWNER' }]);
    expect(listIssueComments('o/r', 7)).toEqual([{ id: 5, body: 'hi', createdAt: '2026-12-01T09:00:00Z', authorAssociation: 'OWNER' }]);
    mockApi(() => Array.from({ length: 100 }, (_, id) => ({ id })));
    expect(() => listIssueComments('o/r', 7)).toThrow('newest are not read');
  });

  test('listLabelEvents keeps only labeled events with their label and time', () => {
    mockApi(() => [
      { event: 'labeled', label: { name: 'owner-approved' }, created_at: '2026-12-01T09:00:00Z' },
      { event: 'unlabeled', label: { name: 'owner-approved' }, created_at: '2026-12-01T09:30:00Z' },
      { event: 'committed', created_at: '2026-12-01T09:45:00Z' },
    ]);
    expect(listLabelEvents('o/r', 7)).toEqual([{ label: 'owner-approved', created_at: '2026-12-01T09:00:00Z' }]);
    expect(endpoints[0]).toBe('repos/o/r/issues/7/events?per_page=100&page=1');
  });

  test('#2873 viewHeadArrivalTime reads the newest update of the branch and refuses one that did not set this head', () => {
    const entry = { ref: 'refs/heads/claude/x', after: 'abc', timestamp: '2026-12-01T10:00:00Z' };
    mockApi(() => [entry]);
    expect(viewHeadArrivalTime('o/r', 'claude/x', 'abc')).toBe('2026-12-01T10:00:00Z');
    expect(endpoints).toEqual(['repos/o/r/activity?ref=refs%2Fheads%2Fclaude%2Fx&direction=desc&per_page=1']);
    for (const body of [[], [{ ...entry, after: 'old' }], [{ ...entry, ref: 'refs/heads/other' }], [{ ...entry, timestamp: 'soon' }], {}]) {
      mockApi(() => body);
      expect(() => viewHeadArrivalTime('o/r', 'claude/x', 'abc')).toThrow('not shown');
    }
  });

  test('viewBranchHeadSha reads the branch tip sha and refuses a reply without one', () => {
    mockApi(() => ({ sha: 'a'.repeat(40) }));
    expect(viewBranchHeadSha('o/r', 'main')).toBe('a'.repeat(40));
    expect(endpoints).toEqual(['repos/o/r/commits/main']);
    mockApi(() => ({}));
    expect(() => viewBranchHeadSha('o/r', 'main')).toThrow('carries no sha');
  });

  test('viewCommitSummary reads touched files, rename origins, parents, and detects 300-file truncation', () => {
    const sha = 'a'.repeat(40);
    const parent = 'b'.repeat(40);
    mockApi(() => ({
      sha,
      files: [{ filename: 'memory/AGENTS.md' }, { filename: 'src/a.ts', previous_filename: 'memory/old.md' }],
      parents: [{ sha: parent }],
    }));
    expect(viewCommitSummary('o/r', sha)).toEqual({
      sha,
      files: ['memory/AGENTS.md', 'src/a.ts', 'memory/old.md'],
      parentShas: [parent],
      filesTruncated: false,
    });
    expect(endpoints).toEqual([`repos/o/r/commits/${sha}`]);
    mockApi(() => ({
      sha,
      files: Array.from({ length: 300 }, (_, i) => ({ filename: `memory/f${i}.md` })),
      parents: [{ sha: parent }],
    }));
    expect(viewCommitSummary('o/r', sha).filesTruncated).toBe(true);
    mockApi(() => ({}));
    expect(() => viewCommitSummary('o/r', sha)).toThrow('carries no sha');
  });
});

describe('async check-run and workflow-run readers (REST)', () => {
  let spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawn'>>;
  const endpoints: string[] = [];
  afterEach(() => {
    spawnSpy?.mockRestore();
    endpoints.length = 0;
  });
  const mockAsyncApi = (reply: (endpoint: string) => unknown): void => {
    spawnSpy?.mockRestore();
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) => {
      const endpoint = (args as string[])[3];
      endpoints.push(endpoint);
      const child = new EventEmitter() as childProcess.ChildProcess & { stdout: EventEmitter; stderr: EventEmitter; stdin: EventEmitter & { write: () => boolean; end: () => void } };
      child.stdout = new EventEmitter() as never;
      child.stderr = new EventEmitter() as never;
      child.stdin = Object.assign(new EventEmitter(), { write: () => true, end: () => {} }) as never;
      queueMicrotask(() => {
        child.stdout.emit('data', Buffer.from(JSON.stringify(reply(endpoint)), 'utf-8'));
        child.emit('close', 0);
      });
      return child;
    });
  };

  test('listCheckRunsSnapshotAsync reads check runs asynchronously via spawn', async () => {
    mockAsyncApi(() => ({ total_count: 2, check_runs: [{ name: 'a', status: 'completed', conclusion: 'success' }, { name: 'b', status: 'in_progress', conclusion: null }] }));
    const snap = await listCheckRunsSnapshotAsync('o/r', 'abc');
    expect(snap.check_runs.map((c) => c.name)).toEqual(['a', 'b']);
    expect(snap.check_runs_total_count).toBe(2);
    expect(endpoints).toEqual(['repos/o/r/commits/abc/check-runs?per_page=100&page=1']);
  });

  test('listCheckRunsSnapshotAsync accepts a long list at the check-suite limit and refuses one past it', async () => {
    mockAsyncApi(busyHead(1175, 1000));
    expect((await listCheckRunsSnapshotAsync('o/r', 'abc')).check_runs_total_count).toBe(1175);
    mockAsyncApi(busyHead(1175, 1001));
    await expect(listCheckRunsSnapshotAsync('o/r', 'abc')).rejects.toThrow('1001 check suites, over the REST limit of 1000');
  });

  test('listWorkflowRunsForShaAsync reads workflow runs asynchronously and rejects malformed bodies', async () => {
    mockAsyncApi(() => ({ workflow_runs: [{ name: 'pr-fast-gate', status: 'completed', conclusion: 'failure', id: 9 }] }));
    expect(await listWorkflowRunsForShaAsync('o/r', 'abc')).toEqual([{ name: 'pr-fast-gate', status: 'completed', conclusion: 'failure', id: 9 }]);
    expect(endpoints).toEqual(['repos/o/r/actions/runs?head_sha=abc&per_page=100']);
    mockAsyncApi(() => ({}));
    await expect(listWorkflowRunsForShaAsync('o/r', 'abc')).rejects.toThrow('no workflow_runs array');
  });
});
