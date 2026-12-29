import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import { EventEmitter } from 'events';
import { readFileSync } from 'node:fs';
import { claimUser } from './claim.ts';
import { GitHubForgeAdapter, listNativeStacks, listNativeStacksAsync } from './github.ts';
import { classifyUpdateBranchFailure, mapRestCheckRun, mapRestStatus, repoSlugFromOrigin, suiteProducers } from './github-rest.ts';

function fakeSpawnChild(reply: {
  status?: number | null;
  stdout?: string;
  stderr?: string;
  error?: NodeJS.ErrnoException;
  delayMs?: number;
  onStdin?: (data: string) => void;
}): childProcess.ChildProcess {
  const child = new EventEmitter() as childProcess.ChildProcess & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    stdin: EventEmitter & { write: (chunk: string | Buffer) => boolean; end: (chunk?: string | Buffer) => void };
    killed: boolean;
    kill: () => boolean;
  };
  child.stdout = new EventEmitter() as never;
  child.stderr = new EventEmitter() as never;
  let stdinBuf = '';
  child.stdin = Object.assign(new EventEmitter(), {
    write: (chunk: string | Buffer) => {
      stdinBuf += String(chunk);
      return true;
    },
    end: (chunk?: string | Buffer) => {
      if (chunk !== undefined) stdinBuf += String(chunk);
      reply.onStdin?.(stdinBuf);
    },
  }) as never;
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  const emitResult = () => {
    if (child.killed) return;
    if (reply.error) {
      child.emit('error', reply.error);
      return;
    }
    if (reply.stdout) child.stdout.emit('data', Buffer.from(reply.stdout, 'utf-8'));
    if (reply.stderr) child.stderr.emit('data', Buffer.from(reply.stderr, 'utf-8'));
    child.emit('close', reply.status ?? 0, null);
  };
  if (reply.delayMs !== undefined && reply.delayMs > 0) {
    setTimeout(emitResult, reply.delayMs);
  } else {
    queueMicrotask(emitResult);
  }
  return child;
}

// Every adapter call is `gh api -X <method> <endpoint> [--input -]` (ADR-048). The mock answers by
// method + endpoint and records each call, so a test asserts both the REST request and the mapping.

type Call = { method: string; endpoint: string; body: unknown };
type Reply = { status?: number; stdout?: unknown; stderr?: string };

const issueRow = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  title: `t${number}`,
  body: 'b',
  labels: [{ name: 'bug' }],
  milestone: { title: 'v1' },
  state: 'open',
  ...extra,
});

const prRow = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  title: `p${number}`,
  body: null,
  head: { ref: 'feat', sha: 'abc123' },
  state: 'open',
  merged_at: null,
  ...extra,
});

