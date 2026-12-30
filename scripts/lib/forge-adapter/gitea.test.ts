import { describe, expect, mock, spyOn, test, afterEach } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import * as gtCli from './gt-cli.ts';
import * as childProcess from 'child_process';
import { GiteaForgeAdapter } from './gitea.ts';

const fixture = (name: string): string => fs.readFileSync(path.join(import.meta.dir, '../../../fixtures/gt', name), 'utf-8');

type ApiReply = { stdout?: unknown; stderr?: string; status?: number };

/** Spies on `runGtApiJsonAsync`: `stdout` becomes the parsed `data`, `stderr` the response headers; a non-zero status rejects like `gt api`. */
const gtApi = (reply: (method: string, endpoint: string, body: unknown) => ApiReply) => {
  // Each call as [method, endpoint, body?]; the instance it names has its own test.
  const calls: unknown[][] = [];
  const spy = spyOn(gtCli, 'runGtApiJsonAsync').mockImplementation((async (method: string, endpoint: string, body?: unknown) => {
    calls.push(body === undefined ? [method, endpoint] : [method, endpoint, body]);
    const r = reply(method, endpoint, body);
    if ((r.status ?? 0) !== 0) throw new Error(r.stderr ?? 'gt api failed');
    return { data: r.stdout ?? {}, headers: r.stderr ?? '' };
  }) as never);
  return { mock: { calls }, mockRestore: () => spy.mockRestore() };
};

const apiRow = (n: number, extra: Record<string, unknown> = {}) => ({ number: n, title: `t${n}`, body: '', state: 'open', labels: [], assignees: [], milestone: null, ...extra });