describe('GitHubForgeAdapter (REST)', () => {
  let spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawn'>>;
  let calls: Call[] = [];

  afterEach(() => {
    spawnSpy?.mockRestore();
    calls = [];
  });

  function mockApi(reply: (method: string, endpoint: string) => Reply): void {
    spawnSpy?.mockRestore();
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) => {
      const argv = args as string[];
      const method = argv[2];
      const endpoint = argv[3];
      const call: Call = { method, endpoint, body: undefined };
      calls.push(call);
      const r = reply(method, endpoint);
      const stdout = typeof r.stdout === 'string' ? r.stdout : JSON.stringify(r.stdout ?? {});
      return fakeSpawnChild({
        status: r.status ?? 0,
        stdout,
        stderr: r.stderr ?? '',
        onStdin: (data) => {
          if (data) call.body = JSON.parse(data);
        },
      });
    });
  }

  const adapter = new GitHubForgeAdapter('owner/repo');

  test('issueList drops pull requests and maps REST rows', async () => {
    mockApi(() => ({ stdout: [issueRow(1), issueRow(2, { pull_request: { url: 'x' } })] }));
    const issues = await adapter.issueList({ state: 'open', labels: ['bug', 'p1'] });
    expect(issues).toEqual([
      { number: 1, title: 't1', body: 'b', labels: [{ name: 'bug' }], milestone: { title: 'v1' }, state: 'OPEN' },
    ]);
    expect(calls[0]).toMatchObject({ method: 'GET' });
    expect(calls[0].endpoint).toBe('repos/owner/repo/issues?state=open&labels=bug%2Cp1&per_page=100&page=1');
  });

  test('closedPrsOf asks the forge for each branch once, however long the closed history is', async () => {
    mockApi((_method, endpoint) => ({ stdout: endpoint.includes('issue-7') ? [prRow(9, { state: 'closed', merged_at: '2026-12-01T00:00:00Z' })] : [] }));
    const r = await adapter.closedPrsOf(['blackhole/issue-7', 'blackhole/issue-8']);
    expect(r).toMatchObject({ prs: [{ number: 9, state: 'MERGED' }], truncated: false });
    expect(calls.map((c) => c.endpoint)).toEqual([
      'repos/owner/repo/pulls?state=closed&head=owner%3Ablackhole%2Fissue-7&per_page=100&page=1',
      'repos/owner/repo/pulls?state=closed&head=owner%3Ablackhole%2Fissue-8&per_page=100&page=1',
    ]);
  });

  test('issueView reads one issue by number', async () => {
    mockApi(() => ({ stdout: issueRow(7, { state: 'closed' }) }));
    expect(await adapter.issueView(7)).toMatchObject({ number: 7, state: 'CLOSED' });
    expect(calls[0]).toMatchObject({ method: 'GET', endpoint: 'repos/owner/repo/issues/7' });
  });

  test.each([404, 410])('issueView reads HTTP %i as an issue that is gone', async (code) => {
    mockApi(() => ({ status: 1, stderr: `gh: Not Found (HTTP ${code})` }));
    expect(await adapter.issueView(7)).toBeNull();
  });

  test('issueView reads a transferred issue, answered under another number, as gone', async () => {
    mockApi(() => ({ stdout: issueRow(31) }));
    expect(await adapter.issueView(7)).toBeNull();
  });

  test('issueView throws on any other failure', async () => {
    mockApi(() => ({ status: 1, stderr: 'gh: Forbidden (HTTP 403)' }));
    await expect(adapter.issueView(7)).rejects.toThrow('HTTP 403');
  });

  test('issueList filters by milestone title and reads the next page after a full one', async () => {
    const full = Array.from({ length: 100 }, (_, i) => issueRow(i + 1, { milestone: { title: 'other' } }));
    mockApi((_m, endpoint) => ({ stdout: endpoint.endsWith('page=1') ? full : [issueRow(500)] }));
    const issues = await adapter.issueList({ milestone: 'v1' });
    expect(issues.map((i) => i.number)).toEqual([500]);
    expect(calls).toHaveLength(2);
  });

  test('prView maps head ref, head sha and a merged state', async () => {
    mockApi(() => ({ stdout: prRow(5, { state: 'closed', merged_at: '2026-10-10T00:00:00Z' }) }));
    const pr = await adapter.prView(5);
    expect(pr).toEqual({
      number: 5,
      title: 'p5',
      body: '',
      headRefName: 'feat',
      headRefOid: 'abc123',
      state: 'MERGED',
      mergedAt: '2026-10-10T00:00:00Z',
    });
    expect(calls[0].endpoint).toBe('repos/owner/repo/pulls/5');
  });

  test('prView carries the label names and the mergeability the REST row reports', async () => {
    mockApi(() => ({ stdout: prRow(6, { mergeable: false, labels: [{ name: 'ai-review:LGTM' }, { name: 'bug' }] }) }));
    expect(await adapter.prView(6)).toMatchObject({ mergeable: false, labels: ['ai-review:LGTM', 'bug'] });
  });

  test('prChecks reads check runs and commit statuses for the head sha, and proves a producer through the workflow runs', async () => {
    mockApi((_m, endpoint) => {
      if (endpoint.endsWith('/pulls/7')) return { stdout: prRow(7) };
      if (endpoint.includes('/check-runs')) {
        return {
          stdout: {
            total_count: 2,
            check_runs: [
              { id: 5, name: 'verify', status: 'completed', conclusion: 'success', started_at: '2026-11-20T11:00:00Z', check_suite: { id: 31 } },
              { id: 6, name: 'lint', status: 'in_progress', conclusion: null, check_suite: { id: 99 } },
            ],
          },
        };
      }
      if (endpoint.includes('/actions/runs')) {
        const pullRequests = [{ number: 7, head: { ref: 'feat' }, base: { ref: 'main' } }];
        return { stdout: { workflow_runs: [{ check_suite_id: 31, workflow_id: 4, event: 'pull_request', head_branch: 'feat', pull_requests: pullRequests }] } };
      }
      return { stdout: { statuses: [{ context: 'Vercel', state: 'pending' }, { context: 'ci/legacy', state: 'error' }] } };
    });
    expect(await adapter.prChecks(7)).toEqual([
      { name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS', runId: 5, suiteId: 31, startedAt: '2026-11-20T11:00:00Z', producer: 'actions:4:pull_request:feat:7:main' },
      { name: 'lint', status: 'IN_PROGRESS', conclusion: null, runId: 6, suiteId: 99 },
      { name: 'Vercel', status: 'QUEUED', conclusion: null },
      { name: 'ci/legacy', status: 'COMPLETED', conclusion: 'FAILURE' },
    ]);
    expect(calls.map((c) => c.endpoint)).toEqual([
      'repos/owner/repo/pulls/7',
      'repos/owner/repo/commits/abc123/check-runs?per_page=100&page=1',
      'repos/owner/repo/commits/abc123/status?per_page=100&page=1',
      'repos/owner/repo/actions/runs?head_sha=abc123&per_page=100',
    ]);
  });

  test('prChecks reads every check-runs page, so a failure past the first page reaches the verdict', async () => {
    const page = (from: number, count: number, conclusion = 'success') =>
      Array.from({ length: count }, (_, i) => ({ id: from + i, name: `job-${from + i}`, status: 'completed', conclusion }));
    mockApi((_m, endpoint) => {
      if (endpoint.endsWith('/pulls/7')) return { stdout: prRow(7) };
      if (endpoint.includes('/check-runs')) {
        return { stdout: endpoint.endsWith('&page=1') ? { total_count: 101, check_runs: page(1, 100) } : { total_count: 101, check_runs: page(101, 1, 'failure') } };
      }
      if (endpoint.includes('/actions/runs')) return { stdout: { workflow_runs: [] } };
      return { stdout: { statuses: [] } };
    });
    const checks = await adapter.prChecks(7);
    expect(checks).toHaveLength(101);
    expect(checks[100]).toEqual({ name: 'job-101', status: 'COMPLETED', conclusion: 'FAILURE', runId: 101 });
    expect(calls.map((c) => c.endpoint).filter((e) => e.includes('/check-runs'))).toEqual([
      'repos/owner/repo/commits/abc123/check-runs?per_page=100&page=1',
      'repos/owner/repo/commits/abc123/check-runs?per_page=100&page=2',
    ]);
  });

  describe('prChecks paging stops on the total, a short page or the page cap, and never returns a partial list', () => {
    const rows = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({ id: from + i, name: `job-${from + i}`, status: 'completed', conclusion: 'success' }));
    const statusRows = (count: number) => Array.from({ length: count }, (_, i) => ({ context: `ctx-${i}`, state: 'success' }));
    const pageOf = (endpoint: string) => Number(/[?&]page=(\d+)/.exec(endpoint)?.[1]);
    type Answer = (page: number) => Reply;
    const serve = (checkRuns: Answer, status: Answer = () => ({ stdout: { statuses: [] } })) =>
      mockApi((_m, endpoint) => {
        if (endpoint.endsWith('/pulls/7')) return { stdout: prRow(7) };
        if (endpoint.includes('/check-runs')) return checkRuns(pageOf(endpoint));
        if (endpoint.includes('/actions/runs')) return { stdout: { workflow_runs: [] } };
        return status(pageOf(endpoint));
      });
    const endpointsFor = (part: string) => calls.map((c) => c.endpoint).filter((e) => e.includes(part));

    test('a full first page that reaches total_count ends the check-runs read without another request', async () => {
      serve(() => ({ stdout: { total_count: 100, check_runs: rows(1, 100) } }));
      expect(await adapter.prChecks(7)).toHaveLength(100);
      expect(endpointsFor('/check-runs')).toEqual(['repos/owner/repo/commits/abc123/check-runs?per_page=100&page=1']);
    });

    test('statuses are paged at 100 rows: an exact 100-row page is followed by a read of the next, empty page', async () => {
      serve(() => ({ stdout: { total_count: 0, check_runs: [] } }), (page) => ({ stdout: { statuses: page === 1 ? statusRows(100) : [] } }));
      expect(await adapter.prChecks(7)).toHaveLength(100);
      expect(endpointsFor('/status')).toEqual([
        'repos/owner/repo/commits/abc123/status?per_page=100&page=1',
        'repos/owner/repo/commits/abc123/status?per_page=100&page=2',
      ]);
    });

    test('a check-runs read that ends below total_count throws instead of returning the rows it got', async () => {
      serve((page) => ({ stdout: { total_count: 150, check_runs: page === 1 ? rows(1, 100) : [] } }));
      await expect(adapter.prChecks(7)).rejects.toThrow('check runs of abc123: read 100 of total_count 150');
    });

    test('a failure on a later page fails the read', async () => {
      serve((page) => (page === 1 ? { stdout: { total_count: 150, check_runs: rows(1, 100) } } : { status: 1, stderr: 'HTTP 502: Bad Gateway' }));
      await expect(adapter.prChecks(7)).rejects.toThrow('HTTP 502: Bad Gateway');
    });

    test('a page body without the list or an integer total_count is a named error', async () => {
      serve(() => ({ stdout: { message: 'Not Found' } }));
      await expect(adapter.prChecks(7)).rejects.toThrow('check runs of abc123: page 1 is not a { total_count, check_runs } body');
      serve(() => ({ stdout: { total_count: 0, check_runs: [] } }), () => ({ stdout: { message: 'Not Found' } }));
      await expect(adapter.prChecks(7)).rejects.toThrow('statuses of abc123: page 1 is not a { statuses } body');
    });

    test('a read that is still short after the page cap throws', async () => {
      serve((page) => ({ stdout: { total_count: 5000, check_runs: rows((page - 1) * 100 + 1, 100) } }));
      await expect(adapter.prChecks(7)).rejects.toThrow('check runs of abc123: still 1000 of total_count 5000 after 10 pages');
      expect(endpointsFor('/check-runs')).toHaveLength(10);
    });
  });

  test('prChecks keeps every run producer-less and writes one stderr line when the workflow runs call fails', async () => {
    mockApi((_m, endpoint) => {
      if (endpoint.endsWith('/pulls/7')) return { stdout: prRow(7) };
      if (endpoint.includes('/check-runs')) {
        return { stdout: { total_count: 1, check_runs: [{ id: 5, name: 'verify', status: 'completed', conclusion: 'cancelled', check_suite: { id: 31 } }] } };
      }
      if (endpoint.includes('/actions/runs')) return { status: 1, stderr: 'HTTP 403: Resource not accessible by integration' };
      return { stdout: { statuses: [] } };
    });
    const stderr = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await adapter.prChecks(7)).toEqual([{ name: 'verify', status: 'COMPLETED', conclusion: 'CANCELLED', runId: 5, suiteId: 31 }]);
      expect(stderr.mock.calls).toEqual([
        ['listChecks: workflow-runs join failed (HTTP 403: Resource not accessible by integration); every check run is judged on its own'],
      ]);
    } finally {
      stderr.mockRestore();
    }
  });

  describe('issue comments', () => {
    const comment = (id: number, body: string | null, extra: Record<string, unknown> = {}) => ({ id, body, created_at: `2026-11-1${id}T00:00:00Z`, author_association: id === 2 ? 'OWNER' : 'NONE', ...(id === 1 ? { user: { login: 'host-app[bot]' } } : {}), ...extra });

    test('issueComments lists the comments of one issue, oldest first, with their ids, bodies and times', async () => {
      mockApi(() => ({ stdout: [comment(1, 'first'), comment(2, 'Owner decision PD-5: go'), comment(3, null)] }));
      expect(await adapter.issueComments(78)).toEqual([
        { id: 1, body: 'first', createdAt: '2026-11-11T00:00:00Z', authorAssociation: 'NONE', authorLogin: 'host-app[bot]' },
        { id: 2, body: 'Owner decision PD-5: go', createdAt: '2026-11-12T00:00:00Z', authorAssociation: 'OWNER' },
        { id: 3, body: '', createdAt: '2026-11-13T00:00:00Z', authorAssociation: 'NONE' },
      ]);
      expect(calls).toEqual([{ method: 'GET', endpoint: 'repos/owner/repo/issues/78/comments?per_page=100&page=1', body: undefined }]);
    });

    test('with a filter, only the wanted comments are listed', async () => {
      mockApi(() => ({ stdout: [comment(1, 'first'), comment(2, 'Owner decision PD-5: go'), comment(3, null)] }));
      expect((await adapter.issueComments(78, (body) => body.startsWith('Owner'))).map((c) => c.id)).toEqual([2]);
    });

    test('a comment after the first hundred is read, and its marker is updated, not posted again', async () => {
      const rows = Array.from({ length: 101 }, (_, i) => comment(i + 1, i === 100 ? 'blackhole:state wave=1' : 'chat'));
      mockApi((method, endpoint) => {
        const page = Number(new URL(endpoint, 'https://api.invalid').searchParams.get('page') ?? 1);
        return { stdout: method === 'GET' ? rows.slice((page - 1) * 100, page * 100) : {} };
      });
      expect(await adapter.issueComments(78)).toHaveLength(101);
      expect(await adapter.upsertStateComment(78, 'blackhole:state', 'blackhole:state wave=2')).toBe('updated');
      expect(calls.at(-1)).toMatchObject({ method: 'PATCH', endpoint: 'repos/owner/repo/issues/comments/101' });
    });

    test('a failed read throws instead of answering an empty list', async () => {
      mockApi(() => ({ status: 1, stderr: 'HTTP 404: Not Found' }));
      await expect(adapter.issueComments(78)).rejects.toThrow('HTTP 404');
    });

    test('textTimes asks for the edits and labels of the issue in one read, and throws when it fails', async () => {
      const nodes = [{ __typename: 'LabeledEvent', createdAt: '2026-11-12T00:00:00Z', actor: { __typename: 'User', login: 'boss' }, label: { name: 'ready' } }];
      mockApi(() => ({ stdout: { data: { repository: { issue: { title: 't', body: 'b', lastEditedAt: '2026-11-11T00:00:00Z', author: { login: 'someone' }, timelineItems: { nodes } } } } } }));
      expect(await adapter.textTimes(78, 'ready')).toEqual({ title: 't', body: 'b', edited: '2026-11-11T00:00:00Z', labelled: '2026-11-12T00:00:00Z' });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ method: 'POST', endpoint: 'graphql', body: { variables: { owner: 'owner', name: 'repo', number: 78 } } });
      mockApi(() => ({ status: 1, stderr: 'HTTP 502' }));
      await expect(adapter.textTimes(78, 'ready')).rejects.toThrow('HTTP 502');
    });

    test('a list that never ends throws at the page cap instead of answering a part of it', async () => {
      const page = Array.from({ length: 100 }, () => comment(1, 'chat'));
      mockApi(() => ({ stdout: page }));
      await expect(adapter.issueComments(78)).rejects.toThrow('repos/owner/repo/issues/78/comments passed 50 pages');
      expect(calls).toHaveLength(50);
    });

    test('upsertStateComment still finds its marker comment through the shared list call', async () => {
      mockApi((method) => (method === 'GET' ? { stdout: [comment(7, 'blackhole:state wave=1 old')] } : { stdout: {} }));
      expect(await adapter.upsertStateComment(78, 'blackhole:state', 'blackhole:state wave=2 new')).toBe('updated');
      expect(calls.map((c) => `${c.method} ${c.endpoint}`)).toEqual(['GET repos/owner/repo/issues/78/comments?per_page=100&page=1', 'PATCH repos/owner/repo/issues/comments/7']);
    });
  });

  test('issueCreate posts title, body and labels as JSON on stdin', async () => {
    mockApi(() => ({ stdout: issueRow(9, { labels: ['bug'] }) }));
    const issue = await adapter.issueCreate({ title: 't9', body: 'b', labels: ['bug'] });
    expect(issue.labels).toEqual([{ name: 'bug' }]);
    expect(calls[0]).toEqual({ method: 'POST', endpoint: 'repos/owner/repo/issues', body: { title: 't9', body: 'b', labels: ['bug'] } });
  });

  test('issueEdit patches only the provided fields', async () => {
    mockApi(() => ({ stdout: issueRow(3) }));
    await adapter.issueEdit(3, { body: 'new' });
    expect(calls[0]).toEqual({ method: 'PATCH', endpoint: 'repos/owner/repo/issues/3', body: { body: 'new' } });
  });

  test('issueClose patches state=closed and maps duplicate to not_planned', async () => {
    mockApi(() => ({ stdout: issueRow(3, { state: 'closed' }) }));
    await adapter.issueClose(3, 'completed');
    await adapter.issueClose(4, 'duplicate');
    expect(calls).toEqual([
      { method: 'PATCH', endpoint: 'repos/owner/repo/issues/3', body: { state: 'closed', state_reason: 'completed' } },
      { method: 'PATCH', endpoint: 'repos/owner/repo/issues/4', body: { state: 'closed', state_reason: 'not_planned' } },
    ]);
  });

  test('issueComment and prComment both post to the issue comments endpoint', async () => {
    mockApi(() => ({ stdout: { id: 1 } }));
    await adapter.issueComment(3, 'hi');
    await adapter.prComment(4, 'there');
    expect(calls).toEqual([
      { method: 'POST', endpoint: 'repos/owner/repo/issues/3/comments', body: { body: 'hi' } },
      { method: 'POST', endpoint: 'repos/owner/repo/issues/4/comments', body: { body: 'there' } },
    ]);
  });

  test('prCreate posts head and base and maps the created pull request', async () => {
    mockApi(() => ({ stdout: prRow(11) }));
    const pr = await adapter.prCreate({ title: 'p11', body: 'b', head: 'feat', base: 'main' });
    expect(pr.number).toBe(11);
    expect(calls[0]).toEqual({
      method: 'POST',
      endpoint: 'repos/owner/repo/pulls',
      body: { title: 'p11', body: 'b', head: 'feat', base: 'main' },
    });
  });

  test('labelAdd posts the labels; labelRemove deletes each and ignores a missing label', async () => {
    mockApi((method, endpoint) =>
      method === 'DELETE' && endpoint.endsWith('/needs%20review')
        ? { status: 1, stdout: '', stderr: 'gh: Label does not exist (HTTP 404)' }
        : { stdout: [] },
    );
    await adapter.labelAdd({ type: 'pr', number: 5 }, ['a', 'b']);
    await adapter.labelRemove({ type: 'issue', number: 6 }, ['stale', 'needs review']);
    expect(calls).toEqual([
      { method: 'POST', endpoint: 'repos/owner/repo/issues/5/labels', body: { labels: ['a', 'b'] } },
      { method: 'DELETE', endpoint: 'repos/owner/repo/issues/6/labels/stale', body: undefined },
      { method: 'DELETE', endpoint: 'repos/owner/repo/issues/6/labels/needs%20review', body: undefined },
    ]);
  });

  test('labelRemove still throws on a failure other than not-found', async () => {
    mockApi(() => ({ status: 1, stdout: '', stderr: 'gh: Forbidden (HTTP 403)' }));
    await expect(adapter.labelRemove({ type: 'issue', number: 6 }, ['stale'])).rejects.toThrow('HTTP 403');
  });

  test('an issue names its author, a bot included, and the association with the repo', async () => {
    const row = (facts: object) => JSON.stringify({ number: 3, title: 't', body: '', labels: [], milestone: null, state: 'open', ...facts });
    mockApi(() => ({ stdout: row({ user: { login: 'someone', type: 'User' }, author_association: 'CONTRIBUTOR' }) }));
    expect(await adapter.issueView(3)).toMatchObject({ author: { login: 'someone' }, authorAssociation: 'CONTRIBUTOR' });
    mockApi(() => ({ stdout: row({ user: { login: 'helper[bot]', type: 'Bot' }, author_association: 'NONE' }) }));
    expect(await adapter.issueView(3)).toMatchObject({ author: { login: 'helper[bot]' }, authorAssociation: 'NONE' });
    mockApi(() => ({ stdout: row({ user: null }) }));
    const unknown = await adapter.issueView(3);
    expect([unknown?.author, unknown?.authorAssociation]).toEqual([undefined, undefined]);
  });

  test('a pull request names its author and the association with the repo', async () => {
    mockApi(() => ({ stdout: prRow(8, { user: { login: 'someone' }, author_association: 'NONE' }) }));
    expect(await adapter.prView(8)).toMatchObject({ author: { login: 'someone' }, authorAssociation: 'NONE' });
  });

  test('prView maps base ref, fork flag, draft and creation time', async () => {
    mockApi(() => ({
      stdout: prRow(8, {
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { ref: 'feat', sha: 'abc123', repo: { full_name: 'someone/repo' } },
        draft: true,
        created_at: '2026-11-01T10:00:00Z',
      }),
    }));
    expect(await adapter.prView(8)).toMatchObject({
      baseRefName: 'main',
      headRepoIsFork: true,
      draft: true,
      createdAt: '2026-11-01T10:00:00Z',
    });
  });

  test('a same-repo head is not a fork and a deleted fork repo is', async () => {
    const same = {
      base: { ref: 'main', repo: { full_name: 'owner/repo' } },
      head: { ref: 'feat', sha: 'a', repo: { full_name: 'owner/repo' } },
    };
    mockApi(() => ({ stdout: prRow(1, same) }));
    expect((await adapter.prView(1)).headRepoIsFork).toBe(false);
    spawnSpy.mockRestore();
    mockApi(() => ({ stdout: prRow(2, { ...same, head: { ref: 'feat', sha: 'a', repo: null } }) }));
    expect((await adapter.prView(2)).headRepoIsFork).toBe(true);
  });

  test('prList of open pull requests reads ceil(open/100) pages, one REST call each', async () => {
    const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => prRow(from + i));
    mockApi((_m, endpoint) => ({
      stdout: endpoint.endsWith('page=1') ? page(1, 100) : endpoint.endsWith('page=2') ? page(101, 100) : page(201, 50),
    }));
    const prs = await adapter.prList({ state: 'open', limit: 1001 });
    expect(prs).toHaveLength(250);
    expect(calls.map((c) => c.endpoint)).toEqual([
      'repos/owner/repo/pulls?state=open&per_page=100&page=1',
      'repos/owner/repo/pulls?state=open&per_page=100&page=2',
      'repos/owner/repo/pulls?state=open&per_page=100&page=3',
    ]);
  });

  test('prFiles pages through the files endpoint and lists both sides of a rename', async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({ filename: `f${i}.ts` }));
    mockApi((_m, endpoint) => ({
      stdout: endpoint.endsWith('page=1') ? full : [{ filename: 'new.ts', previous_filename: 'old.ts' }],
    }));
    const files = await adapter.prFiles(9);
    expect(files).toHaveLength(102);
    expect(files).toContain('old.ts');
    expect(files).toContain('new.ts');
    expect(calls[0].endpoint).toBe('repos/owner/repo/pulls/9/files?per_page=100&page=1');
  });

  test('prFiles refuses a truncated list at the 3000-file REST cap', async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({ filename: `f${i}.ts` }));
    mockApi(() => ({ stdout: full }));
    await expect(adapter.prFiles(9)).rejects.toThrow(/3000/);
  });

  test('prChangeBase patches the base, then reads it back', async () => {
    mockApi((method) => ({
      stdout: method === 'PATCH' ? { number: 4 } : prRow(4, { base: { ref: 'blackhole/issue-10', repo: { full_name: 'owner/repo' } } }),
    }));
    expect(await adapter.prChangeBase(4, 'blackhole/issue-10')).toEqual({ ok: true, base: 'blackhole/issue-10' });
    expect(calls.map((c) => [c.method, c.endpoint, c.body])).toEqual([
      ['PATCH', 'repos/owner/repo/pulls/4', { base: 'blackhole/issue-10' }],
      ['GET', 'repos/owner/repo/pulls/4', undefined],
    ]);
  });

  test('prChangeBase reports ok:false when the read-back base differs, even on a zero exit', async () => {
    mockApi((method) => ({
      stdout: method === 'PATCH' ? { number: 4 } : prRow(4, { base: { ref: 'main', repo: { full_name: 'owner/repo' } } }),
    }));
    expect(await adapter.prChangeBase(4, 'blackhole/issue-10')).toEqual({
      ok: false,
      base: 'main',
      detail: 'base is main after the change, expected blackhole/issue-10',
    });
  });

  test('prUpdateBranch sends one PUT with expected_head_sha and maps 202 to UPDATED', async () => {
    mockApi(() => ({ stdout: { message: 'Updating pull request branch.' } }));
    expect(await adapter.prUpdateBranch(4, 'abc123')).toEqual({ verdict: 'UPDATED' });
    expect(calls.map((c) => [c.method, c.endpoint, c.body])).toEqual([
      ['PUT', 'repos/owner/repo/pulls/4/update-branch', { expected_head_sha: 'abc123' }],
    ]);
  });

  test('prUpdateBranch maps a 422 merge conflict to CONFLICT', async () => {
    mockApi(() => ({ status: 1, stderr: 'gh: merge conflict between base and head (HTTP 422)' }));
    expect(await adapter.prUpdateBranch(4, 'abc123')).toEqual({
      verdict: 'CONFLICT',
      detail: 'gh: merge conflict between base and head (HTTP 422)',
    });
  });

  test('prUpdateBranch maps a 422 head-sha mismatch to STALE-HEAD', async () => {
    mockApi(() => ({ status: 1, stderr: "gh: expected head sha didn't match current head ref. (HTTP 422)" }));
    expect(await adapter.prUpdateBranch(4, 'abc123')).toMatchObject({ verdict: 'STALE-HEAD' });
    mockApi(() => ({ status: 1, stderr: 'gh: Head branch was modified. Review and try the merge again. (HTTP 422)' }));
    expect(await adapter.prUpdateBranch(4, 'abc123')).toMatchObject({ verdict: 'STALE-HEAD' });
  });

  test('prUpdateBranch maps a 403 and an unrecognised 422 to FAILED with stderr in detail, never throwing', async () => {
    mockApi(() => ({ status: 1, stderr: 'gh: Resource not accessible by integration (HTTP 403)' }));
    expect(await adapter.prUpdateBranch(4, 'abc123')).toEqual({
      verdict: 'FAILED',
      detail: 'gh: Resource not accessible by integration (HTTP 403)',
    });
    mockApi(() => ({ status: 1, stderr: 'gh: Validation Failed (HTTP 422)' }));
    expect(await adapter.prUpdateBranch(4, 'abc123')).toEqual({ verdict: 'FAILED', detail: 'gh: Validation Failed (HTTP 422)' });
  });

  test('prUpdateBranch reports FAILED when the gh binary cannot run', async () => {
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() =>
      fakeSpawnChild({
        error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
      }),
    );
    expect(await adapter.prUpdateBranch(4, 'abc123')).toMatchObject({ verdict: 'FAILED' });
  });

  test('authStatus is ok when the repo is readable over REST', async () => {
    mockApi(() => ({ stdout: { full_name: 'owner/repo' } }));
    expect(await adapter.authStatus()).toEqual({ ok: true, forge: 'github', host: 'github.com' });
    expect(calls[0].endpoint).toBe('repos/owner/repo');
  });

  test('authStatus names the timeout when gh api times out', async () => {
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() =>
      fakeSpawnChild({ error: Object.assign(new Error('spawn gh ETIMEDOUT'), { code: 'ETIMEDOUT' }) }),
    );
    expect((await adapter.authStatus()).detail).toMatch(/^gh api timed out after \d+ms$/);
  });

  test('getSubIssues and the blocker list name the timeout and the endpoint of a malformed reply', async () => {
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() =>
      fakeSpawnChild({ error: Object.assign(new Error('spawn gh ETIMEDOUT'), { code: 'ETIMEDOUT' }) }),
    );
    await expect(adapter.getSubIssues(5)).rejects.toThrow(/^reading the sub-issues of issue #5 timed out after \d+ms$/);
    await expect(adapter.getDependencies({ issue: 6 })).rejects.toThrow(/timed out after \d+ms/);
    spawnSpy.mockRestore();

    mockApi(() => ({ stdout: '<html>' }));
    await expect(adapter.getSubIssues(5)).rejects.toThrow(/^gh api GET repos\/owner\/repo\/issues\/5\/sub_issues\?per_page=100&page=1: malformed JSON response/);
  });

  test('ensurePhaseLabel names the timeout of a label create', async () => {
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() =>
      fakeSpawnChild({ error: Object.assign(new Error('spawn gh ETIMEDOUT'), { code: 'ETIMEDOUT' }) }),
    );
    await expect(adapter.setPhase({ type: 'issue', number: 7 }, 'plan')).rejects.toThrow(/timed out after \d+ms/);
  });

  test('authStatus reports a missing gh binary and a failed REST read', async () => {
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() =>
      fakeSpawnChild({
        error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
      }),
    );
    expect((await adapter.authStatus()).detail).toContain('not found');
    spawnSpy.mockRestore();

    mockApi(() => ({ status: 1, stdout: '', stderr: 'gh: Bad credentials (HTTP 401)' }));
    expect(await adapter.authStatus()).toMatchObject({ ok: false, detail: 'gh: Bad credentials (HTTP 401)' });
  });

  describe('claim and release', () => {
    const stale = new Date(Date.now() - 48 * 3_600_000).toISOString();
    const fresh = new Date(Date.now() - 3_600_000).toISOString();

    test('claim posts the label then the assignee and returns CLAIMED', async () => {
      mockApi((_m, endpoint) => (endpoint.includes('/pulls') ? { stdout: [] } : { stdout: issueRow(7, { labels: [], assignees: [], updated_at: fresh }) }));
      expect(await adapter.claim(7, 'acct-a', 'me')).toEqual({ verdict: 'CLAIMED' });
      const writes = calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.endpoint}`);
      expect(writes).toEqual(['POST repos/owner/repo/issues/7/labels', 'POST repos/owner/repo/issues/7/assignees']);
      expect(calls.find((c) => c.endpoint.endsWith('/labels'))?.body).toEqual({ labels: ['in-progress:acct-a'] });
      expect(calls.find((c) => c.endpoint.endsWith('/assignees'))?.body).toEqual({ assignees: ['me'] });
    });

    test('claim with an empty user posts only the lane label and skips assignees', async () => {
      mockApi((_m, endpoint) => (endpoint.includes('/pulls') ? { stdout: [] } : { stdout: issueRow(7, { labels: [], assignees: [], updated_at: fresh }) }));
      expect(await adapter.claim(7, 'acct-a', '')).toEqual({ verdict: 'CLAIMED' });
      expect(calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.endpoint}`)).toEqual(['POST repos/owner/repo/issues/7/labels']);

      calls = [];
      mockApi((_m, endpoint) => (endpoint.includes('/pulls') ? { stdout: [] } : { stdout: issueRow(7, { labels: [{ name: 'in-progress:acct-a' }], assignees: [], updated_at: fresh }) }));
      expect(await adapter.claim(7, 'acct-a', '')).toEqual({ verdict: 'ALREADY-OWN' });
      expect(calls.every((c) => c.method === 'GET')).toBe(true);
    });

    test('a live foreign claim is HELD with no write', async () => {
      mockApi((_m, endpoint) => (endpoint.endsWith('/pulls?state=open&per_page=100&page=1') ? { stdout: [] } : { stdout: issueRow(7, { labels: [{ name: 'in-progress:acct-b' }], updated_at: fresh }) }));
      expect(await adapter.claim(7, 'acct-a', 'me')).toEqual({ verdict: 'HELD', held_by: 'acct-b' });
      expect(calls.every((c) => c.method === 'GET')).toBe(true);
    });

    test('a stale foreign claim is reclaimed', async () => {
      let reads = 0;
      mockApi((method, endpoint) => {
        if (endpoint.includes('/pulls')) return { stdout: [] };
        if (method === 'GET') return { stdout: issueRow(7, { labels: reads++ === 0 ? [{ name: 'in-progress:acct-b' }] : [{ name: 'in-progress:acct-a' }], updated_at: stale }) };
        return { stdout: {} };
      });
      expect(await adapter.claim(7, 'acct-a', 'me')).toEqual({ verdict: 'RECLAIMED' });
      expect(calls.some((c) => c.method === 'DELETE' && c.endpoint.endsWith('/labels/in-progress%3Aacct-b'))).toBe(true);
    });

    test('release removes the lane label and the assignee', async () => {
      mockApi((_m, endpoint) => (endpoint === 'user' ? { stdout: { login: 'me' } } : { stdout: issueRow(7, { labels: [{ name: 'in-progress:acct-a' }], assignees: [{ login: 'me' }] }) }));
      expect(await adapter.release(7, 'acct-a')).toEqual({ verdict: 'RELEASED' });
      expect(calls.some((c) => c.method === 'DELETE' && c.endpoint.includes('/labels/'))).toBe(true);
      expect(calls.find((c) => c.method === 'DELETE' && c.endpoint.endsWith('/assignees'))?.body).toEqual({ assignees: ['me'] });
    });

    test('release_withAppTokenForbiddenUser_stillRemovesLaneLabel_issue1997', async () => {
      mockApi((_m, endpoint) =>
        endpoint === 'user'
          ? { status: 1, stderr: 'gh: Resource not accessible by integration (HTTP 403)' }
          : { stdout: issueRow(7, { labels: [{ name: 'in-progress:acct-a' }], assignees: [{ login: 'bot[bot]' }] }) },
      );
      expect(await adapter.release(7, 'acct-a')).toEqual({ verdict: 'RELEASED' });
      expect(calls.some((c) => c.method === 'DELETE' && c.endpoint.includes('/labels/'))).toBe(true);
      expect(calls.some((c) => c.endpoint.endsWith('/assignees'))).toBe(false);
    });

    test('release_whenUserLookupFailsForAnotherReason_propagates', async () => {
      mockApi((_m, endpoint) => (endpoint === 'user' ? { status: 1, stderr: 'gh: Bad credentials (HTTP 401)' } : { stdout: issueRow(7, { labels: [{ name: 'in-progress:acct-a' }] }) }));
      await expect(adapter.release(7, 'acct-a')).rejects.toThrow(/Bad credentials/);
    });

    test('viewerLogin reads GET user and claimUser falls back to empty only on GitHub App 403', async () => {
      mockApi(() => ({ stdout: { login: 'me' } }));
      expect(await adapter.viewerLogin()).toBe('me');
      expect(calls[0]).toMatchObject({ method: 'GET', endpoint: 'user' });
      expect(await claimUser(adapter)).toBe('me');

      mockApi(() => ({ status: 1, stderr: 'gh: Resource not accessible by integration (HTTP 403)' }));
      expect(await claimUser(adapter)).toBe('');

      mockApi(() => ({ status: 1, stderr: 'gh: Internal Server Error (HTTP 500)' }));
      await expect(claimUser(adapter)).rejects.toThrow(/HTTP 500/);
    });

    test('issueList maps assignees and updatedAt, and omits them when absent', async () => {
      mockApi(() => ({ stdout: [issueRow(1, { assignees: [{ login: 'me' }], updated_at: 'T', closed_at: 'C', state_reason: 'not_planned' }), issueRow(2)] }));
      const [withFields, without] = await adapter.issueList();
      expect(withFields).toMatchObject({ assignees: ['me'], updatedAt: 'T', closedAt: 'C', stateReason: 'not_planned' });
      expect(without).not.toHaveProperty('updatedAt');
      expect(without).not.toHaveProperty('assignees');
    });

    test('setPhase on a PR whose label read returns no labels field rejects and writes nothing', async () => {
      mockApi(() => ({ stdout: prRow(9) }));
      await expect(adapter.setPhase({ type: 'pr', number: 9 }, 'plan')).rejects.toThrow('cannot read labels of pr #9');
      expect(calls.every((c) => c.method === 'GET')).toBe(true);
    });

    test('setPhase adds new phase label before removing old one, clearPhase removes all, and upsertStateComment edits in place', async () => {
      mockApi((method, endpoint) => {
        if (method === 'GET' && endpoint === 'repos/owner/repo/issues/7') {
          return { stdout: issueRow(7, { labels: [{ name: 'ready' }, { name: 'phase:handle' }] }) };
        }
        if (method === 'GET' && endpoint.startsWith('repos/owner/repo/issues/7/comments')) {
          return { stdout: [{ id: 55, body: 'old\n<!-- blackhole:state wave=1 run=r phase=handle lane=a at=t -->' }] };
        }
        return { stdout: {} };
      });
      const res = await adapter.setPhase({ type: 'issue', number: 7 }, 'plan');
      expect(res.verdict).toBe('UPDATED');
      expect(calls.findIndex((c) => c.method === 'POST' && c.endpoint.endsWith('/issues/7/labels'))).toBeLessThan(
        calls.findIndex((c) => c.method === 'DELETE' && c.endpoint.endsWith('/labels/phase%3Ahandle')),
      );

      expect(await adapter.upsertStateComment(7, '<!-- blackhole:state ', 'updated\n<!-- blackhole:state wave=1 -->')).toBe('updated');
      expect(calls.some((c) => c.method === 'PATCH' && c.endpoint === 'repos/owner/repo/issues/comments/55')).toBe(true);

      const clr = await adapter.clearPhase({ type: 'issue', number: 7 });
      expect(clr).toEqual({ verdict: 'CLEARED', removed: ['phase:handle'], removeErrors: [] });
    });
  });
});

describe('repoSlugFromOrigin', () => {
  test('reads owner/name from https and ssh GitHub remotes', () => {
    expect(repoSlugFromOrigin('https://github.com/CorentinLumineau/blackhole')).toBe('CorentinLumineau/blackhole');
    expect(repoSlugFromOrigin('https://github.com/o/r.git')).toBe('o/r');
    expect(repoSlugFromOrigin('git@github.com:o/r.git')).toBe('o/r');
  });

  test('wraps the forge-agnostic parser: GitHub hosts only, exactly owner/name', () => {
    expect(repoSlugFromOrigin('https://github.com/a/b/c')).toBeNull();
    expect(repoSlugFromOrigin('file:///srv/github.com/o/r')).toBeNull();
    expect(repoSlugFromOrigin('git@github.com:o/r.GIT')).toBe('o/r');
  });

  test('returns null for a non-GitHub or missing remote', () => {
    expect(repoSlugFromOrigin('https://gitlab.com/o/r')).toBeNull();
    expect(repoSlugFromOrigin(null)).toBeNull();
  });
});

describe('createForgeAdapter', () => {
  test('defaults to github backend', async () => {
    const { createForgeAdapter } = await import('./index.ts');
    const adapter = createForgeAdapter({ repo: 'o/r', forge: 'github' });
    expect(adapter.forge).toBe('github');
    expect(adapter.repo).toBe('o/r');
  });

  test('rejects unsupported forge backends', async () => {
    const { createForgeAdapter } = await import('./index.ts');
    expect(() => createForgeAdapter({ repo: 'o/r', forge: 'bitbucket' as 'github' })).toThrow(
      /unsupported forge/,
    );
  });
});