describe('GiteaForgeAdapter', () => {
  test('issueList maps REST issue rows (labels, milestone, assignees, updated_at)', async () => {
    const spy = gtApi(() => ({
      stdout: [
        apiRow(12, { body: 'b', labels: [{ name: 'bug' }, { name: 'in-progress:acct-a' }], milestone: { title: 'M1' }, updated_at: '2026-11-18T14:59:42Z', assignees: [{ login: 'a' }, { login: 'b' }] }),
        apiRow(13, { state: 'closed', closed_at: '2026-11-18T15:00:00Z' }),
      ],
      stderr: 'X-Total-Count: 2\n',
    }));
    const issues = await new GiteaForgeAdapter('host/owner/repo').issueList();
    expect(issues[0]).toEqual({
      number: 12,
      title: 't12',
      body: 'b',
      labels: [{ name: 'bug' }, { name: 'in-progress:acct-a' }],
      milestone: { title: 'M1' },
      state: 'OPEN',
      assignees: ['a', 'b'],
      updatedAt: '2026-11-18T14:59:42Z',
    });
    expect(issues[1]).toMatchObject({ number: 13, labels: [], milestone: null, state: 'CLOSED', closedAt: '2026-11-18T15:00:00Z' });
    expect(issues[1]).not.toHaveProperty('updatedAt');
    spy.mockRestore();
  });

  test('issueView reads one issue, answers null on 404 and throws otherwise', async () => {
    const spy = gtApi((_m, endpoint) => {
      if (endpoint.endsWith('/7')) return { stdout: apiRow(7, { state: 'closed' }) };
      return { status: 1, stderr: endpoint.endsWith('/8') ? 'gt api: HTTP 404: Not Found' : 'gt api: HTTP 500' };
    });
    const adapter = new GiteaForgeAdapter('host/owner/repo');
    expect(await adapter.issueView(7)).toMatchObject({ number: 7, state: 'CLOSED' });
    expect(spy.mock.calls[0]).toEqual(['GET', 'repos/owner/repo/issues/7']);
    expect(await adapter.issueView(8)).toBeNull();
    await expect(adapter.issueView(9)).rejects.toThrow('HTTP 500');
    spy.mockRestore();
  });

  test('issueList pins the endpoint: type=issues, the state, the page and the limit', async () => {
    const spy = gtApi(() => ({ stdout: [], stderr: 'X-Total-Count: 0\n' }));
    const adapter = new GiteaForgeAdapter('host/owner/repo');
    await adapter.issueList();
    await adapter.issueList({ state: 'all' });
    expect(spy.mock.calls[0]).toEqual(['GET', 'repos/owner/repo/issues?type=issues&state=open&page=1&limit=50']);
    expect(spy.mock.calls[1]).toEqual(['GET', 'repos/owner/repo/issues?type=issues&state=all&page=1&limit=50']);
    spy.mockRestore();
  });

  const pageOf = (from: number, n: number) => Array.from({ length: n }, (_, i) => apiRow(from + i));
  const pageNo = (endpoint: string) => Number(/page=(\d+)/.exec(endpoint)?.[1]);

  test('issueList pages until X-Total-Count rows are read', async () => {
    const spy = gtApi((_m, endpoint) => ({
      stdout: [pageOf(1, 50), pageOf(51, 50), pageOf(101, 7)][pageNo(endpoint) - 1] ?? [],
      stderr: 'X-Total-Count: 107\n',
    }));
    const issues = await new GiteaForgeAdapter('host/owner/repo').issueList();
    expect(issues).toHaveLength(107);
    expect(issues[106].number).toBe(107);
    expect(spy.mock.calls.length).toBe(3);
    spy.mockRestore();
  });

  test('issueList walks past a page the server clamps below the page size when no total is sent', async () => {
    const spy = gtApi((_m, endpoint) => ({ stdout: pageNo(endpoint) === 1 ? pageOf(1, 20) : pageNo(endpoint) === 2 ? pageOf(21, 5) : [] }));
    expect(await new GiteaForgeAdapter('host/owner/repo').issueList()).toHaveLength(25);
    expect(spy.mock.calls.length).toBe(3);
    spy.mockRestore();
  });

  test('issueList stops at the requested limit', async () => {
    const spy = gtApi((_m, endpoint) => ({ stdout: pageNo(endpoint) === 1 ? pageOf(1, 50) : pageOf(51, 50), stderr: 'X-Total-Count: 500\n' }));
    const issues = await new GiteaForgeAdapter('host/owner/repo').issueList({ limit: 60 });
    expect(issues).toHaveLength(60);
    expect(spy.mock.calls.length).toBe(2);
    spy.mockRestore();
  });

  test('issueList throws when pages never end', async () => {
    const spy = gtApi(() => ({ stdout: pageOf(1, 50) }));
    await expect(new GiteaForgeAdapter('host/owner/repo').issueList({ limit: 1_000_000 })).rejects.toThrow(/pages/);
    spy.mockRestore();
  });

  test('issueList fails when a page comes back empty before the total', async () => {
    const spy = gtApi(() => ({ stdout: [], stderr: 'X-Total-Count: 5\n' }));
    await expect(new GiteaForgeAdapter('host/owner/repo').issueList()).rejects.toThrow(/total/);
    spy.mockRestore();
  });

  describe('closedPrsOf, on a history of 300 closed pull requests', () => {
    const PER = 50;
    const history = () =>
      gtApi((_m, endpoint) => ({
        stdout: Array.from({ length: PER }, (_, i) => {
          const n = 300 - (pageNo(endpoint) - 1) * PER - i;
          return apiPr(n, { state: 'closed', merged: true, merged_at: '2026-12-01T00:00:00Z', head: { ref: `b/issue-${n}`, sha: 's', repo: { full_name: 'owner/repo' } } });
        }),
        stderr: 'X-Total-Count: 300\n',
      }));

    test('reads the list once and stops at the page that settles the last branch', async () => {
      const spy = history();
      const r = await new GiteaForgeAdapter('host/owner/repo').closedPrsOf(['b/issue-290', 'b/issue-240']);
      expect(r.truncated).toBe(false);
      expect(r.prs.map((p) => p.headRefName)).toContain('b/issue-240');
      expect(spy.mock.calls).toHaveLength(2);
      spy.mockRestore();
    });

    test('reads every page once for a branch without a pull request', async () => {
      const spy = history();
      const r = await new GiteaForgeAdapter('host/owner/repo').closedPrsOf(['b/issue-900']);
      expect(r).toMatchObject({ truncated: false });
      expect(spy.mock.calls).toHaveLength(6);
      spy.mockRestore();
    });
  });

  test('prList without a state reads open pull requests (the default the old porcelain list had)', async () => {
    const spy = gtApi(() => ({ stdout: [apiPr(7, { head: { ref: 'feature', sha: 's', repo: { full_name: 'owner/repo' } } })], stderr: 'X-Total-Count: 1\n' }));
    const prs = await new GiteaForgeAdapter('host/owner/repo').prList();
    expect(spy.mock.calls[0]).toEqual(['GET', 'repos/owner/repo/pulls?state=open&page=1&limit=50']);
    expect(prs[0]).toMatchObject({ number: 7, headRefName: 'feature', state: 'OPEN' });
    spy.mockRestore();
  });

  // The Gitea REST pull row carries the base branch and the head repository the adapter maps.
  const apiPr = (n: number, extra: Record<string, unknown> = {}) => ({
    number: n,
    title: `p${n}`,
    body: '',
    state: 'open',
    merged: false,
    merged_at: null,
    draft: false,
    created_at: '2026-11-01T10:00:00Z',
    head: { ref: 'feat', sha: 'abc', repo: { full_name: 'owner/repo' } },
    base: { ref: 'main', repo: { full_name: 'owner/repo' } },
    ...extra,
  });
  test('prList of open pull requests reads REST rows with base, fork flag and draft', async () => {
    const spy = gtApi(() => ({
      stdout: [apiPr(7, { draft: true, head: { ref: 'f', sha: 's', repo: { full_name: 'stranger/repo' } } })],
      stderr: 'HTTP/1.1 200 OK\nX-Total-Count: 1\n',
    }));
    const prs = await new GiteaForgeAdapter('host/owner/repo').prList({ state: 'open', limit: 1001 });
    expect(prs).toEqual([
      {
        number: 7,
        title: 'p7',
        body: '',
        headRefName: 'f',
        headRefOid: 's',
        baseRefName: 'main',
        headRepoIsFork: true,
        draft: true,
        createdAt: '2026-11-01T10:00:00Z',
        state: 'OPEN',
        mergedAt: null,
      },
    ]);
    expect(spy.mock.calls[0]).toEqual(['GET', 'repos/owner/repo/pulls?state=open&page=1&limit=50']);
    spy.mockRestore();
  });

  test('prList states who opened a pull request, and leaves out an author the forge does not name', async () => {
    const spy = gtApi(() => ({ stdout: [apiPr(7, { user: { login: 'someone' } }), apiPr(8, { user: null })], stderr: 'X-Total-Count: 2\n' }));
    const prs = await new GiteaForgeAdapter('host/owner/repo').prList({ state: 'open', limit: 1001 });
    expect(prs.map((p) => p.author)).toEqual([{ login: 'someone' }, undefined]);
    spy.mockRestore();
  });

  test('prList of open pull requests keeps paging until X-Total-Count rows are read', async () => {
    const rows = Array.from({ length: 70 }, (_, i) => apiPr(i + 1));
    const spy = gtApi((_m, endpoint) => ({
      stdout: endpoint.endsWith('page=1&limit=50') ? rows.slice(0, 50) : rows.slice(50),
      stderr: 'X-Total-Count: 70\n',
    }));
    const prs = await new GiteaForgeAdapter('host/owner/repo').prList({ state: 'open', limit: 1001 });
    expect(prs).toHaveLength(70);
    expect(spy.mock.calls).toHaveLength(2);
    spy.mockRestore();
  });

  test('prList of open pull requests fails when a page comes back empty before the total', async () => {
    const spy = gtApi(() => ({ stdout: [], stderr: 'X-Total-Count: 5\n' }));
    await expect(new GiteaForgeAdapter('host/owner/repo').prList({ state: 'open' })).rejects.toThrow(/total/);
    spy.mockRestore();
  });

  test('prFiles reads the files endpoint until an empty page', async () => {
    const spy = gtApi((_m, endpoint) => ({
      stdout: endpoint.endsWith('page=1&limit=50')
        ? [{ filename: 'a.ts' }, { filename: 'b.ts', previous_filename: 'old.ts' }]
        : [],
    }));
    expect(await new GiteaForgeAdapter('host/owner/repo').prFiles(3)).toEqual(['a.ts', 'b.ts', 'old.ts']);
    expect(spy.mock.calls[0]).toEqual(['GET', 'repos/owner/repo/pulls/3/files?page=1&limit=50']);
    spy.mockRestore();
  });

  test('prChangeBase patches base, reads it back, and reports a mismatch', async () => {
    const spy = gtApi((method) => ({ stdout: method === 'PATCH' ? { number: 4 } : apiPr(4, { base: { ref: 'main', repo: { full_name: 'owner/repo' } } }) }));
    const result = await new GiteaForgeAdapter('host/owner/repo').prChangeBase(4, 'blackhole/issue-10');
    expect(result).toMatchObject({ ok: false, base: 'main' });
    expect(spy.mock.calls[0]).toEqual(['PATCH', 'repos/owner/repo/pulls/4', { base: 'blackhole/issue-10' }]);
    spy.mockRestore();
  });

  test('prChangeBase is ok when the read-back base matches', async () => {
    const spy = gtApi((method) => ({
      stdout: method === 'PATCH' ? { number: 4 } : apiPr(4, { base: { ref: 'blackhole/issue-10', repo: { full_name: 'owner/repo' } } }),
    }));
    expect(await new GiteaForgeAdapter('host/owner/repo').prChangeBase(4, 'blackhole/issue-10')).toEqual({
      ok: true,
      base: 'blackhole/issue-10',
    });
    spy.mockRestore();
  });

  // The probe spawns `gt` itself, so authStatus is exercised at the child_process seam.
  describe('authStatus', () => {
    let spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawnSync'>>;
    afterEach(() => spawnSpy?.mockRestore());
    const stub = (version: string, auth: string, authStatus = 0) => {
      spawnSpy = spyOn(childProcess, 'spawnSync').mockImplementation(((_t: string, args: string[]) => ({
        status: args[0] === '--version' ? 0 : authStatus,
        stdout: args[0] === '--version' ? version : auth,
        stderr: '',
        pid: 1,
        output: [],
        signal: null,
      })) as never);
    };

    test('logged in: reports the repo host, a bare host matching the https entry', async () => {
      stub(fixture('version-gitea.txt'), fixture('auth-status.json'));
      expect(await new GiteaForgeAdapter('forge.example.test/owner/repo').authStatus()).toEqual({ ok: true, forge: 'gitea', host: 'forge.example.test' });
    });

    test('a repo string with no host probes without a host', async () => {
      stub(fixture('version-gitea.txt'), fixture('auth-status.json'));
      expect(await new GiteaForgeAdapter('owner/repo').authStatus()).toEqual({ ok: true, forge: 'gitea', host: null });
    });

    test('missing binary', async () => {
      spawnSpy = spyOn(childProcess, 'spawnSync').mockReturnValue({ status: null, stdout: null, stderr: null, error: Object.assign(new Error('x'), { code: 'ENOENT' }), pid: 0, output: [], signal: null } as never);
      const status = await new GiteaForgeAdapter('host/owner/repo').authStatus();
      expect(status).toMatchObject({ ok: false, forge: 'gitea', host: null });
      expect(status.detail).toContain('not found');
    });

    test('Graphite gt on PATH', async () => {
      stub(fixture('version-graphite.synthetic.txt'), fixture('auth-status.json'));
      expect((await new GiteaForgeAdapter('forge.example.test/owner/repo').authStatus()).detail).toContain('Graphite');
    });

    test('logged out', async () => {
      stub(fixture('version-gitea.txt'), fixture('auth-status-empty.json'));
      const status = await new GiteaForgeAdapter('forge.example.test/owner/repo').authStatus();
      expect(status.ok).toBe(false);
      expect(status.detail).toContain('gt auth login --host URL');
    });

    test('logged in to another instance', async () => {
      stub(fixture('version-gitea.txt'), fixture('auth-status.json'));
      const status = await new GiteaForgeAdapter('git.other.test/owner/repo').authStatus();
      expect(status.ok).toBe(false);
      expect(status.detail).toContain('git.other.test');
    });
  });

  test('labelAdd on a pull request lists labels once, creates none that exist, then POSTs the ids', async () => {
    const spy = gtApi((method) => ({ stdout: method === 'GET' ? [{ id: 5, name: 'bug' }, { id: 6, name: 'urgent' }] : [], stderr: 'X-Total-Count: 2\n' }));
    await new GiteaForgeAdapter('host/owner/repo').labelAdd({ type: 'pr', number: 12 }, ['bug', 'urgent']);
    expect(spy.mock.calls).toEqual([
      ['GET', 'repos/owner/repo/labels?page=1&limit=50'],
      ['POST', 'repos/owner/repo/issues/12/labels', { labels: [5, 6] }],
    ]);
    spy.mockRestore();
  });

  test('labelAdd for an issue targets the same issues endpoint', async () => {
    const spy = gtApi((method) => ({ stdout: method === 'GET' ? [{ id: 9, name: 'pareto:P1' }] : [], stderr: 'X-Total-Count: 1\n' }));
    await new GiteaForgeAdapter('host/owner/repo').labelAdd({ type: 'issue', number: 3 }, ['pareto:P1']);
    expect(spy.mock.calls.at(-1)).toEqual(['POST', 'repos/owner/repo/issues/3/labels', { labels: [9] }]);
    spy.mockRestore();
  });

  test('labelAdd re-reads the listing when a concurrent create wins the race, but surfaces any other create failure', async () => {
    let failure = 'Error: label already exists (HTTP 409 POST /api/v1/repos/owner/repo/labels)';
    let raced = false;
    const spy = gtApi((method, endpoint) => {
      if (method === 'POST' && endpoint === 'repos/owner/repo/labels') {
        raced = true;
        return { status: 1, stderr: failure };
      }
      const listing = raced ? [{ id: 9, name: 'pareto:P1' }] : [];
      return { stdout: method === 'GET' ? listing : [], stderr: `X-Total-Count: ${listing.length}\n` };
    });
    const adapter = new GiteaForgeAdapter('host/owner/repo');
    await adapter.labelAdd({ type: 'issue', number: 3 }, ['pareto:P1']);
    expect(spy.mock.calls.at(-1)).toEqual(['POST', 'repos/owner/repo/issues/3/labels', { labels: [9] }]);
    raced = false;
    failure = 'Error: HTTP 500';
    await expect(adapter.labelAdd({ type: 'issue', number: 3 }, ['pareto:P1'])).rejects.toThrow('HTTP 500');
    spy.mockRestore();
  });

  test('labelAdd names a label that is still missing after the create instead of adding nothing', async () => {
    const spy = gtApi((method) => ({ stdout: method === 'GET' ? [{ id: 1, name: 'other' }] : {}, stderr: 'X-Total-Count: 1\n' }));
    await expect(new GiteaForgeAdapter('host/owner/repo').labelAdd({ type: 'issue', number: 3 }, ['ghost'])).rejects.toThrow(/ghost/);
    expect(spy.mock.calls.some((c) => c[1] === 'repos/owner/repo/issues/3/labels')).toBe(false);
    spy.mockRestore();
  });

  test('labelRemove reads the ids the issue carries and sends one DELETE per label', async () => {
    const carried = [{ id: 4, name: 'wontfix' }, { id: 6, name: 'keep' }, { id: 8, name: 'dup' }];
    const spy = gtApi((method) => ({ stdout: method === 'GET' ? apiRow(3, { labels: carried }) : null }));
    await new GiteaForgeAdapter('host/owner/repo').labelRemove({ type: 'issue', number: 3 }, ['wontfix', 'dup']);
    expect(spy.mock.calls).toEqual([
      ['GET', 'repos/owner/repo/issues/3'],
      ['DELETE', 'repos/owner/repo/issues/3/labels/4'],
      ['DELETE', 'repos/owner/repo/issues/3/labels/8'],
    ]);
    spy.mockRestore();
  });

  test('labelRemove of nothing makes no request', async () => {
    const spy = gtApi(() => ({}));
    await new GiteaForgeAdapter('host/owner/repo').labelRemove({ type: 'pr', number: 3 }, []);
    expect(spy.mock.calls).toEqual([]);
    spy.mockRestore();
  });

  describe('create through REST', () => {
    let apiSpy: ReturnType<typeof spyOn<typeof gtCli, 'runGtApiJsonAsync'>>;
    let calls: Array<{ method: string; endpoint: string; body: unknown }>;
    const mockApi = (reply: (method: string, endpoint: string) => unknown, headers = '') => {
      calls = [];
      apiSpy = spyOn(gtCli, 'runGtApiJsonAsync').mockImplementation((async (method: string, endpoint: string, body?: unknown) => {
        calls.push({ method, endpoint, body });
        return { data: reply(method, endpoint), headers };
      }) as never);
    };
    afterEach(() => apiSpy?.mockRestore());

    test('issueCreate resolves label names to ids, POSTs, and maps the REST row', async () => {
      mockApi((method, endpoint) =>
        method === 'GET'
          ? endpoint.includes('page=1&') ? [{ id: 5, name: 'bug' }, { id: 6, name: 'other' }] : []
          : { number: 21, title: 'New bug', body: 'Steps to reproduce', labels: [{ name: 'bug' }], state: 'open', milestone: null },
      );
      const issue = await new GiteaForgeAdapter('host/owner/repo').issueCreate({ title: 'New bug', body: 'Steps to reproduce', labels: ['bug'] });
      expect(calls.find((c) => c.method === 'POST')).toEqual({
        method: 'POST',
        endpoint: 'repos/owner/repo/issues',
        body: { title: 'New bug', body: 'Steps to reproduce', labels: [5] },
      });
      expect(issue).toEqual({ number: 21, title: 'New bug', body: 'Steps to reproduce', labels: [{ name: 'bug' }], milestone: null, state: 'OPEN' });
    });

    test('issueCreate names the missing label instead of creating the issue unlabelled', async () => {
      mockApi((_m, endpoint) => (endpoint.includes('page=1&') ? [{ id: 5, name: 'bug' }] : []));
      await expect(new GiteaForgeAdapter('host/owner/repo').issueCreate({ title: 't', body: 'b', labels: ['nope'] })).rejects.toThrow(/nope/);
      expect(calls.some((c) => c.method === 'POST')).toBe(false);
    });

    test('issueCreate without labels makes no label request', async () => {
      mockApi(() => ({ number: 2, title: 't', body: 'b', labels: [], state: 'open' }));
      await new GiteaForgeAdapter('host/owner/repo').issueCreate({ title: 't', body: 'b' });
      expect(calls.map((c) => c.method)).toEqual(['POST']);
      expect(calls[0].body).toEqual({ title: 't', body: 'b' });
    });

    test('issueCreate finds a label on a later page and stops at the first empty page', async () => {
      const full = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, name: `l${i + 1}` }));
      mockApi((method, endpoint) => {
        if (method === 'POST') return { number: 3, title: 't', body: 'b', labels: [], state: 'open' };
        if (endpoint.includes('page=1&')) return full;
        if (endpoint.includes('page=2&')) return [{ id: 99, name: 'late' }];
        return [];
      });
      await new GiteaForgeAdapter('host/owner/repo').issueCreate({ title: 't', body: 'b', labels: ['late', 'l3'] });
      expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ labels: [99, 3] });
      expect(calls.filter((c) => c.method === 'GET').length).toBe(3);
    });

    test('issueCreate walks past a server page cap smaller than the requested limit', async () => {
      mockApi((method, endpoint) => {
        if (method === 'POST') return { number: 3, title: 't', body: 'b', labels: [], state: 'open' };
        const page = Number(/page=(\d+)/.exec(endpoint)?.[1]);
        return page === 1 ? [{ id: 1, name: 'a' }] : page === 2 ? [{ id: 2, name: 'b' }] : [];
      });
      await new GiteaForgeAdapter('host/owner/repo').issueCreate({ title: 't', body: 'b', labels: ['b'] });
      expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ labels: [2] });
    });

    test('issueCreate stops after one GET when X-Total-Count is already reached', async () => {
      mockApi(
        (method) => (method === 'POST' ? { number: 4, title: 't', body: 'b', labels: [], state: 'open' } : [{ id: 1, name: 'a' }, { id: 2, name: 'b' }]),
        'HTTP/1.1 200 OK\nX-Total-Count: 2\n',
      );
      await new GiteaForgeAdapter('host/owner/repo').issueCreate({ title: 't', body: 'b', labels: ['b'] });
      expect(calls.filter((c) => c.method === 'GET').length).toBe(1);
    });

    test('issueCreate keeps walking while X-Total-Count exceeds the labels read, then stops at the total', async () => {
      mockApi((method, endpoint) => {
        if (method === 'POST') return { number: 4, title: 't', body: 'b', labels: [], state: 'open' };
        const page = Number(/page=(\d+)/.exec(endpoint)?.[1]);
        return page === 1 ? [{ id: 1, name: 'a' }] : page === 2 ? [{ id: 2, name: 'b' }] : [{ id: 3, name: 'c' }];
      }, 'HTTP/1.1 200 OK\nX-Total-Count: 2\n');
      await new GiteaForgeAdapter('host/owner/repo').issueCreate({ title: 't', body: 'b', labels: ['b'] });
      expect(calls.filter((c) => c.method === 'GET').length).toBe(2);
      expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ labels: [2] });
    });

    test('issueCreate throws when the label pages never end', async () => {
      mockApi((method) => (method === 'GET' ? [{ id: 1, name: 'a' }] : {}));
      await expect(new GiteaForgeAdapter('host/owner/repo').issueCreate({ title: 't', body: 'b', labels: ['a'] })).rejects.toThrow(/pages/);
      expect(calls.some((c) => c.method === 'POST')).toBe(false);
    });

    test('prCreate POSTs title, body, head and base and maps the REST row', async () => {
      mockApi(() => apiPr(30, { title: 'Add feature', body: 'description', head: { ref: 'feature-branch', sha: 'abc', repo: { full_name: 'owner/repo' } } }));
      const pr = await new GiteaForgeAdapter('host/owner/repo').prCreate({ title: 'Add feature', body: 'description', head: 'feature-branch', base: 'main' });
      expect(calls).toEqual([
        { method: 'POST', endpoint: 'repos/owner/repo/pulls', body: { title: 'Add feature', body: 'description', head: 'feature-branch', base: 'main' } },
      ]);
      expect(pr).toMatchObject({ number: 30, title: 'Add feature', body: 'description', headRefName: 'feature-branch', baseRefName: 'main', state: 'OPEN' });
    });
  });

  test('issueEdit PATCHes title and body as JSON', async () => {
    const spy = gtApi(() => ({ stdout: {} }));
    await new GiteaForgeAdapter('host/owner/repo').issueEdit(4, { title: 'Renamed', body: 'Updated body' });
    expect(spy.mock.calls).toEqual([['PATCH', 'repos/owner/repo/issues/4', { title: 'Renamed', body: 'Updated body' }]]);
    spy.mockRestore();
  });

  test('issueEdit sends only the fields given', async () => {
    const spy = gtApi(() => ({ stdout: {} }));
    await new GiteaForgeAdapter('host/owner/repo').issueEdit(4, { title: 'Renamed' });
    expect(spy.mock.calls[0][2]).toEqual({ title: 'Renamed' });
    spy.mockRestore();
  });

  test('issueComment POSTs the body to the issue comments endpoint', async () => {
    const spy = gtApi(() => ({ stdout: {} }));
    await new GiteaForgeAdapter('host/owner/repo').issueComment(4, 'looking into it');
    expect(spy.mock.calls).toEqual([['POST', 'repos/owner/repo/issues/4/comments', { body: 'looking into it' }]]);
    spy.mockRestore();
  });

  test('prComment uses the same endpoint, since a pull request shares the issue index', async () => {
    const spy = gtApi(() => ({ stdout: {} }));
    await new GiteaForgeAdapter('host/owner/repo').prComment(30, 'LGTM');
    expect(spy.mock.calls).toEqual([['POST', 'repos/owner/repo/issues/30/comments', { body: 'LGTM' }]]);
    spy.mockRestore();
  });

  test('prView reads the REST row, so labels, mergeability and the head sha reach the caller', async () => {
    const spy = gtApi(() => ({
      stdout: apiPr(30, {
        title: 'Add feature',
        body: 'description',
        state: 'closed',
        merged: true,
        merged_at: '2026-01-01T00:00:00Z',
        mergeable: false,
        labels: [{ name: 'ai-review:LGTM' }, { name: 'bug' }],
        head: { ref: 'feature-branch', sha: 'abc', repo: { full_name: 'owner/repo' } },
      }),
    }));
    const pr = await new GiteaForgeAdapter('host/owner/repo').prView(30);
    expect(pr).toMatchObject({
      number: 30,
      title: 'Add feature',
      body: 'description',
      headRefName: 'feature-branch',
      headRefOid: 'abc',
      state: 'MERGED',
      mergedAt: '2026-01-01T00:00:00Z',
      labels: ['ai-review:LGTM', 'bug'],
    });
    expect(spy.mock.calls).toEqual([['GET', 'repos/owner/repo/pulls/30']]);
    spy.mockRestore();
  });

  describe('a `mergeable: false` answer', () => {
    /** Reads pull request 30 with one scripted `mergeable` per GET and reports the answer and the waits. */
    const view = async (answers: boolean[], extra: Record<string, unknown> = {}) => {
      const spy = gtApi(() => ({ stdout: apiPr(30, { mergeable: answers.shift(), ...extra }) }));
      const waits: number[] = [];
      const pr = await new GiteaForgeAdapter('host/owner/repo', undefined, async (ms) => void waits.push(ms)).prView(30);
      spy.mockRestore();
      expect(answers).toEqual([]);
      return { mergeable: pr.mergeable, waits: waits.length };
    };

    test('is a conflict when a second read still says so', async () => {
      expect(await view([false, false])).toEqual({ mergeable: false, waits: 1 });
    });

    test('is not one when the server was still checking', async () => {
      expect(await view([false, true])).toEqual({ mergeable: true, waits: 1 });
    });

    test.each([
      ['a draft', { draft: true }],
      ['a closed pull request', { state: 'closed' }],
    ])('says nothing about %s, which is read once', async (_label, extra) => {
      expect(await view([false], extra)).toEqual({ mergeable: null, waits: 0 });
    });

    test('a mergeable pull request is read once', async () => {
      expect(await view([true])).toEqual({ mergeable: true, waits: 0 });
    });

    test('is unknown in a list row, where it cannot be told from a check in progress', async () => {
      const spy = gtApi(() => ({ stdout: [apiPr(1, { mergeable: false }), apiPr(2, { mergeable: true })], stderr: 'X-Total-Count: 2\n' }));
      const prs = await new GiteaForgeAdapter('host/owner/repo').prList();
      expect(prs.map((p) => p.mergeable)).toEqual([null, true]);
      spy.mockRestore();
    });
  });

  test('every call names the repository and the checkout, so gt is told which instance to use', async () => {
    const spy = spyOn(gtCli, 'runGtApiJsonAsync').mockImplementation((async (_m: string, endpoint: string) => ({ data: endpoint === 'user' ? { login: 'me' } : apiPr(4), headers: '' })) as never);
    const adapter = new GiteaForgeAdapter('owner/repo', '/work/widgets');
    await adapter.viewerLogin();
    await adapter.prView(4);
    await adapter.prChangeBase(4, 'main');
    expect(spy.mock.calls.map((c) => c[3])).toEqual(Array(4).fill({ repo: 'owner/repo', checkout: '/work/widgets' }));
    spy.mockRestore();
  });

  describe('issueList by label on a server that ignores the names it does not know', () => {
    const server = (rows: unknown[]) =>
      gtApi((_m, endpoint) => {
        const page = Number(/page=(\d+)/.exec(endpoint)?.[1]);
        return { stdout: rows.slice((page - 1) * 50, page * 50), stderr: `X-Total-Count: ${rows.length}\n` };
      });
    const labelled = (n: number, ...names: string[]) => apiRow(n, { labels: names.map((name) => ({ name })) });

    test('answers none of the issues when no issue carries the name', async () => {
      const spy = server([labelled(1, 'bug'), labelled(2)]);
      expect(await new GiteaForgeAdapter('host/owner/repo').issueList({ labels: ['typo'] })).toEqual([]);
      spy.mockRestore();
    });

    test('keeps only the issues that carry every name, and counts the limit on those', async () => {
      const rows = [...Array.from({ length: 60 }, (_, i) => labelled(i + 1, 'bug')), labelled(61, 'bug', 'ui'), labelled(62, 'ui'), labelled(63, 'ui', 'bug')];
      const spy = server(rows);
      const issues = await new GiteaForgeAdapter('host/owner/repo').issueList({ labels: ['bug', 'ui'], limit: 1 });
      expect(issues.map((i) => i.number)).toEqual([61]);
      spy.mockRestore();
    });
  });

  test('prList of every state reads REST rows, so a merged pull request carries its merge time', async () => {
    const spy = gtApi(() => ({
      stdout: [apiPr(8, { state: 'closed', merged: true, merged_at: '2026-11-12T08:00:00Z' }), apiPr(9, { state: 'closed' })],
      stderr: 'X-Total-Count: 2\n',
    }));
    const prs = await new GiteaForgeAdapter('host/owner/repo').prList({ state: 'all', limit: 300 });
    expect(prs.map((p) => [p.number, p.state, p.mergedAt])).toEqual([
      [8, 'MERGED', '2026-11-12T08:00:00Z'],
      [9, 'CLOSED', null],
    ]);
    expect(spy.mock.calls[0]).toEqual(['GET', 'repos/owner/repo/pulls?state=all&page=1&limit=50']);
    spy.mockRestore();
  });
  describe('prChecks, from the combined commit status of the head commit', () => {
    afterEach(() => mock.restore());

    const status = (context: string, state: string) => ({ context, status: state, target_url: 'https://forge.example/run/1' });
    const checksApi = (statuses: unknown[], extra: Record<string, unknown> = {}, seen: string[] = []) =>
      gtApi((_m, endpoint) => {
        seen.push(endpoint);
        if (endpoint.endsWith('/pulls/9')) return { stdout: apiPr(9, { head: { ref: 'f', sha: 'abc123', repo: { full_name: 'owner/repo' } } }) };
        const rows = endpoint.includes('page=1&') ? statuses : [];
        return { stdout: { state: 'success', sha: 'abc123', total_count: rows.length, statuses: rows, ...extra } };
      });

    test('reads the PR for its head sha, then the combined status of that commit', async () => {
      const seen: string[] = [];
      checksApi([status('build', 'success')], {}, seen);
      await new GiteaForgeAdapter('host/owner/repo').prChecks(9);
      expect(seen).toEqual(['repos/owner/repo/pulls/9', 'repos/owner/repo/commits/abc123/status?page=1&limit=50', 'repos/owner/repo/commits/abc123/status?page=2&limit=50']);
    });

    test('maps each status state to one check', async () => {
      checksApi([
        status('lint', 'pending'),
        status('build', 'success'),
        status('unit', 'failure'),
        status('e2e', 'error'),
        status('docs', 'skipped'),
        status('style', 'warning'),
      ]);
      expect(await new GiteaForgeAdapter('host/owner/repo').prChecks(9)).toEqual([
        { name: 'lint', status: 'IN_PROGRESS', conclusion: null },
        { name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' },
        { name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE' },
        { name: 'e2e', status: 'COMPLETED', conclusion: 'FAILURE' },
        { name: 'docs', status: 'COMPLETED', conclusion: 'SKIPPED' },
        { name: 'style', status: 'COMPLETED', conclusion: 'NEUTRAL' },
      ]);
    });

    test('a state it does not know is pending, never success', async () => {
      checksApi([status('odd', 'queued-by-a-newer-server')]);
      expect(await new GiteaForgeAdapter('host/owner/repo').prChecks(9)).toEqual([{ name: 'odd', status: 'IN_PROGRESS', conclusion: null }]);
    });

    test('a commit with no status at all is an empty list: no CI ran, which is not green', async () => {
      checksApi([]);
      expect(await new GiteaForgeAdapter('host/owner/repo').prChecks(9)).toEqual([]);
    });

    test.each([50, 30])('pages until an empty page, on a server that gives at most %d rows', async (cap) => {
      const all = [...Array.from({ length: 50 }, (_, i) => status(`job-${i}`, 'success')), status('job-50', 'failure')];
      const seen: string[] = [];
      gtApi((_m, endpoint) => {
        seen.push(endpoint);
        if (endpoint.endsWith('/pulls/9')) return { stdout: apiPr(9) };
        const page = Number(/page=(\d+)/.exec(endpoint)?.[1]);
        const statuses = all.slice((page - 1) * cap, page * cap);
        return { stdout: { total_count: statuses.length, statuses } };
      });
      const checks = await new GiteaForgeAdapter('host/owner/repo').prChecks(9);
      expect(checks).toHaveLength(51);
      expect(checks[50]).toEqual({ name: 'job-50', status: 'COMPLETED', conclusion: 'FAILURE' });
      expect(seen.filter((e) => e.includes('/status'))).toHaveLength(3);
    });

    test('a failing read propagates instead of reading as no CI (issue #864)', async () => {
      gtApi(() => ({ status: 1, stderr: 'gt: connection refused' }));
      await expect(new GiteaForgeAdapter('host/owner/repo').prChecks(9)).rejects.toThrow('gt: connection refused');
    });

    test('a PR without a head sha cannot be read, and says so', async () => {
      gtApi(() => ({ stdout: { ...apiPr(9), head: { ref: 'f', sha: '' } } }));
      await expect(new GiteaForgeAdapter('host/owner/repo').prChecks(9)).rejects.toThrow('head commit');
    });
  });

  test('prUpdateBranch is UNSUPPORTED (no expected-head guard) and calls gt zero times', async () => {
    const spy = gtApi(() => ({}));
    const result = await new GiteaForgeAdapter('host/owner/repo').prUpdateBranch(4, 'abc123');
    expect(result.verdict).toBe('UNSUPPORTED');
    expect(result.detail).toContain('expected-head');
    expect(spy.mock.calls).toEqual([]);
    spy.mockRestore();
  });
});