describe('check producer fields', () => {
  const pr = (number: unknown, base: unknown = 'main') => ({ number, head: { ref: 'feat' }, base: { ref: base } });
  const wf = (suite: unknown, workflow: unknown, event: unknown = 'pull_request', branch: unknown = 'feat', prs: unknown = [pr(7)]) =>
    ({ check_suite_id: suite, workflow_id: workflow, event, head_branch: branch, pull_requests: prs });

  test('suiteProducers keys a pull_request suite by workflow, branch, PR number and base', () => {
    const map = suiteProducers({ workflow_runs: [wf(1, 10), wf(2, 10), wf(3, 11, 'pull_request', 'fix', [pr(8, 'release')])] });
    expect(map.get(1)).toBe('actions:10:pull_request:feat:7:main');
    expect(map.get(2)).toBe(map.get(1));
    expect(map.get(3)).toBe('actions:11:pull_request:fix:8:release');
    expect(map.get(4)).toBeUndefined();
  });

  test('suiteProducers keys a pull_request_target suite by its event, apart from a pull_request suite of the same workflow', () => {
    const map = suiteProducers({ workflow_runs: [wf(1, 10, 'pull_request_target'), wf(2, 10, 'pull_request_target'), wf(3, 10)] });
    expect(map.get(1)).toBe('actions:10:pull_request_target:feat:7:main');
    expect(map.get(2)).toBe(map.get(1));
    expect(map.get(3)).not.toBe(map.get(1));
    expect(suiteProducers({ workflow_runs: [wf(4, 10, 'pull_request_target', 'feat', [pr(7), pr(8, 'release')])] }).size).toBe(0);
    expect(suiteProducers({ workflow_runs: [wf(5, 10, 'pull_request_target', 'feat', [])] }).size).toBe(0);
  });

  test('suiteProducers keys a push run listing no PR by workflow, event and branch', () => {
    const map = suiteProducers({ workflow_runs: [wf(1, 10, 'push', 'main', []), wf(2, 10, 'push', 'main', []), wf(3, 11, 'push', 'main', [])] });
    expect(map.get(1)).toBe('actions:10:push:main');
    expect(map.get(2)).toBe(map.get(1));
    expect(map.get(3)).toBe('actions:11:push:main');
  });

  test.each([
    ['a push run that lists a PR', wf(1, 10, 'push')],
    ['a workflow_dispatch run', wf(1, 10, 'workflow_dispatch', 'feat', [])],
    ['a repository_dispatch run', wf(1, 10, 'repository_dispatch', 'feat', [])],
    ['a pull_request run listing no PR', wf(1, 10, 'pull_request', 'feat', [])],
    ['a pull_request run listing two PRs', wf(1, 10, 'pull_request', 'feat', [pr(7), pr(8, 'release')])],
    ['a pull_request run with no pull_requests field', { check_suite_id: 1, workflow_id: 10, event: 'pull_request', head_branch: 'feat' }],
    ['a PR entry without a number', wf(1, 10, 'pull_request', 'feat', [pr('7')])],
    ['a PR entry without a base ref', wf(1, 10, 'pull_request', 'feat', [{ number: 7, base: null }])],
    ['a non-array pull_requests', wf(1, 10, 'pull_request', 'feat', pr(7))],
  ])('suiteProducers proves no producer for %s', (_label, entry) => {
    expect(suiteProducers({ workflow_runs: [entry] }).size).toBe(0);
  });

  test('suiteProducers skips an entry missing a field and drops a suite claimed by two different keys', () => {
    const map = suiteProducers({
      workflow_runs: [wf(1, undefined), wf('2', 10), wf(3, 10, null), wf(4, 10, 'pull_request', null), wf(5, 10), wf(5, 11), wf(6, 10), wf(6, 10), wf(5, 10)],
    });
    expect([...map.keys()]).toEqual([6]);
    expect(suiteProducers({ workflow_runs: [wf(7, 10), wf(7, 10, 'pull_request', 'feat', [pr(8)])] }).size).toBe(0);
  });

  test.each([[null], [[]], [{}], [{ workflow_runs: 'x' }], ['x']])('suiteProducers rejects the malformed payload %j', (payload) => {
    expect(() => suiteProducers(payload)).toThrow('workflow_runs');
  });

  test('mapRestCheckRun carries the run id, suite id, start time and the producer its suite resolves to', () => {
    const suites = suiteProducers({ workflow_runs: [wf(7, 10)] });
    const row = { id: 77, name: 'pr-lint', status: 'completed', conclusion: 'cancelled', started_at: '2026-11-20T11:29:49Z', check_suite: { id: 7 } };
    expect(mapRestCheckRun(row, suites)).toEqual({
      name: 'pr-lint',
      status: 'COMPLETED',
      conclusion: 'CANCELLED',
      runId: 77,
      suiteId: 7,
      startedAt: '2026-11-20T11:29:49Z',
      producer: 'actions:10:pull_request:feat:7:main',
    });
    expect(mapRestCheckRun(row)).toEqual({ name: 'pr-lint', status: 'COMPLETED', conclusion: 'CANCELLED', runId: 77, suiteId: 7, startedAt: '2026-11-20T11:29:49Z' });
    expect(mapRestCheckRun({ ...row, check_suite: { id: 8 } }, suites)).toEqual({ name: 'pr-lint', status: 'COMPLETED', conclusion: 'CANCELLED', runId: 77, suiteId: 8, startedAt: '2026-11-20T11:29:49Z' });
    expect(mapRestCheckRun({ ...row, check_suite: null }, suites)).toEqual({ name: 'pr-lint', status: 'COMPLETED', conclusion: 'CANCELLED', runId: 77, startedAt: '2026-11-20T11:29:49Z' });
  });

  test('mapRestStatus maps a commit status to name, status and conclusion only', () => {
    expect(mapRestStatus({ context: 'ci/legacy', state: 'success' })).toEqual({ name: 'ci/legacy', status: 'COMPLETED', conclusion: 'SUCCESS' });
    expect(mapRestStatus({ context: 'ci/legacy', state: 'error' })).toEqual({ name: 'ci/legacy', status: 'COMPLETED', conclusion: 'FAILURE' });
    expect(mapRestStatus({ context: 'ci/legacy', state: 'pending' })).toEqual({ name: 'ci/legacy', status: 'QUEUED', conclusion: null });
  });
});

describe('classifyUpdateBranchFailure', () => {
  test('reads the HTTP 422 reason from stderr; anything unrecognised stays FAILED', () => {
    expect(classifyUpdateBranchFailure('merge conflict between base and head (HTTP 422)')).toBe('CONFLICT');
    expect(classifyUpdateBranchFailure("expected head sha didn't match current head ref. (HTTP 422)")).toBe('STALE-HEAD');
    expect(classifyUpdateBranchFailure('merge conflict (HTTP 500)')).toBe('FAILED');
    expect(classifyUpdateBranchFailure('')).toBe('FAILED');
  });
});

describe('GitHubForgeAdapter.stacks (REST /stacks)', () => {
  let spy: ReturnType<typeof spyOn<typeof childProcess, 'spawn'>>;
  const endpoints: string[] = [];
  const adapter = new GitHubForgeAdapter('owner/repo');
  // The fixture is the verbatim live response and holds only a closed stack; the open cases below
  // are synthetic variants of that same row shape.
  const liveRows = JSON.parse(readFileSync(new URL('./fixtures/stacks-response.json', import.meta.url), 'utf8')) as Record<string, unknown>[];

  const reply = (answer: (endpoint: string) => { status?: number; stdout?: unknown; stderr?: string }): void => {
    spy?.mockRestore();
    spy = spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) => {
      const endpoint = (args as string[])[3];
      endpoints.push(endpoint);
      const r = answer(endpoint);
      return fakeSpawnChild({ status: r.status ?? 0, stdout: JSON.stringify(r.stdout ?? []), stderr: r.stderr ?? '' });
    });
  };

  afterEach(() => {
    spy?.mockRestore();
    endpoints.length = 0;
  });

  test('the live closed stack is dropped: only open stacks count', async () => {
    reply(() => ({ stdout: liveRows }));
    expect(await adapter.stacks!()).toEqual([]);
    expect(endpoints).toEqual(['repos/owner/repo/stacks?per_page=100&page=1']);
  });

  test('an open stack maps to its number, base and open members with head refs', async () => {
    const open = liveRows.map((row) => ({
      ...row,
      open: true,
      pull_requests: (row.pull_requests as { state: string }[]).map((pr, i) => ({ ...pr, state: i === 0 ? 'open' : 'closed' })),
    }));
    reply(() => ({ stdout: open }));
    expect(await adapter.stacks!()).toEqual([
      {
        number: 1151,
        open: true,
        base: 'main',
        members: [{ number: 1147, state: 'open', headRef: 'fix/1146-unknown-status-and-pr-only-work', headSha: '5af7885fe8eb79f18f06decd29a9a9119dd5b0cf' }],
      },
    ]);
  });

  test('a full page asks for the next one; a short page ends the read', async () => {
    const row = (n: number) => ({ number: n, open: true, base: { ref: 'main' }, pull_requests: [] });
    reply((endpoint) => ({ stdout: endpoint.endsWith('page=1') ? Array.from({ length: 100 }, (_, i) => row(i + 1)) : [row(101)] }));
    expect((await adapter.stacks!()).length).toBe(101);
    expect(endpoints).toHaveLength(2);
  });

  test('a full page ten times throws instead of truncating', async () => {
    reply(() => ({ stdout: Array.from({ length: 100 }, (_, i) => ({ number: i + 1, open: false })) }));
    await expect(adapter.stacks!()).rejects.toThrow('more than 1000 native stacks');
  });

  test('a non-zero status throws and never reads as no stacks', async () => {
    reply(() => ({ status: 1, stderr: 'HTTP 403' }));
    await expect(adapter.stacks!()).rejects.toThrow('HTTP 403');
  });
});