describe('GiteaForgeAdapter claim and release', () => {
  const fresh = new Date(Date.now() - 3_600_000).toISOString();
  const stale = new Date(Date.now() - 48 * 3_600_000).toISOString();
  const row = (extra: Record<string, unknown> = {}) => ({ number: 7, title: 't', state: 'open', labels: [], assignees: [], updated_at: fresh, ...extra });
  const LABELS = [
    { id: 1, name: 'in-progress:acct-a' },
    { id: 2, name: 'in-progress:acct-b' },
    { id: 10, name: 'phase:handle' },
    { id: 11, name: 'phase:plan' },
  ];
  let apiSpy: ReturnType<typeof spyOn<typeof gtCli, 'runGtApiJsonAsync'>>;
  let apiCalls: Array<{ method: string; endpoint: string; body: unknown }> = [];
  let created: Array<{ id: number; name: string }> = [];

  /** `reply` answers the issue and PR reads; the label list is fixed so ids resolve. */
  const mock$ = (reply: (method: string, endpoint: string) => unknown, fail: (method: string, endpoint: string) => string | null = () => null) => {
    apiCalls = [];
    created = [];
    apiSpy = spyOn(gtCli, 'runGtApiJsonAsync').mockImplementation((async (method: string, endpoint: string, body?: unknown) => {
      apiCalls.push({ method, endpoint, body });
      // A create lands even when the reply is a failure, like a concurrent session winning the race.
      if (method === 'POST' && endpoint === 'repos/owner/repo/labels') created.push({ id: 3, name: (body as { name: string }).name });
      const failure = fail(method, endpoint);
      if (failure) throw new Error(failure);
      if (method === 'POST' && endpoint === 'repos/owner/repo/labels') return { data: created.at(-1), headers: '' };
      const labels = [...LABELS, ...created];
      if (endpoint.includes('/labels?')) return { data: labels, headers: `X-Total-Count: ${labels.length}\n` };
      const data = reply(method, endpoint);
      const headers = method === 'GET' && endpoint.includes('/comments?') && Array.isArray(data) ? `X-Total-Count: ${data.length}\n` : '';
      return { data, headers };
    }) as never);
  };
  afterEach(() => apiSpy?.mockRestore());
  const adapter = new GiteaForgeAdapter('host/owner/repo');
  const sent = (method: string, endpoint: string) => apiCalls.find((c) => c.method === method && c.endpoint === endpoint);

  test('claim creates a missing label, adds it and PATCHes the assignee list with the user kept alongside others', async () => {
    mock$((_m, endpoint) => (endpoint.includes('/pulls') ? [] : row({ assignees: [{ login: 'other' }] })));
    expect(await adapter.claim(7, 'acct-c', 'me')).toEqual({ verdict: 'CLAIMED' });
    expect(sent('POST', 'repos/owner/repo/labels')?.body).toEqual({ name: 'in-progress:acct-c', color: '#1d76db' });
    expect(sent('POST', 'repos/owner/repo/issues/7/labels')?.body).toEqual({ labels: [3] });
    expect(sent('PATCH', 'repos/owner/repo/issues/7')?.body).toEqual({ assignees: ['other', 'me'] });
  });

  test('a label a concurrent session just created is not an error, any other create failure is', async () => {
    const labelCreate = (failure: string) => (method: string, endpoint: string) => (method === 'POST' && endpoint === 'repos/owner/repo/labels' ? failure : null);
    mock$((_m, endpoint) => (endpoint.includes('/pulls') ? [] : row()), labelCreate('Error: label already exists (HTTP 409 POST /api/v1/repos/owner/repo/labels)'));
    expect((await adapter.claim(7, 'acct-c', 'me')).verdict).toBe('CLAIMED');
    expect(sent('POST', 'repos/owner/repo/issues/7/labels')?.body).toEqual({ labels: [3] });
    apiSpy.mockRestore();
    mock$((_m, endpoint) => (endpoint.includes('/pulls') ? [] : row()), labelCreate('Error: HTTP 500'));
    await expect(adapter.claim(7, 'acct-c', 'me')).rejects.toThrow('HTTP 500');
  });

  test('a live foreign claim is HELD and writes nothing', async () => {
    mock$((_m, endpoint) => (endpoint.includes('/pulls') ? [] : row({ labels: [{ name: 'in-progress:acct-b' }] })));
    expect(await adapter.claim(7, 'acct-a', 'me')).toEqual({ verdict: 'HELD', held_by: 'acct-b' });
    expect(apiCalls.every((c) => c.method === 'GET')).toBe(true);
  });

  test('a stale claim is reclaimed, the foreign label removed by id', async () => {
    const did = (method: string, endpoint: string) => apiCalls.some((c) => c.method === method && c.endpoint === endpoint);
    mock$((_m, endpoint) => {
      if (endpoint.includes('/pulls')) return [];
      const labels = [
        ...(did('DELETE', 'repos/owner/repo/issues/7/labels/2') ? [] : [{ id: 2, name: 'in-progress:acct-b' }]),
        ...(did('POST', 'repos/owner/repo/issues/7/labels') ? [{ id: 1, name: 'in-progress:acct-a' }] : []),
      ];
      return row({ labels, updated_at: stale });
    });
    expect(await adapter.claim(7, 'acct-a', 'me')).toEqual({ verdict: 'RECLAIMED' });
    expect(sent('DELETE', 'repos/owner/repo/issues/7/labels/2')).toBeDefined();
  });

  test('release drops only the user from the assignee list', async () => {
    mock$((_m, endpoint) => (endpoint === 'user' ? { login: 'me' } : row({ labels: [{ id: 1, name: 'in-progress:acct-a' }], assignees: [{ login: 'me' }, { login: 'other' }] })));
    expect(await adapter.release(7, 'acct-a')).toEqual({ verdict: 'RELEASED' });
    expect(apiCalls.find((c) => c.method === 'PATCH')?.body).toEqual({ assignees: ['other'] });
    expect(sent('DELETE', 'repos/owner/repo/issues/7/labels/1')).toBeDefined();
  });

  test('viewerLogin reads GET user', async () => {
    mock$(() => ({ login: 'me' }));
    expect(await adapter.viewerLogin()).toBe('me');
    expect(apiCalls).toEqual([{ method: 'GET', endpoint: 'user', body: undefined }]);
  });

  test('issueClose PATCHes state=closed through gt api', async () => {
    mock$(() => row({ state: 'closed' }));
    await adapter.issueClose(7, 'completed');
    expect(apiCalls).toEqual([{ method: 'PATCH', endpoint: 'repos/owner/repo/issues/7', body: { state: 'closed' } }]);
  });

  test('setPhase swaps phase:* labels and upsertStateComment edits existing state comment in place', async () => {
    mock$((method, endpoint) => {
      if (method === 'GET' && endpoint === 'repos/owner/repo/issues/7') {
        return row({ labels: [{ id: 10, name: 'phase:handle' }] });
      }
      if (method === 'GET' && endpoint.startsWith('repos/owner/repo/labels?')) {
        return [
          { id: 10, name: 'phase:handle' },
          { id: 11, name: 'phase:plan' },
        ];
      }
      if (method === 'GET' && endpoint.startsWith('repos/owner/repo/issues/7/comments')) {
        return [{ id: 88, body: '<!-- blackhole:state wave=1 -->' }];
      }
      return {};
    });

    const res = await adapter.setPhase({ type: 'issue', number: 7 }, 'plan');
    expect(res.verdict).toBe('UPDATED');
    expect(sent('POST', 'repos/owner/repo/labels')).toBeUndefined();
    expect(sent('POST', 'repos/owner/repo/issues/7/labels')?.body).toEqual({ labels: [11] });
    expect(sent('DELETE', 'repos/owner/repo/issues/7/labels/10')).toBeDefined();
    expect(await adapter.upsertStateComment(7, '<!-- blackhole:state ', 'next\n<!-- blackhole:state wave=2 -->')).toBe('updated');
    expect(sent('PATCH', 'repos/owner/repo/issues/comments/88')).toBeDefined();
  });

  describe('issue comments', () => {
    const comment = (id: number, login: string | null, body: string | null = 'text') => ({ id, body, created_at: `2026-11-1${id}T00:00:00Z`, user: login ? { login } : null });
    const permissions: Record<string, string> = { boss: 'admin', dev: 'write', guest: 'read', ghost: 'none' };
    const comments = [comment(1, 'guest', 'Owner decision PD-5: go'), comment(2, 'boss', 'Owner decision PD-5: go'), comment(3, 'dev', null), comment(4, 'boss')];
    const permissionCalls = () => apiCalls.filter((c) => c.endpoint.includes('/collaborators/'));
    const serve = (method: string, endpoint: string) => {
      const who = /collaborators\/([^/]+)\/permission/.exec(endpoint)?.[1];
      return who ? { permission: permissions[who] } : comments;
    };

    test('associationReader maps the same permission, asks once per author, and throws when it cannot be read', async () => {
      mock$(serve);
      const read = adapter.associationReader();
      expect([await read({ login: 'boss' }), await read({ login: 'dev' }), await read({ login: 'guest' }), await read({ login: 'boss' })]).toEqual(['OWNER', 'COLLABORATOR', 'NONE', 'OWNER']);
      expect(permissionCalls()).toHaveLength(3);
      mock$(serve, () => 'gt api: HTTP 500');
      await expect(adapter.associationReader()({ login: 'boss' })).rejects.toThrow('HTTP 500');
    });

    test('an issue names its author and states no association', async () => {
      mock$(() => ({ number: 5, title: 't', body: '', labels: [], state: 'open', user: { login: 'guest' } }));
      const read = await adapter.issueView(5);
      expect([read?.author, read?.authorAssociation]).toEqual([{ login: 'guest' }, undefined]);
      mock$(() => ({ number: 5, title: 't', body: '', labels: [], state: 'open', user: null }));
      expect((await adapter.issueView(5))?.author).toBeUndefined();
    });

    test('states no edit times, so nothing on the forge accepts an outside issue', () => {
      expect('textTimes' in adapter).toBe(false);
    });

    test('lists oldest first with id, body and createdAt, mapping each author permission to an association', async () => {
      mock$(serve);
      expect(await adapter.issueComments(78)).toEqual([
        { id: 1, body: 'Owner decision PD-5: go', createdAt: '2026-11-11T00:00:00Z', authorAssociation: 'NONE', authorLogin: 'guest' },
        { id: 2, body: 'Owner decision PD-5: go', createdAt: '2026-11-12T00:00:00Z', authorAssociation: 'OWNER', authorLogin: 'boss' },
        { id: 3, body: '', createdAt: '2026-11-13T00:00:00Z', authorAssociation: 'COLLABORATOR', authorLogin: 'dev' },
        { id: 4, body: 'text', createdAt: '2026-11-14T00:00:00Z', authorAssociation: 'OWNER', authorLogin: 'boss' },
      ]);
      expect(apiCalls[0]).toEqual({ method: 'GET', endpoint: 'repos/owner/repo/issues/78/comments?page=1&limit=50', body: undefined });
    });

    test('asks once per distinct author, however many comments they wrote', async () => {
      mock$(serve);
      await adapter.issueComments(78);
      expect(permissionCalls().map((c) => c.endpoint).sort()).toEqual(['guest', 'boss', 'dev'].sort().map((l) => `repos/owner/repo/collaborators/${l}/permission`));
    });

    test('a read-only author never reads as an owner while an admin does (the owner-decision gate)', async () => {
      mock$(serve);
      const owners = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
      const decided = (await adapter.issueComments(78)).filter((c) => /Owner decision PD-5/.test(c.body) && owners.has(c.authorAssociation ?? ''));
      expect(decided.map((c) => c.id)).toEqual([2]);
    });

    test('an unknown permission word and a missing author never widen to an owner', async () => {
      mock$((m, e) => (e.includes('/collaborators/') ? { permission: 'superuser' } : [comment(1, 'x'), comment(2, null)]));
      expect((await adapter.issueComments(78)).map((c) => c.authorAssociation)).toEqual(['NONE', null]);
    });

    test('a 404 permission lookup reads as NONE', async () => {
      mock$(serve, (m, e) => (e.includes('/collaborators/boss/') ? 'gt api: HTTP 404: Not Found' : null));
      const found = await adapter.issueComments(78);
      expect(found.find((c) => c.id === 2)?.authorAssociation).toBe('NONE');
    });

    test('a failed list throws instead of answering an empty list', async () => {
      mock$(serve, () => 'gt api: HTTP 500');
      await expect(adapter.issueComments(78)).rejects.toThrow('HTTP 500');
    });

    test('a non-404 permission failure throws, so the entry stays blocked', async () => {
      mock$(serve, (m, e) => (e.includes('/collaborators/') ? 'gt api: HTTP 500: boom' : null));
      await expect(adapter.issueComments(78)).rejects.toThrow('HTTP 500');
    });

    test('the account named in front of the repo has the access the forge reports, which a transfer takes away', async () => {
      mock$((m, e) => (e.includes('/collaborators/') ? { permission: 'none' } : [comment(1, 'Owner')]));
      expect((await adapter.issueComments(78)).map((c) => c.authorAssociation)).toEqual(['NONE']);
    });

    describe('when gt may not read another author\'s permission (HTTP 403)', () => {
      const forbidden = 'gt api: Only admins can query all permissions (HTTP 403 GET /api/v1/x)';
      const denied = (teams: string | null) => (_m: string, endpoint: string) => (endpoint.includes('/collaborators/') ? forbidden : endpoint.endsWith('/teams') ? teams : null);
      const answers = (_m: string, endpoint: string) => (endpoint.endsWith('/assignees') ? [{ login: 'owner' }, { login: 'Dev' }] : endpoint.endsWith('/teams') ? [] : comments);

      test('on a user\'s repo the assignee list tells a writer from an outsider, asked once', async () => {
        mock$(answers, denied('gt api: repo is not owned by an organization (HTTP 405 GET /api/v1/x)'));
        expect((await adapter.issueComments(78)).map((c) => c.authorAssociation)).toEqual(['NONE', 'NONE', 'COLLABORATOR', 'NONE']);
        expect(permissionCalls()).toHaveLength(1);
        expect(apiCalls.filter((c) => c.endpoint.endsWith('/assignees'))).toHaveLength(1);
      });

      test('the account that owns the repo is its owner while it is on the assignee list', async () => {
        const notAnOrganization = denied('gt api: repo is not owned by an organization (HTTP 405 GET /api/v1/x)');
        mock$((m, e) => (e.endsWith('/assignees') ? answers(m, e) : [comment(1, 'Owner')]), notAnOrganization);
        expect((await adapter.issueComments(78)).map((c) => c.authorAssociation)).toEqual(['OWNER']);
        mock$((_m, e) => (e.endsWith('/assignees') ? [{ login: 'new-owner' }] : [comment(1, 'Owner')]), notAnOrganization);
        expect((await adapter.issueComments(78)).map((c) => c.authorAssociation)).toEqual(['NONE']);
      });

      test('on an organization\'s repo, whose assignees may be read-only members, it throws and says what is missing', async () => {
        mock$(answers, denied(null));
        await expect(adapter.issueComments(78)).rejects.toThrow('needs admin access');
        expect(apiCalls.some((c) => c.endpoint.endsWith('/assignees'))).toBe(false);
      });

      test('there, a thread without a wanted comment is read without asking for anybody\'s access', async () => {
        mock$(answers, denied(null));
        expect(await adapter.issueComments(78, (body) => body.includes('<!-- claim:'))).toEqual([]);
        expect(apiCalls.every((c) => c.endpoint.includes('/issues/78/comments?'))).toBe(true);
        await expect(adapter.issueComments(78, (body) => body.startsWith('Owner decision'))).rejects.toThrow('needs admin access');
      });

      test('there, with unknownAccess the association is null, asked once, and another failure still throws', async () => {
        mock$(answers, denied(null));
        expect((await adapter.issueComments(78, undefined, true)).map((c) => c.authorAssociation)).toEqual([null, null, null, null]);
        expect(permissionCalls()).toHaveLength(1);
        expect(apiCalls.filter((c) => c.endpoint.endsWith('/teams'))).toHaveLength(1);
        mock$(answers, denied('gt api: HTTP 500'));
        await expect(adapter.issueComments(78, undefined, true)).rejects.toThrow('HTTP 500');
      });

      test('on a user\'s repo unknownAccess changes nothing: the assignee list still tells a writer from an outsider', async () => {
        mock$(answers, denied('gt api: repo is not owned by an organization (HTTP 405 GET /api/v1/x)'));
        expect((await adapter.issueComments(78, undefined, true)).map((c) => c.authorAssociation)).toEqual(['NONE', 'NONE', 'COLLABORATOR', 'NONE']);
      });

      test('an unreadable owner kind throws', async () => {
        mock$(answers, denied('gt api: HTTP 500'));
        await expect(adapter.issueComments(78)).rejects.toThrow('HTTP 500');
      });
    });

    test('upsertStateComment lists through the raw call and makes no permission lookup', async () => {
      mock$((m, e) => (m === 'GET' ? [comment(7, 'boss', '<!-- blackhole:state wave=1 -->')] : {}));
      expect(await adapter.upsertStateComment(7, '<!-- blackhole:state ', 'x\n<!-- blackhole:state wave=2 -->')).toBe('updated');
      expect(permissionCalls()).toEqual([]);
    });

    test('pages until X-Total-Count comments are read, even when the server caps pages below the requested limit', async () => {
      const pageOf = (endpoint: string) => Number(/page=(\d+)/.exec(endpoint)?.[1]);
      const spy = gtApi((_m, endpoint) => {
        const who = /collaborators\/([^/]+)\/permission/.exec(endpoint)?.[1];
        if (who) return { stdout: { permission: permissions[who] } };
        const page = pageOf(endpoint);
        return {
          stdout: page === 1 ? [comment(1, 'guest', 'first'), comment(2, 'dev', 'second')] : page === 2 ? [comment(3, 'boss', 'third')] : [],
          stderr: 'X-Total-Count: 3\n',
        };
      });
      try {
        expect(await adapter.issueComments(78)).toEqual([
          { id: 1, body: 'first', createdAt: '2026-11-11T00:00:00Z', authorAssociation: 'NONE', authorLogin: 'guest' },
          { id: 2, body: 'second', createdAt: '2026-11-12T00:00:00Z', authorAssociation: 'COLLABORATOR', authorLogin: 'dev' },
          { id: 3, body: 'third', createdAt: '2026-11-13T00:00:00Z', authorAssociation: 'OWNER', authorLogin: 'boss' },
        ]);
        expect(spy.mock.calls.filter((c) => String(c[1]).includes('/comments'))).toEqual([
          ['GET', 'repos/owner/repo/issues/78/comments?page=1&limit=50'],
          ['GET', 'repos/owner/repo/issues/78/comments?page=2&limit=50'],
        ]);
      } finally {
        spy.mockRestore();
      }
    });

    test('walks past a server-capped short page until an empty page when no X-Total-Count header is sent', async () => {
      const pageOf = (endpoint: string) => Number(/page=(\d+)/.exec(endpoint)?.[1]);
      const spy = gtApi((_m, endpoint) => {
        const who = /collaborators\/([^/]+)\/permission/.exec(endpoint)?.[1];
        if (who) return { stdout: { permission: permissions[who] } };
        const page = pageOf(endpoint);
        return {
          stdout: page === 1 ? [comment(1, 'guest', 'first'), comment(2, 'dev', 'second')] : page === 2 ? [comment(3, 'boss', 'third')] : [],
        };
      });
      try {
        expect((await adapter.issueComments(78)).map((c) => c.id)).toEqual([1, 2, 3]);
        expect(spy.mock.calls.filter((c) => String(c[1]).includes('/comments'))).toHaveLength(3);
      } finally {
        spy.mockRestore();
      }
    });

    test('fails when a comment page comes back empty before X-Total-Count', async () => {
      const pageOf = (endpoint: string) => Number(/page=(\d+)/.exec(endpoint)?.[1]);
      const spy = gtApi((_m, endpoint) => ({
        stdout: pageOf(endpoint) === 1 ? [comment(1, 'guest', 'first'), comment(2, 'dev', 'second')] : [],
        stderr: 'X-Total-Count: 5\n',
      }));
      try {
        await expect(adapter.issueComments(78)).rejects.toThrow(/total/);
      } finally {
        spy.mockRestore();
      }
    });

    test('upsertStateComment finds an existing state comment on page 2 and PATCHes it instead of posting a duplicate', async () => {
      const pageOf = (endpoint: string) => Number(/page=(\d+)/.exec(endpoint)?.[1]);
      const spy = gtApi((method, endpoint) => {
        if (method === 'GET' && endpoint.includes('/issues/78/comments')) {
          const page = pageOf(endpoint);
          return {
            stdout:
              page === 1
                ? [comment(1, 'guest', 'chat 1'), comment(2, 'dev', 'chat 2')]
                : page === 2
                  ? [comment(303, 'boss', '<!-- blackhole:state wave=1 -->')]
                  : [],
            stderr: 'X-Total-Count: 3\n',
          };
        }
        return { stdout: {} };
      });
      try {
        expect(await adapter.upsertStateComment(78, '<!-- blackhole:state ', 'next\n<!-- blackhole:state wave=2 -->')).toBe('updated');
        expect(spy.mock.calls).toEqual([
          ['GET', 'repos/owner/repo/issues/78/comments?page=1&limit=50'],
          ['GET', 'repos/owner/repo/issues/78/comments?page=2&limit=50'],
          ['PATCH', 'repos/owner/repo/issues/comments/303', { body: 'next\n<!-- blackhole:state wave=2 -->' }],
        ]);
      } finally {
        spy.mockRestore();
      }
    });

    test('throws at the page cap when comment pages never end', async () => {
      const spy = gtApi(() => ({ stdout: [comment(1, 'boss', 'chat')], stderr: 'X-Total-Count: 10000\n' }));
      try {
        await expect(adapter.issueComments(78)).rejects.toThrow(/issue #78 comment list passed 100 pages/);
        expect(spy.mock.calls).toHaveLength(100);
      } finally {
        spy.mockRestore();
      }
    });
  });
});

describe('createForgeAdapter gitea', () => {
  test('selects gitea backend', async () => {
    const { createForgeAdapter } = await import('./index.ts');
    const adapter = createForgeAdapter({ repo: 'host/o/r', forge: 'gitea' });
    expect(adapter.forge).toBe('gitea');
  });
});

/** The fake stores every POSTed label, duplicates included (see `listLabels`), and pages its listing like the real endpoint. */
describe('GiteaForgeAdapter label dedup against a server that accepts duplicate names', () => {
  let active: { mockRestore(): void } | undefined;
  afterEach(() => active?.mockRestore());
  /** `carried` holds the label ids issue 7 already carries, which may be any copy of a duplicated name. */
  const fakeGitea = (seed: Array<{ id: number; name: string }>, carried: number[] = []) => {
    const labels = [...seed];
    let next = Math.max(0, ...seed.map((l) => l.id)) + 1;
    const attached: number[][] = [];
    const onIssue = new Set(carried);
    const issueLabelNames = () => [...onIssue].map((id) => labels.find((l) => l.id === id)?.name);
    const spy = gtApi((method, endpoint, body) => {
      if (method === 'GET' && endpoint.startsWith('repos/owner/repo/labels?')) {
        const page = Number(/page=(\d+)/.exec(endpoint)?.[1]);
        return { stdout: labels.slice((page - 1) * 50, page * 50), stderr: `X-Total-Count: ${labels.length}\n` };
      }
      if (method === 'POST' && endpoint === 'repos/owner/repo/labels') {
        const created = { id: next++, name: (body as { name: string }).name };
        labels.push(created);
        return { stdout: created };
      }
      if (method === 'POST' && /^repos\/owner\/repo\/issues\/\d+\/labels$/.test(endpoint)) {
        const ids = (body as { labels: number[] }).labels;
        attached.push(ids);
        if (endpoint.includes('/issues/7/')) ids.forEach((id) => onIssue.add(id));
        return { stdout: [] };
      }
      const detached = /^repos\/owner\/repo\/issues\/7\/labels\/(\d+)$/.exec(endpoint);
      if (method === 'DELETE' && detached) {
        onIssue.delete(Number(detached[1]));
        return { stdout: null };
      }
      if (endpoint.includes('/pulls')) return { stdout: [] };
      if (endpoint === 'user') return { stdout: { login: 'me' } };
      if (method === 'GET' && endpoint === 'repos/owner/repo/issues/7') {
        const carriedRows = [...onIssue].map((id) => labels.find((l) => l.id === id)).filter(Boolean);
        return { stdout: apiRow(7, { labels: carriedRows, assignees: [{ login: 'me' }], updated_at: new Date().toISOString() }) };
      }
      return { stdout: {} };
    });
    const creates = () => spy.mock.calls.filter((c) => c[0] === 'POST' && c[1] === 'repos/owner/repo/labels');
    const listings = () => spy.mock.calls.filter((c) => c[0] === 'GET' && String(c[1]).startsWith('repos/owner/repo/labels?'));
    active = spy;
    return { labels, attached, spy, creates, listings, issueLabelNames };
  };
  const adapter = new GiteaForgeAdapter('host/owner/repo');

  test('labelAdd of an existing label never POSTs a create, however often it runs', async () => {
    const gitea = fakeGitea([{ id: 3, name: 'kind/bug' }]);
    for (let i = 0; i < 3; i++) await adapter.labelAdd({ type: 'issue', number: 7 }, ['kind/bug']);
    expect(gitea.creates()).toEqual([]);
    expect(gitea.labels).toHaveLength(1);
    expect(gitea.attached).toEqual([[3], [3], [3]]);
  });

  test('labelAdd of a missing label creates it once, then reuses it on the next call', async () => {
    const gitea = fakeGitea([{ id: 3, name: 'kind/bug' }]);
    await adapter.labelAdd({ type: 'issue', number: 7 }, ['pareto:P4']);
    await adapter.labelAdd({ type: 'issue', number: 8 }, ['pareto:P4']);
    expect(gitea.creates()).toHaveLength(1);
    expect(gitea.labels.filter((l) => l.name === 'pareto:P4')).toHaveLength(1);
    expect(gitea.attached).toEqual([[4], [4]]);
  });

  test('one labelAdd call reads the label listing once for every label it ensures and resolves', async () => {
    const gitea = fakeGitea([{ id: 3, name: 'kind/bug' }]);
    await adapter.labelAdd({ type: 'issue', number: 7 }, ['kind/bug', 'new-a', 'new-b']);
    expect(gitea.listings()).toHaveLength(1);
    expect(gitea.attached).toEqual([[3, 4, 5]]);
  });

  test('an already duplicated name resolves to its lowest id, across listing pages, and is not created again', async () => {
    const filler = Array.from({ length: 60 }, (_, i) => ({ id: 100 + i, name: `f${i}` }));
    const gitea = fakeGitea([{ id: 40, name: 'pareto:P4' }, ...filler, { id: 7, name: 'pareto:P4' }, { id: 19, name: 'pareto:P4' }]);
    await adapter.labelAdd({ type: 'issue', number: 7 }, ['pareto:P4']);
    await adapter.issueCreate({ title: 't', body: 'b', labels: ['pareto:P4'] });
    expect(gitea.creates()).toEqual([]);
    expect(gitea.attached).toEqual([[7]]);
    expect(gitea.listings()).toHaveLength(4);
    expect(gitea.spy.mock.calls.find((c) => c[0] === 'POST' && c[1] === 'repos/owner/repo/issues')?.[2]).toMatchObject({ labels: [7] });
  });

  test('labelRemove detaches every copy of a duplicated name the issue carries, not just the lowest id', async () => {
    const gitea = fakeGitea([{ id: 5, name: 'kind/ci' }, { id: 12, name: 'kind/ci' }, { id: 40, name: 'kind/ci' }, { id: 6, name: 'keep' }], [12, 40, 6]);
    await adapter.labelRemove({ type: 'issue', number: 7 }, ['kind/ci']);
    expect(gitea.issueLabelNames()).toEqual(['keep']);
    expect(gitea.spy.mock.calls.filter((c) => c[0] === 'DELETE').map((c) => c[1])).toEqual([
      'repos/owner/repo/issues/7/labels/12',
      'repos/owner/repo/issues/7/labels/40',
    ]);
  });

  test('labelRemove refuses a carried label row without an id instead of reporting a silent success', async () => {
    const spy = gtApi((method) => ({ stdout: method === 'GET' ? apiRow(7, { labels: [{ name: 'kind/ci' }] }) : null }));
    active = spy;
    await expect(adapter.labelRemove({ type: 'issue', number: 7 }, ['kind/ci'])).rejects.toThrow(/kind\/ci.*no id/);
  });

  test('labelRemove of a name the issue does not carry deletes nothing', async () => {
    const gitea = fakeGitea([{ id: 5, name: 'kind/ci' }], []);
    await adapter.labelRemove({ type: 'issue', number: 7 }, ['kind/ci', 'never-created']);
    expect(gitea.spy.mock.calls.some((c) => c[0] === 'DELETE')).toBe(false);
  });

  test('setPhase swaps away an old phase carried under a non-lowest copy', async () => {
    const gitea = fakeGitea([{ id: 3, name: 'phase:handle' }, { id: 9, name: 'phase:handle' }, { id: 4, name: 'phase:plan' }], [9]);
    expect((await adapter.setPhase({ type: 'issue', number: 7 }, 'plan')).verdict).toBe('UPDATED');
    expect(gitea.issueLabelNames()).toEqual(['phase:plan']);
  });

  test('release removes an in-progress label carried under a non-lowest copy', async () => {
    const gitea = fakeGitea([{ id: 1, name: 'in-progress:acct-a' }, { id: 8, name: 'in-progress:acct-a' }], [8]);
    expect((await adapter.release(7, 'acct-a')).verdict).toBe('RELEASED');
    expect(gitea.issueLabelNames()).toEqual([]);
  });

  test('setPhase and claim reuse an existing label instead of creating a duplicate', async () => {
    const gitea = fakeGitea([
      { id: 11, name: 'phase:plan' },
      { id: 2, name: 'phase:plan' },
      { id: 1, name: 'in-progress:acct-a' },
    ]);
    expect((await adapter.setPhase({ type: 'issue', number: 7 }, 'plan')).verdict).toBe('UPDATED');
    expect((await adapter.claim(7, 'acct-a', 'me')).verdict).toBe('CLAIMED');
    expect(gitea.creates()).toEqual([]);
    expect(gitea.attached).toEqual([[2], [1]]);
  });

  test('setPhase creates a missing phase label with its spec colour, once', async () => {
    const gitea = fakeGitea([]);
    await adapter.setPhase({ type: 'issue', number: 7 }, 'plan');
    expect(gitea.creates().map((c) => c[2])).toEqual([{ name: 'phase:plan', color: '#C8B2F7', description: expect.any(String) }]);
    expect(gitea.attached).toEqual([[1]]);
  });

  test('concurrent prView and prChecks calls overlap via runGtApiJsonAsync instead of serializing', async () => {
    const waiters: Array<() => void> = [];
    let onEnter: (() => void) | null = null;
    let active = 0;
    let peak = 0;
    const spy = spyOn(gtCli, 'runGtApiJsonAsync').mockImplementation((async (_m: string, endpoint: string) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        onEnter?.();
      });
      active--;
      const prMatch = /pulls\/(\d+)$/.exec(endpoint);
      if (prMatch) {
        const n = Number(prMatch[1]);
        return { data: { number: n, title: `t${n}`, body: '', state: 'open', mergeable: true, labels: [], head: { ref: 'b', sha: `sha${n}` }, base: { ref: 'main' } }, headers: '' };
      }
      return { data: { state: 'success', total_count: 0, statuses: [] }, headers: '' };
    }) as never);
    const waitForWave = (count: number): Promise<void> =>
      waiters.length >= count
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            onEnter = () => {
              if (waiters.length >= count) {
                onEnter = null;
                resolve();
              }
            };
          });
    const flushWave = () => {
      const batch = waiters.splice(0, waiters.length);
      for (const release of batch) release();
    };
    try {
      const a = new GiteaForgeAdapter('host/owner/repo');
      const viewsPending = Promise.all([a.prView(1), a.prView(2), a.prView(3)]);
      await waitForWave(3);
      expect(peak).toBe(3);
      flushWave();
      const prs = await viewsPending;
      expect(prs.map((p) => p.number)).toEqual([1, 2, 3]);

      peak = 0;
      const checksPending = Promise.all([a.prChecks(1), a.prChecks(2), a.prChecks(3)]);
      await waitForWave(3);
      expect(peak).toBe(3);
      flushWave();
      peak = 0;
      await waitForWave(3);
      expect(peak).toBe(3);
      flushWave();
      expect(await checksPending).toEqual([[], [], []]);
    } finally {
      onEnter = null;
      flushWave();
      spy.mockRestore();
    }
  });
});