describe('GitHubForgeAdapter concurrency', () => {
  let spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawn'>>;
  const adapter = new GitHubForgeAdapter('owner/repo');

  afterEach(() => {
    spawnSpy?.mockRestore();
  });

  test('getFailedRunLog fetches failed job logs concurrently and joins them in deterministic job order', async () => {
    let activeLogs = 0;
    let peakLogs = 0;

    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) => {
      const endpoint = (args as string[]).find((a) => a.startsWith('repos/')) ?? '';
      if (endpoint.endsWith('/jobs?per_page=100')) {
        const jobs = [
          { id: 101, name: 'job-first', conclusion: 'failure', run_id: 77 },
          { id: 102, name: 'job-ok', conclusion: 'success', run_id: 77 },
          { id: 103, name: 'job-second', conclusion: 'failure', run_id: 77 },
          { id: 104, name: 'job-third', conclusion: 'failure', run_id: 77 },
        ];
        return fakeSpawnChild({ stdout: JSON.stringify({ jobs }), status: 0 });
      }
      activeLogs++;
      peakLogs = Math.max(peakLogs, activeLogs);
      // Reverse delays so job-third finishes first and job-first finishes last; output must still preserve job order.
      const delayMs = endpoint.includes('/101/') ? 90 : endpoint.includes('/103/') ? 60 : 30;
      const child = fakeSpawnChild({ stdout: `log for ${endpoint}`, status: 0, delayMs });
      child.on('close', () => {
        activeLogs--;
      });
      return child;
    });

    const start = performance.now();
    const combined = await adapter.getFailedRunLog(77);
    const elapsed = performance.now() - start;

    expect(peakLogs).toBe(3);
    expect(elapsed).toBeLessThan(170);
    expect(combined).toBe(
      [
        '=== job-first ===\nlog for repos/owner/repo/actions/jobs/101/logs',
        '=== job-second ===\nlog for repos/owner/repo/actions/jobs/103/logs',
        '=== job-third ===\nlog for repos/owner/repo/actions/jobs/104/logs',
      ].join('\n'),
    );
  });

  test('issueList and prList overlap concurrently under Promise.all and preserve deterministic ordering', async () => {
    let active = 0;
    let peak = 0;

    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) => {
      const endpoint = (args as string[])[3] ?? '';
      active++;
      peak = Math.max(peak, active);
      const isIssues = endpoint.includes('/issues?');
      const isClosedPrs = endpoint.includes('state=closed');
      const delayMs = isIssues ? 80 : isClosedPrs ? 40 : 60;
      const stdout = isIssues
        ? JSON.stringify([issueRow(1)])
        : isClosedPrs
          ? JSON.stringify([prRow(20, { state: 'closed' })])
          : JSON.stringify([prRow(10)]);
      const child = fakeSpawnChild({ stdout, status: 0, delayMs });
      child.on('close', () => {
        active--;
      });
      return child;
    });

    const start = performance.now();
    const [issues, openPrs, closedPrs] = await Promise.all([
      adapter.issueList({ state: 'open' }),
      adapter.prList({ state: 'open' }),
      adapter.prList({ state: 'closed' }),
    ]);
    const elapsed = performance.now() - start;

    expect(peak).toBe(3);
    expect(elapsed).toBeLessThan(160);
    expect(issues.map((i) => i.number)).toEqual([1]);
    expect(openPrs.map((p) => p.number)).toEqual([10]);
    expect(closedPrs.map((p) => p.number)).toEqual([20]);
  });
});

describe('GitHubForgeAdapter bounded reads, bodies and runs', () => {
  let spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawn'>> | undefined;
  let calls: Array<{ method: string; endpoint: string; body: unknown }> = [];

  afterEach(() => {
    spawnSpy?.mockRestore();
    calls = [];
  });

  const mockApi = (reply: (method: string, endpoint: string) => { status?: number; stdout?: unknown; stderr?: string }): void => {
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) => {
      const argv = args as string[];
      const [method, endpoint] = argv[1] === '-X' ? [argv[2], argv[3]] : ['GET', argv.at(-1) as string];
      const call = { method, endpoint, body: undefined as unknown };
      calls.push(call);
      const r = reply(method, endpoint);
      return fakeSpawnChild({
        status: r.status ?? 0,
        stdout: typeof r.stdout === 'string' ? r.stdout : JSON.stringify(r.stdout ?? {}),
        stderr: r.stderr ?? '',
        onStdin: (data) => {
          if (data) call.body = JSON.parse(data);
        },
      });
    });
  };

  const full = (row: (i: number) => unknown) => Array.from({ length: 100 }, (_, i) => row(i));
  const sent = () => calls.map((c) => `${c.method} ${c.endpoint}`);

  test('pull request comments and close go to the issue and pull endpoints', async () => {
    mockApi((method) => ({ stdout: method === 'GET' ? [] : {} }));
    const adapter = new GitHubForgeAdapter('owner/repo');
    await adapter.prComment(4, 'hi');
    expect(await adapter.prComments(4)).toEqual([]);
    await adapter.prClose(4);
    expect(calls[0]).toEqual({ method: 'POST', endpoint: 'repos/owner/repo/issues/4/comments', body: { body: 'hi' } });
    expect(calls[2]).toEqual({ method: 'PATCH', endpoint: 'repos/owner/repo/pulls/4', body: { state: 'closed' } });
  });

  test('upsertStateComment posts a comment when no marker exists', async () => {
    mockApi((method) => ({ stdout: method === 'GET' ? [] : {} }));
    expect(await new GitHubForgeAdapter('owner/repo').upsertStateComment(3, 'blackhole:state', 'blackhole:state wave=1')).toBe('created');
    expect(calls[1]).toEqual({ method: 'POST', endpoint: 'repos/owner/repo/issues/3/comments', body: { body: 'blackhole:state wave=1' } });
  });

  test('setPhase fails on a label create error that is not "already exists"', async () => {
    mockApi((method, endpoint) =>
      method === 'POST' && endpoint.endsWith('/labels') ? { status: 1, stderr: 'HTTP 403: nope' } : { stdout: issueRow(7, { labels: [] }) },
    );
    await expect(new GitHubForgeAdapter('owner/repo').setPhase({ type: 'issue', number: 7 }, 'plan')).rejects.toThrow('HTTP 403: nope');
  });

  test('getSubIssues and getDependencies refuse to truncate past ten pages', async () => {
    mockApi(() => ({ stdout: full((i) => ({ number: i + 1, id: i + 1, repository_url: 'https://api/repos/owner/repo' })) }));
    const adapter = new GitHubForgeAdapter('owner/repo');
    await expect(adapter.getSubIssues(5)).rejects.toThrow('issue #5 lists more than 1000 sub-issues');
    expect(calls).toHaveLength(10);
    await expect(adapter.getDependencies({ issue: 6 })).rejects.toThrow('issue #6 lists more than 1000 blockers');
  });

  test('a pull request body dependency line is written back to the pull request', async () => {
    mockApi((_method, endpoint) => (endpoint.includes('dependencies') ? { stdout: [] } : { stdout: prRow(8, { body: 'Intro' }) }));
    await new GitHubForgeAdapter('owner/repo').setDependencies({ pr: 8 }, [{ repo: 'other/repo', number: 2, kind: 'issue' }]);
    const patch = calls.find((c) => c.method === 'PATCH');
    expect(patch?.endpoint).toBe('repos/owner/repo/pulls/8');
    expect((patch?.body as { body: string }).body).toContain('other/repo#2');
  });

  test('getPrHeadSha returns the head sha and refuses a pull request without one', async () => {
    mockApi((_m, endpoint) => ({ stdout: endpoint.endsWith('/1') ? prRow(1) : prRow(2, { head: { ref: 'feat', sha: '' } }) }));
    const adapter = new GitHubForgeAdapter('owner/repo');
    expect(await adapter.getPrHeadSha(1)).toBe('abc123');
    await expect(adapter.getPrHeadSha(2)).rejects.toThrow('pr 2 missing headRefOid');
  });

  test('getFailedRunLog joins only the logs of the failed jobs', async () => {
    mockApi((_m, endpoint) => {
      if (endpoint.endsWith('/logs')) return { stdout: `log ${endpoint.split('/').at(-2)}` };
      if (endpoint.includes('/jobs?')) {
        return { stdout: { jobs: [{ id: 1, name: 'ok', conclusion: 'success' }, { id: 2, name: 'unit', conclusion: 'failure' }, { id: 3, name: 'e2e', conclusion: 'failure' }] } };
      }
      return { stdout: { workflow_runs: [{ id: 9, name: 'ci' }] } };
    });
    const adapter = new GitHubForgeAdapter('owner/repo');
    expect(await adapter.listWorkflowRuns('sha1')).toEqual([{ id: 9, name: 'ci' }] as never);
    expect(await adapter.getFailedRunLog(9)).toBe('=== unit ===\nlog 2\n=== e2e ===\nlog 3');
    expect(sent()).toContain('GET repos/owner/repo/actions/runs?head_sha=sha1&per_page=20');
    expect(sent()).not.toContain('GET repos/owner/repo/actions/jobs/1/logs');
  });

  test('listNativeStacks and listNativeStacksAsync name the timeout and the endpoint of a malformed reply', async () => {
    const etimedout = Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT' });
    const sync = spyOn(childProcess, 'spawnSync').mockImplementation(() => ({ status: null, stdout: '', stderr: '', error: etimedout }) as never);
    try {
      expect(() => listNativeStacks('owner/repo')).toThrow(/^reading the native stacks timed out after \d+ms$/);
      sync.mockImplementation(() => ({ status: 0, stdout: '<html>', stderr: '' }) as never);
      expect(() => listNativeStacks('owner/repo')).toThrow(/^gh api GET repos\/owner\/repo\/stacks\?per_page=100&page=1: malformed JSON response/);
    } finally {
      sync.mockRestore();
    }
    const spawnAsync = spyOn(childProcess, 'spawn').mockImplementation(() =>
      fakeSpawnChild({ error: Object.assign(new Error('spawn gh ETIMEDOUT'), { code: 'ETIMEDOUT' }) }),
    );
    try {
      await expect(listNativeStacksAsync('owner/repo')).rejects.toThrow(/^reading the native stacks timed out after \d+ms$/);
    } finally {
      spawnAsync.mockRestore();
    }
  });

  test('listNativeStacks refuses to truncate past ten pages', () => {
    const sync = spyOn(childProcess, 'spawnSync').mockImplementation(
      () => ({ status: 0, stdout: JSON.stringify(full(() => ({ pull_requests: [] }))), stderr: '' }) as never,
    );
    try {
      expect(() => listNativeStacks('owner/repo')).toThrow('owner/repo lists more than 1000 native stacks');
      expect(sync).toHaveBeenCalledTimes(10);
    } finally {
      sync.mockRestore();
    }
  });

  test.each([
    ['git@github.com:acme/app.git', 'acme/app'],
    ['https://gitlab.com/acme/app.git', null],
  ])('resolveDefaultRepo reads origin %s', (origin, slug) => {
    const sync = spyOn(childProcess, 'spawnSync').mockImplementation(() => ({ status: 0, stdout: `${origin}\n`, stderr: '' }) as never);
    try {
      const adapter = new GitHubForgeAdapter('owner/repo');
      if (slug) expect(adapter.resolveDefaultRepo()).toBe(slug);
      else expect(() => adapter.resolveDefaultRepo()).toThrow('origin is not a GitHub remote; pass --repo owner/name');
    } finally {
      sync.mockRestore();
    }
  });
});
