import { describe, expect, spyOn, test, afterEach } from 'bun:test';
import * as glabCli from './glab-cli.ts';
import { GitLabForgeAdapter } from './gitlab.ts';
import { ciOf } from '../campaign-status/pr-signals.ts';
import type { ForgeCheck } from './types.ts';

// GitLab answers at most 100 rows for any page size, as its API does.
const servedPage = <T>(rows: T[], perPage: number, page: number): T[] => {
  const size = Math.min(perPage, 100);
  return rows.slice((page - 1) * size, page * size);
};
const flagOf = (args: string[], flag: string, fallback: number): number =>
  args.includes(flag) ? Number(args[args.indexOf(flag) + 1]) : fallback;
const numbered = (count: number) => Array.from({ length: count }, (_, i) => ({ iid: i + 1, title: `row ${i + 1}` }));

describe('GitLab lists longer than one page', () => {
  let spy: { mockRestore: () => void };
  afterEach(() => spy.mockRestore());

  const serveLists = (rowsFor: (args: string[]) => unknown[]) => {
    spy = spyOn(glabCli, 'runGlabJson').mockImplementation(((args: string[]) =>
      servedPage(rowsFor(args), flagOf(args, '--per-page', 30), flagOf(args, '--page', 1))) as typeof glabCli.runGlabJson);
  };
  const serveApi = (rows: unknown[]) => {
    spy = spyOn(glabCli, 'runGlabText').mockImplementation((args: string[]) => {
      const url = new URL(args[1]!, 'https://gitlab.invalid');
      if (/\/members\//.test(url.pathname)) return '{"access_level":30}';
      return JSON.stringify(servedPage(rows, Number(url.searchParams.get('per_page') ?? 20), Number(url.searchParams.get('page') ?? 1)));
    });
  };

  test.each([
    [250, 200, 200],
    [250, 1000, 250],
    [250, 250, 250],
    [250, 40, 40],
  ])('issueList over %i issues with limit %i returns %i', async (total, limit, expected) => {
    serveLists(() => numbered(total));
    const issues = await new GitLabForgeAdapter('group/project').issueList({ limit });
    expect(issues.map((i) => i.number)).toEqual(numbered(expected).map((r) => r.iid));
  });

  test.each([
    ['all', ['--all']],
    ['open', []],
    ['closed', ['--closed']],
    [undefined, []],
  ] as const)('issueList asks glab for the issues in state %s with %j', async (state, flags) => {
    let asked: string[] = [];
    serveLists((args) => {
      asked = args.filter((arg) => ['--all', '--opened', '--closed'].includes(arg));
      return [];
    });
    await new GitLabForgeAdapter('group/project').issueList({ state });
    expect(asked).toEqual([...flags]);
  });

  test.each([
    ['all', ['--all']],
    ['open', []],
    [undefined, []],
  ] as const)('prList asks glab for the merge requests in state %s with %j', async (state, flags) => {
    let asked: string[] = [];
    serveLists((args) => {
      asked = args.filter((arg) => ['--all', '--opened', '--closed', '--merged'].includes(arg));
      return [];
    });
    await new GitLabForgeAdapter('group/project').prList({ state });
    expect(asked).toEqual([...flags]);
  });

  test('prList reads merged and closed requests past their first page', async () => {
    serveLists((args) => numbered(args.includes('--merged') ? 130 : 110));
    expect(await new GitLabForgeAdapter('group/project').prList({ state: 'closed', limit: 400 })).toHaveLength(240);
  });

  test('closedPrsOf reads the merged and the closed requests of each branch, not the whole history', async () => {
    const asked: string[] = [];
    serveLists((args) => {
      asked.push([args[args.indexOf('--source-branch') + 1], ...args.filter((arg) => arg === '--merged' || arg === '--closed')].join(' '));
      return [];
    });
    expect(await new GitLabForgeAdapter('group/project').closedPrsOf(['b/issue-1', 'b/issue-2'])).toEqual({ prs: [], truncated: false });
    expect(asked).toEqual(['b/issue-1 --merged', 'b/issue-1 --closed', 'b/issue-2 --merged', 'b/issue-2 --closed']);
  });

  test.each(['issue', 'pr'] as const)('%s comments include the ones after the first hundred', async (type) => {
    serveApi(Array.from({ length: 103 }, (_, i) => ({ id: i + 1, body: `note ${i + 1}`, system: false, author: { id: 5 } })));
    const adapter = new GitLabForgeAdapter('group/project');
    const comments = type === 'issue' ? await adapter.issueComments(3) : await adapter.prComments(3);
    expect(comments).toHaveLength(103);
  });

  test('dependencies include the blockers after the first page', async () => {
    serveApi(Array.from({ length: 101 }, (_, i) => ({ id: i + 1, blocking_merge_request: { iid: i + 1 } })));
    const view = spyOn(glabCli, 'runGlabJson').mockReturnValue({ iid: 9, title: 'mr', description: '' });
    try {
      const { blockedBy } = await new GitLabForgeAdapter('group/project').getDependencies({ issue: null, pr: 9 });
      expect(blockedBy).toHaveLength(101);
    } finally {
      view.mockRestore();
    }
  });
});

describe('GitLabForgeAdapter', () => {
  let runGlabJsonSpy: ReturnType<typeof spyOn<typeof glabCli, 'runGlabJson'>>;

  afterEach(() => {
    runGlabJsonSpy?.mockRestore();
  });

  test('issueList normalizes glab issue rows', async () => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue([
      {
        iid: 12,
        title: 'GitLab issue',
        description: 'body',
        labels: ['bug'],
        state: 'opened',
      },
    ]);
    const adapter = new GitLabForgeAdapter('group/project');
    const issues = await adapter.issueList();
    expect(issues[0].number).toBe(12);
    expect(issues[0].labels).toEqual([{ name: 'bug' }]);
    expect(issues[0].state).toBe('OPEN');
  });

  test('prList maps merge requests to ForgePr', async () => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue([
      {
        iid: 4,
        title: 'mr',
        description: '',
        source_branch: 'feature',
        state: 'opened',
        merged_at: null,
        draft: true,
      },
    ]);
    const adapter = new GitLabForgeAdapter('group/project');
    const prs = await adapter.prList();
    expect(prs[0].number).toBe(4);
    expect(prs[0].draft).toBe(true);
    expect(prs[0].headRefName).toBe('feature');
    expect(prs[0].headRepoIsFork).toBeUndefined();
  });

  test.each([[7, false], [8, true], [null, true]])('a merge request from project %p into project 7: fork %p', async (source, fork) => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue([
      { iid: 4, title: 'mr', source_branch: 'f', state: 'opened', source_project_id: source, target_project_id: 7 },
    ]);
    expect((await new GitLabForgeAdapter('group/project').prList())[0].headRepoIsFork).toBe(fork);
  });

  test('prList states who opened a merge request, and leaves out an author the forge does not name', async () => {
    const row = { title: 'mr', source_branch: 'f', state: 'opened' };
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue([{ ...row, iid: 4, author: { id: 3, username: 'someone' } }, { ...row, iid: 5, author: null }]);
    expect((await new GitLabForgeAdapter('group/project').prList()).map((p) => p.author)).toEqual([{ login: 'someone', id: 3 }, undefined]);
  });

  // Issue #864: `prChecks` used to swallow any `glab ci status` failure into `[]` —
  // indistinguishable from "no pipeline configured". A caller reading an empty array as "nothing
  // failing" would let a merge proceed on a CI read it never actually got.
  test('prChecks propagates a glab CLI failure instead of returning an empty check list', async () => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockImplementation(() => {
      throw new Error('glab: connection refused');
    });
    const adapter = new GitLabForgeAdapter('group/project');
    await expect(adapter.prChecks(9)).rejects.toThrow('glab: connection refused');
  });

  // Issue #868: `prChecks` collapsed an entire pipeline into one synthetic `{ name: 'pipeline' }`
  // row via `glab ci status`, however many jobs actually ran — violating the `ForgeAdapter`
  // contract's per-check shape that `gitea.ts`/`github.ts` both honor (V-SOLID-03). The fix reads
  // GitLab's public REST API directly (`glab api ...`) for the MR's latest pipeline, then that
  // pipeline's jobs, and maps each job to its own `ForgeCheck`.
  const HEAD = 'b'.repeat(40);
  const OLD = 'a'.repeat(40);
  type Pipeline = { id: number; sha: string; ref?: string; status?: string };
  type Job = { name: string; status: string; allow_failure?: boolean };
  /** Answers the reads of `prChecks` for merge request 9; a pipeline whose jobs are not given throws. */
  const mrApi = (script: { sha?: string; pipelines: Pipeline[] | ((page: number) => Pipeline[]); jobs?: Record<number, (page: number) => Job[]>; parents?: Record<string, string[]> }) => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockImplementation((args: string[]) => {
      const endpoint = (args[1] ?? '').replace('projects/group%2Fproject/', '');
      if (endpoint === 'merge_requests/9') return { iid: 9, title: 'mr', ...('sha' in script ? { sha: script.sha } : { sha: HEAD }) };
      const listPage = /^merge_requests\/9\/pipelines\?per_page=100&page=(\d+)$/.exec(endpoint)?.[1];
      if (listPage) return typeof script.pipelines === 'function' ? script.pipelines(Number(listPage)) : script.pipelines;
      const commit = /^repository\/commits\/(\w+)$/.exec(endpoint)?.[1];
      if (commit && script.parents?.[commit]) return { id: commit, parent_ids: script.parents[commit] };
      const [, id, page] = /^pipelines\/(\d+)\/jobs\?per_page=100&page=(\d+)$/.exec(endpoint) ?? [];
      const jobs = script.jobs?.[Number(id)];
      if (jobs) return jobs(Number(page));
      throw new Error('unexpected glab api call: ' + args.join(' '));
    });
    return new GitLabForgeAdapter('group/project').prChecks(9);
  };
  const passed = (name: string) => () => [{ name, status: 'success' }];
  const NOT_STARTED = [{ name: 'pipeline for the head commit', status: 'QUEUED', conclusion: null }];

  test('prChecks returns one ForgeCheck per GitLab pipeline job', async () => {
    const jobs = () => [{ name: 'lint', status: 'success' }, { name: 'test', status: 'failed' }];
    expect(await mrApi({ pipelines: [{ id: 55, sha: HEAD }], jobs: { 55: jobs } })).toEqual([
      { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' },
    ]);
  });

  test('prChecks picks the pipeline with the highest id, not array order', async () => {
    const pipelines = [{ id: 55, sha: HEAD }, { id: 90, sha: HEAD }];
    expect(await mrApi({ pipelines, jobs: { 90: () => [{ name: 'build', status: 'running' }] } })).toEqual([{ name: 'build', status: 'IN_PROGRESS', conclusion: null }]);
  });

  describe('the pipeline of the head commit', () => {
    test('one of an earlier commit is not read: the head waits for its own', async () => {
      expect(await mrApi({ pipelines: [{ id: 55, sha: OLD }], jobs: { 55: passed('build') } })).toEqual(NOT_STARTED as ForgeCheck[]);
    });

    test('the head commit wins over a newer pipeline of another commit', async () => {
      const pipelines = [{ id: 90, sha: OLD }, { id: 55, sha: HEAD }];
      expect(await mrApi({ pipelines, jobs: { 55: passed('build'), 90: passed('other') } })).toEqual([{ name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' }]);
    });

    // A merged-results pipeline runs on a merge commit GitLab makes of the target branch and the head.
    const MERGE = 'c'.repeat(40);
    test.each(['merge', 'train'])('a merged-results pipeline (%s) counts when its merge commit holds the head', async (kind) => {
      const pipelines = [{ id: 90, sha: MERGE, ref: `refs/merge-requests/9/${kind}` }, { id: 55, sha: HEAD, ref: 'refs/merge-requests/9/head' }];
      expect(await mrApi({ pipelines, jobs: { 90: passed('merged'), 55: passed('detached') }, parents: { [MERGE]: ['d'.repeat(40), HEAD] } })).toEqual([
        { name: 'merged', status: 'COMPLETED', conclusion: 'SUCCESS' },
      ]);
    });

    test('a merged-results pipeline of an earlier head does not', async () => {
      const pipelines = [{ id: 90, sha: MERGE, ref: 'refs/merge-requests/9/merge' }];
      expect(await mrApi({ pipelines, jobs: { 90: passed('merged') }, parents: { [MERGE]: ['d'.repeat(40), OLD] } })).toEqual(NOT_STARTED as ForgeCheck[]);
    });

    // GitLab judges the merge by the newest merge request pipeline, and by a branch pipeline only when there is no other.
    describe('a branch pipeline and a merge request pipeline of the same head', () => {
      const parents = { [MERGE]: ['d'.repeat(40), HEAD] };
      const branch = (id: number) => ({ id, sha: HEAD, ref: 'feature' });
      const mr = (id: number, kind = 'merge') => ({ id, sha: kind === 'head' ? HEAD : MERGE, ref: `refs/merge-requests/9/${kind}` });
      const ended = (name: string, status: string) => () => [{ name, status }];

      test.each([
        ['canceled', 'merge', 90],
        ['failed', 'merge', 90],
        ['failed', 'head', 90],
        ['failed', 'merge', 40],
      ])('a %s branch one does not hold a passing one (%s, id %i)', async (status, kind, id) => {
        const checks = await mrApi({ pipelines: [mr(id, kind), branch(55)], jobs: { [id]: passed('merged'), 55: ended('unit', status) }, parents });
        expect(checks).toEqual([{ name: 'merged', status: 'COMPLETED', conclusion: 'SUCCESS' }]);
        expect(ciOf(checks).ci).toBe('green');
      });

      test.each(['merge', 'head', 'train'])('a failed one (%s) is not hidden by a newer passing branch one', async (kind) => {
        const checks = await mrApi({ pipelines: [branch(95), mr(90, kind)], jobs: { 95: passed('unit'), 90: ended('merged', 'failed') }, parents });
        expect(checks).toEqual([{ name: 'merged', status: 'COMPLETED', conclusion: 'FAILURE' }]);
      });

      test('the newest merge request one counts, whatever its ref', async () => {
        const pipelines = [branch(99), mr(98), mr(97, 'head')];
        expect(await mrApi({ pipelines, jobs: { 98: passed('merged') }, parents })).toEqual([{ name: 'merged', status: 'COMPLETED', conclusion: 'SUCCESS' }]);
      });

      test('a branch one counts when the merge request one is of an earlier head', async () => {
        const stale = { [MERGE]: ['d'.repeat(40), OLD] };
        expect(await mrApi({ pipelines: [mr(90), branch(55)], jobs: { 55: ended('unit', 'failed') }, parents: stale })).toEqual([
          { name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE' },
        ]);
      });
    });

    test('is found past the first page of the list', async () => {
      const older = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, sha: OLD }));
      const pipelines = (page: number) => (page === 1 ? older : page === 2 ? [{ id: 500, sha: HEAD }] : []);
      expect(await mrApi({ pipelines, jobs: { 500: passed('build') } })).toEqual([{ name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' }]);
    });

    // A squashing, rebasing or fast-forwarding train makes a commit whose parents do not hold the head.
    describe('a merge train whose commit does not hold the head', () => {
      const TRAIN = 'e'.repeat(40);
      const parents = { [TRAIN]: ['d'.repeat(40), 'f'.repeat(40)], [MERGE]: ['d'.repeat(40), HEAD] };
      const train = { id: 90, sha: TRAIN, ref: 'refs/merge-requests/9/train' };
      const jobs = { 90: () => [{ name: 'train', status: 'failed' }], 80: passed('merged'), 95: passed('merged') };

      test('counts when an older pipeline is the head\'s: no push came between them', async () => {
        const pipelines = [train, { id: 80, sha: MERGE, ref: 'refs/merge-requests/9/merge' }];
        expect(await mrApi({ pipelines, jobs, parents })).toEqual([{ name: 'train', status: 'COMPLETED', conclusion: 'FAILURE' }]);
      });

      test('does not when the head\'s own pipeline is newer', async () => {
        const pipelines = [train, { id: 95, sha: MERGE, ref: 'refs/merge-requests/9/merge' }];
        expect(await mrApi({ pipelines, jobs, parents })).toEqual([{ name: 'merged', status: 'COMPLETED', conclusion: 'SUCCESS' }]);
      });

      test('counts when an older branch pipeline is the head\'s', async () => {
        const pipelines = [train, { id: 80, sha: HEAD, ref: 'feature' }];
        expect(await mrApi({ pipelines, jobs, parents })).toEqual([{ name: 'train', status: 'COMPLETED', conclusion: 'FAILURE' }]);
      });

      // A push of a newer commit, its passed train, then a force push back to this head.
      test.each(['feature', 'refs/merge-requests/9/head'])('does not when it passed: the head\'s own failed one (%s) shows', async (ref) => {
        const pipelines = [{ ...train, status: 'success' }, { id: 80, sha: HEAD, ref }];
        const checks = await mrApi({ pipelines, jobs: { 90: passed('train'), 80: () => [{ name: 'unit', status: 'failed' }] }, parents });
        expect(checks).toEqual([{ name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE' }]);
      });

      test('does not when no pipeline is the head\'s', async () => {
        const pipelines = [train, { id: 80, sha: OLD }];
        expect(await mrApi({ pipelines, jobs, parents })).toEqual(NOT_STARTED as ForgeCheck[]);
      });
    });

    test('a merge request whose head commit cannot be read throws, rather than matching nothing', async () => {
      await expect(mrApi({ sha: undefined, pipelines: [{ id: 55, sha: HEAD }] })).rejects.toThrow('head commit');
    });
  });

  // Every job status GitLab documents, plus one it does not: only a finished job may read as completed.
  test.each([
    ['created', 'QUEUED', null],
    ['pending', 'QUEUED', null],
    ['preparing', 'QUEUED', null],
    ['scheduled', 'QUEUED', null],
    ['waiting_for_resource', 'QUEUED', null],
    ['waiting_for_callback', 'IN_PROGRESS', null],
    ['running', 'IN_PROGRESS', null],
    ['canceling', 'IN_PROGRESS', null],
    ['something_new', 'IN_PROGRESS', null],
    ['success', 'COMPLETED', 'SUCCESS'],
    ['failed', 'COMPLETED', 'FAILURE'],
    ['canceled', 'COMPLETED', 'CANCELLED'],
    ['skipped', 'COMPLETED', 'SKIPPED'],
    ['manual', 'QUEUED', null],
  ] as const)('prChecks maps GitLab job status %s to status %s / conclusion %s', async (jobStatus, status, conclusion) => {
    expect(await mrApi({ pipelines: [{ id: 1, sha: HEAD }], jobs: { 1: () => [{ name: 'job', status: jobStatus, allow_failure: false }] } })).toEqual([{ name: 'job', status, conclusion }]);
  });

  test.each(['failed', 'canceled'])('a job allowed to fail that ended %s does not fail the merge request', async (status) => {
    expect(await mrApi({ pipelines: [{ id: 1, sha: HEAD }], jobs: { 1: () => [{ name: 'optional-lint', status, allow_failure: true }] } })).toEqual([
      { name: 'optional-lint', status: 'COMPLETED', conclusion: 'NEUTRAL' },
    ]);
  });

  test('a manual job allowed to fail is optional: it reads as skipped', async () => {
    expect(await mrApi({ pipelines: [{ id: 1, sha: HEAD }], jobs: { 1: () => [{ name: 'deploy', status: 'manual', allow_failure: true }] } })).toEqual([
      { name: 'deploy', status: 'COMPLETED', conclusion: 'SKIPPED' },
    ]);
  });

  // GitLab lists no trigger job among a pipeline's jobs, so a failed child pipeline shows in the pipeline's status alone.
  describe('a pipeline whose listed jobs all passed', () => {
    const read = (status: string, jobs = passed('lint')) => mrApi({ pipelines: [{ id: 7, sha: HEAD, status }], jobs: { 7: jobs } });
    const lint = { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' } as const;
    const name = 'pipeline 7, trigger jobs included';

    test.each([
      ['failed', 'COMPLETED', 'FAILURE', 'failing'],
      ['canceled', 'COMPLETED', 'CANCELLED', 'failing'],
      ['running', 'IN_PROGRESS', null, 'running'],
      ['pending', 'QUEUED', null, 'running'],
      ['manual', 'QUEUED', null, 'running'],
      ['something_new', 'IN_PROGRESS', null, 'running'],
    ] as const)('is not green while it is %s', async (pipeline, status, conclusion, ci) => {
      const checks = await read(pipeline);
      expect(checks).toEqual([lint, { name, status, conclusion }]);
      expect(ciOf(checks).ci).toBe(ci);
    });

    test.each(['success', 'skipped'])('stays as listed when it is %s', async (pipeline) => {
      expect(await read(pipeline)).toEqual([lint]);
    });

    test('a job that already tells the state is not doubled', async () => {
      expect(await read('failed', () => [{ name: 'lint', status: 'failed' }])).toHaveLength(1);
      expect(await read('running', () => [{ name: 'lint', status: 'created' }])).toHaveLength(1);
      expect(await read('manual', () => [{ name: 'deploy', status: 'manual' }])).toHaveLength(1);
    });

    test('one with trigger jobs only is not read as no CI', async () => {
      expect(await read('failed', () => [])).toEqual([{ name, status: 'COMPLETED', conclusion: 'FAILURE' }]);
    });
  });

  const fullPage = Array.from({ length: 100 }, (_, i) => ({ name: `job-${i}`, status: 'success' }));

  test('prChecks reports a failed job that is on the second page', async () => {
    const checks = await mrApi({ pipelines: [{ id: 1, sha: HEAD }], jobs: { 1: (page) => (page === 1 ? fullPage : [{ name: 'late', status: 'failed' }]) } });
    expect(checks).toHaveLength(101);
    expect(checks.at(-1)).toEqual({ name: 'late', status: 'COMPLETED', conclusion: 'FAILURE' });
  });

  test('prChecks throws when the job list never ends, rather than reporting part of it', async () => {
    await expect(mrApi({ pipelines: [{ id: 1, sha: HEAD }], jobs: { 1: () => fullPage } })).rejects.toThrow('pipeline 1 job list passed 50 pages');
  });

  test('prChecks returns an empty list when the MR has no pipeline yet', async () => {
    expect(await mrApi({ pipelines: [] })).toEqual([]);
  });

  test('authStatus reports the logged-in GitLab host', async () => {
    const runGlabSpy = spyOn(glabCli, 'runGlab').mockReturnValue({
      status: 0,
      stdout: 'GitLab: gitlab.com as user (glab)\n',
      stderr: '',
      error: null,
    });
    const adapter = new GitLabForgeAdapter('group/project');
    const status = await adapter.authStatus();
    expect(status).toEqual({ ok: true, forge: 'gitlab', host: 'gitlab.com' });
    runGlabSpy.mockRestore();
  });

  test('authStatus reports missing glab binary', async () => {
    const runGlabSpy = spyOn(glabCli, 'runGlab').mockReturnValue({
      status: null,
      stdout: '',
      stderr: '',
      error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
    });
    const adapter = new GitLabForgeAdapter('group/project');
    const status = await adapter.authStatus();
    expect(status.ok).toBe(false);
    expect(status.detail).toContain('not found');
    runGlabSpy.mockRestore();
  });

  test('authStatus names the timeout when glab auth status times out', async () => {
    const runGlabSpy = spyOn(glabCli, 'runGlab').mockReturnValue({
      status: null,
      stdout: '',
      stderr: '',
      error: Object.assign(new Error('spawnSync glab ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    });
    try {
      const status = await new GitLabForgeAdapter('group/project').authStatus();
      expect(status.ok).toBe(false);
      expect(status.detail).toMatch(/^glab auth status timed out after \d+ms$/);
    } finally {
      runGlabSpy.mockRestore();
    }
  });

  test('issueClose names the timeout instead of a generic failure', async () => {
    const runGlabSpy = spyOn(glabCli, 'runGlab').mockReturnValue({
      status: null,
      stdout: '',
      stderr: '',
      error: Object.assign(new Error('spawnSync glab ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    });
    try {
      await expect(new GitLabForgeAdapter('group/project').issueClose(4, 'completed')).rejects.toThrow(/^glab issue close 4 timed out after \d+ms$/);
    } finally {
      runGlabSpy.mockRestore();
    }
  });

  test('authStatus surfaces a non-zero glab auth status exit', async () => {
    const runGlabSpy = spyOn(glabCli, 'runGlab').mockReturnValue({
      status: 1,
      stdout: '',
      stderr: 'no token found',
      error: null,
    });
    const adapter = new GitLabForgeAdapter('group/project');
    const status = await adapter.authStatus();
    expect(status).toEqual({
      ok: false,
      forge: 'gitlab',
      host: null,
      detail: 'no token found',
    });
    runGlabSpy.mockRestore();
  });

  test('labelAdd pins the exact glab argv for a merge request', async () => {
    const runGlabTextSpy = spyOn(glabCli, 'runGlabText').mockReturnValue('');
    const adapter = new GitLabForgeAdapter('group/project');
    await adapter.labelAdd({ type: 'pr', number: 12 }, ['bug', 'urgent']);
    expect(runGlabTextSpy).toHaveBeenCalledWith([
      'mr',
      'update',
      '12',
      '--repo',
      'group/project',
      '--label',
      'bug,urgent',
    ]);
    runGlabTextSpy.mockRestore();
  });

  test('labelRemove pins the exact glab argv for an issue', async () => {
    const runGlabTextSpy = spyOn(glabCli, 'runGlabText').mockReturnValue('');
    const adapter = new GitLabForgeAdapter('group/project');
    await adapter.labelRemove({ type: 'issue', number: 3 }, ['wontfix']);
    expect(runGlabTextSpy).toHaveBeenCalledWith([
      'issue',
      'update',
      '3',
      '--repo',
      'group/project',
      '--unlabel',
      'wontfix',
    ]);
    runGlabTextSpy.mockRestore();
  });

  const spawnedText = (reply: unknown) => {
    const spy = spyOn(glabCli, 'runGlabText').mockReturnValue(JSON.stringify(reply));
    return { spy, call: () => spy.mock.calls[0] as [string[], { input: string }] };
  };
  const POST_JSON = ['--method', 'POST', '--header', 'Content-Type: application/json', '--input', '-'];

  test('issueCreate posts the texts unchanged and maps the created row', async () => {
    const body = '[42]\n@file "quoted" é';
    const glab = spawnedText({ iid: 21, title: '123', description: body, labels: ['bug', 'P1'], state: 'opened' });
    const issue = await new GitLabForgeAdapter('group/project').issueCreate({ title: '123', body, labels: ['bug', 'P1'] });
    expect(issue).toMatchObject({ number: 21, title: '123', body, labels: [{ name: 'bug' }, { name: 'P1' }], state: 'OPEN' });
    const [args, options] = glab.call();
    expect(args).toEqual(['api', 'projects/group%2Fproject/issues', ...POST_JSON]);
    expect(JSON.parse(options.input)).toEqual({ title: '123', description: body, labels: 'bug,P1' });
    glab.spy.mockRestore();
  });

  test('issueEdit pins the exact glab argv', async () => {
    const runGlabTextSpy = spyOn(glabCli, 'runGlabText').mockReturnValue('');
    const adapter = new GitLabForgeAdapter('group/project');
    await adapter.issueEdit(4, { title: 'Renamed', body: 'Updated body' });
    expect(runGlabTextSpy).toHaveBeenCalledWith([
      'issue',
      'update',
      '4',
      '--repo',
      'group/project',
      '--title',
      'Renamed',
      '--description',
      'Updated body',
    ]);
    runGlabTextSpy.mockRestore();
  });

  test('issueComment pins the exact glab argv', async () => {
    const runGlabTextSpy = spyOn(glabCli, 'runGlabText').mockReturnValue('');
    const adapter = new GitLabForgeAdapter('group/project');
    await adapter.issueComment(4, 'looking into it');
    expect(runGlabTextSpy).toHaveBeenCalledWith([
      'issue',
      'note',
      '4',
      '--repo',
      'group/project',
      '--message',
      'looking into it',
    ]);
    runGlabTextSpy.mockRestore();
  });

  test('prCreate posts the merge request and maps the created row', async () => {
    const glab = spawnedText({ iid: 30, title: 'Add feature', description: 'description', source_branch: 'feature-branch', state: 'opened', merged_at: null });
    const pr = await new GitLabForgeAdapter('group/project').prCreate({ title: 'Add feature', body: 'description', head: 'feature-branch', base: 'main' });
    expect(pr).toEqual({ number: 30, title: 'Add feature', body: 'description', headRefName: 'feature-branch', state: 'OPEN', mergedAt: null });
    const [args, options] = glab.call();
    expect(args).toEqual(['api', 'projects/group%2Fproject/merge_requests', ...POST_JSON]);
    expect(JSON.parse(options.input)).toEqual({ title: 'Add feature', description: 'description', source_branch: 'feature-branch', target_branch: 'main' });
    glab.spy.mockRestore();
  });

  test('prComment pins the exact glab argv', async () => {
    const runGlabTextSpy = spyOn(glabCli, 'runGlabText').mockReturnValue('');
    const adapter = new GitLabForgeAdapter('group/project');
    await adapter.prComment(30, 'LGTM');
    expect(runGlabTextSpy).toHaveBeenCalledWith([
      'mr',
      'note',
      '30',
      '--repo',
      'group/project',
      '--message',
      'LGTM',
    ]);
    runGlabTextSpy.mockRestore();
  });

  test('prView carries the label names and reads has_conflicts as mergeability', async () => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue({
      iid: 31,
      title: 'mr',
      description: '',
      source_branch: 'f',
      state: 'opened',
      labels: ['ai-review:LGTM'],
      has_conflicts: true,
    });
    expect(await new GitLabForgeAdapter('group/project').prView(31)).toMatchObject({ labels: ['ai-review:LGTM'], mergeable: false });
  });

  test.each<[string, boolean | null]>([
    ['can_be_merged', true],
    ['cannot_be_merged', false],
    ['unchecked', null],
    ['checking', null],
    ['cannot_be_merged_recheck', null],
    ['a_status_of_a_later_gitlab', null],
  ])('prView reads the merge request from the API, where merge_status %s is mergeable %p', async (merge_status, mergeable) => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue({ iid: 33, title: 'mr', source_branch: 'f', state: 'opened', has_conflicts: false, merge_status });
    expect((await new GitLabForgeAdapter('group/project').prView(33)).mergeable).toBe(mergeable);
    expect(runGlabJsonSpy.mock.calls).toEqual([[['api', 'projects/group%2Fproject/merge_requests/33']]]);
  });

  test('a listed merge request is unmergeable only with conflicts: without them GitLab may not have checked it yet', async () => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue([
      { iid: 1, title: 'a', source_branch: 'a', state: 'opened', has_conflicts: true },
      { iid: 2, title: 'b', source_branch: 'b', state: 'opened', has_conflicts: false },
    ]);
    expect((await new GitLabForgeAdapter('group/project').prList({ state: 'open' })).map((p) => p.mergeable)).toEqual([false, undefined]);
  });

  test('prView reports no size facts: a GitLab merge request row carries no line counts', async () => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue({ iid: 32, title: 'mr', description: '', source_branch: 'f', state: 'merged', changes_count: '4' });
    const pr = await new GitLabForgeAdapter('group/project').prView(32);
    expect([pr.additions, pr.deletions, pr.changedFiles]).toEqual([undefined, undefined, undefined]);
  });

  test('prList of every state passes --all, so merged merge requests are listed', async () => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue([
      { iid: 5, title: 'done', description: '', source_branch: 'f', state: 'merged', merged_at: '2026-11-12T08:00:00Z' },
    ]);
    const prs = await new GitLabForgeAdapter('group/project').prList({ state: 'all', limit: 300 });
    expect(runGlabJsonSpy.mock.calls[0][0]).toContain('--all');
    expect(prs[0]).toMatchObject({ number: 5, state: 'MERGED', mergedAt: '2026-11-12T08:00:00Z' });
  });

  test('prList of closed lists merged and closed merge requests and maps sha and target branch', async () => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockImplementation(((args: string[]) =>
      args.includes('--merged')
        ? [{ iid: 7, title: 'm', source_branch: 'f', state: 'merged', sha: 'a'.repeat(40), target_branch: 'main' }]
        : [{ iid: 8, title: 'c', source_branch: 'g', state: 'closed' }]) as never);
    const prs = await new GitLabForgeAdapter('group/project').prList({ state: 'closed', limit: 100 });
    const flags = runGlabJsonSpy.mock.calls.map((c: unknown[]) => c[0] as string[]);
    expect(flags.some((a) => a.includes('--merged'))).toBe(true);
    expect(flags.some((a) => a.includes('--closed'))).toBe(true);
    expect(prs.map((p) => p.number)).toEqual([7, 8]);
    expect(prs[0]).toMatchObject({ state: 'MERGED', headRefOid: 'a'.repeat(40), baseRefName: 'main' });
    expect(prs[1].headRefOid).toBeUndefined();
  });

  test('prView maps a single glab merge request row', async () => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue({
      iid: 30,
      title: 'Add feature',
      description: 'description',
      source_branch: 'feature-branch',
      state: 'merged',
      merged_at: '2026-01-01T00:00:00Z',
    });
    const adapter = new GitLabForgeAdapter('group/project');
    const pr = await adapter.prView(30);
    expect(pr).toEqual({
      number: 30,
      title: 'Add feature',
      body: 'description',
      headRefName: 'feature-branch',
      state: 'MERGED',
      mergedAt: '2026-01-01T00:00:00Z',
    });
  });

  test('prUpdateBranch is UNSUPPORTED (rebase would force-push) and calls glab zero times', async () => {
    runGlabJsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue([]);
    const result = await new GitLabForgeAdapter('group/project').prUpdateBranch(4, 'abc123');
    expect(result.verdict).toBe('UNSUPPORTED');
    expect(result.detail).toContain('force-push');
    expect(runGlabJsonSpy).toHaveBeenCalledTimes(0);
  });
});

describe('GitLabForgeAdapter stacking additions', () => {
  test('prFiles and prChangeBase are not supported and say so', async () => {
    const adapter = new GitLabForgeAdapter('host/owner/repo');
    await expect(adapter.prFiles(1)).rejects.toThrow(/not-supported/);
    await expect(adapter.prChangeBase(1, 'main')).rejects.toThrow(/not-supported/);
  });
});

describe('createForgeAdapter gitlab', () => {
  test('selects gitlab backend', async () => {
    const { createForgeAdapter } = await import('./index.ts');
    const adapter = createForgeAdapter({ repo: 'group/project', forge: 'gitlab' });
    expect(adapter.forge).toBe('gitlab');
  });
});

describe('GitLabForgeAdapter claim and release', () => {
  const fresh = new Date(Date.now() - 3_600_000).toISOString();
  const stale = new Date(Date.now() - 48 * 3_600_000).toISOString();
  const issue = (extra: Record<string, unknown> = {}) => ({ iid: 7, title: 't', state: 'opened', labels: [], assignees: [], updated_at: fresh, ...extra });
  const adapter = new GitLabForgeAdapter('group/project');
  let apiSpy: ReturnType<typeof spyOn<typeof glabCli, 'runGlabText'>>;
  let textCalls: string[][] = [];
  let jsonSpy: ReturnType<typeof spyOn<typeof glabCli, 'runGlabJson'>> | undefined;

  const mockGlab = (reply: (endpoint: string) => unknown) => {
    textCalls = [];
    apiSpy = spyOn(glabCli, 'runGlabText').mockImplementation(((args: string[]) => {
      textCalls.push(args);
      return args[0] === 'api' ? JSON.stringify(reply(args[1])) : '';
    }) as never);
  };
  afterEach(() => {
    apiSpy?.mockRestore();
    jsonSpy?.mockRestore();
    jsonSpy = undefined;
  });
  const apiWrites = () => textCalls.filter((a) => a[0] === 'api' && a[3] === 'PUT').map((a) => a[1]);
  const issueEndpoint = 'projects/group%2Fproject/issues/7';

  test('claim labels the issue then PUTs the union of assignee ids', async () => {
    mockGlab((e) => (e.startsWith('users?') ? [{ id: 99 }] : issue({ assignees: [{ id: 5, username: 'other' }] })));
    jsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue([]);
    expect(await adapter.claim(7, 'acct-a', 'me')).toEqual({ verdict: 'CLAIMED' });
    expect(textCalls).toContainEqual(['issue', 'update', '7', '--repo', 'group/project', '--label', 'in-progress:acct-a']);
    expect(apiWrites()).toEqual([`${issueEndpoint}?assignee_ids[]=5&assignee_ids[]=99`]);
  });

  test('a live foreign claim is HELD and writes nothing', async () => {
    mockGlab((e) => (e.includes('merge_requests') ? [] : issue({ labels: ['in-progress:acct-b'] })));
    jsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue([]);
    expect(await adapter.claim(7, 'acct-a', 'me')).toEqual({ verdict: 'HELD', held_by: 'acct-b' });
    expect(textCalls.some((a) => a[0] === 'issue')).toBe(false);
    expect(apiWrites()).toEqual([]);
  });

  test('a stale claim is reclaimed and the stale label is removed', async () => {
    let reads = 0;
    mockGlab((e) => (e.startsWith('users?') ? [{ id: 99 }] : issue({ labels: [reads++ === 0 ? 'in-progress:acct-b' : 'in-progress:acct-a'], updated_at: stale })));
    jsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue([]);
    expect(await adapter.claim(7, 'acct-a', 'me')).toEqual({ verdict: 'RECLAIMED' });
    expect(textCalls).toContainEqual(['issue', 'update', '7', '--repo', 'group/project', '--unlabel', 'in-progress:acct-b']);
  });

  test('release PUTs the id list without the user', async () => {
    mockGlab((e) => {
      if (e === 'user') return { username: 'me' };
      if (e.startsWith('users?')) return [{ id: 99 }];
      return issue({ labels: ['in-progress:acct-a'], assignees: [{ id: 99, username: 'me' }, { id: 5, username: 'other' }] });
    });
    expect(await adapter.release(7, 'acct-a')).toEqual({ verdict: 'RELEASED' });
    expect(apiWrites()).toEqual([`${issueEndpoint}?assignee_ids[]=5`]);
  });

  test('viewerLogin reads the authenticated username', async () => {
    mockGlab(() => ({ username: 'me' }));
    expect(await adapter.viewerLogin()).toBe('me');
  });

  test('issueList maps assignees and updated_at, and omits them when absent', async () => {
    jsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue([
      { iid: 1, title: 'a', updated_at: 'U', closed_at: 'C', assignees: [{ id: 1, username: 'me' }] },
      { iid: 2, title: 'b' },
    ]);
    const [withFields, without] = await adapter.issueList();
    expect(withFields).toMatchObject({ assignees: ['me'], updatedAt: 'U', closedAt: 'C' });
    expect(without).not.toHaveProperty('updatedAt');
  });

  test('issueClose runs glab issue close and tolerates an already-closed issue', async () => {
    const runGlabSpy = spyOn(glabCli, 'runGlab')
      .mockReturnValueOnce({ status: 0, stdout: '', stderr: '', error: null })
      .mockReturnValueOnce({ status: 1, stdout: '', stderr: 'Issue #4 is already closed', error: null });
    try {
      await adapter.issueClose(4, 'completed');
      await adapter.issueClose(4, 'not_planned');
      expect(runGlabSpy).toHaveBeenCalledWith(['issue', 'close', '4', '--repo', 'group/project']);
    } finally {
      runGlabSpy.mockRestore();
    }
  });

  test('setPhase on a merge request whose view carries no labels rejects and writes nothing', async () => {
    textCalls = [];
    apiSpy = spyOn(glabCli, 'runGlabText').mockImplementation(((args: string[]) => {
      textCalls.push(args);
      return '';
    }) as never);
    jsonSpy = spyOn(glabCli, 'runGlabJson').mockReturnValue({
      iid: 31,
      title: 'mr',
      description: '',
      source_branch: 'f',
      state: 'opened',
    });
    await expect(new GitLabForgeAdapter('group/project').setPhase({ type: 'pr', number: 31 }, 'plan')).rejects.toThrow(
      'cannot read labels of pr #31',
    );
    expect(textCalls).toEqual([]);
  });

  test('setPhase ensures/swaps phase:* labels and upsertStateComment updates existing note in place', async () => {
    mockGlab((endpoint) => {
      if (endpoint === issueEndpoint) return issue({ labels: ['phase:handle'] });
      if (endpoint.startsWith(`${issueEndpoint}/notes?`)) return [{ id: 77, body: '<!-- blackhole:state wave=1 -->' }];
      return {};
    });

    const res = await adapter.setPhase({ type: 'issue', number: 7 }, 'plan');
    expect(res.verdict).toBe('UPDATED');
    expect(textCalls).toContainEqual(['issue', 'update', '7', '--repo', 'group/project', '--label', 'phase:plan']);
    expect(textCalls).toContainEqual(['issue', 'update', '7', '--repo', 'group/project', '--unlabel', 'phase:handle']);
    expect(await adapter.upsertStateComment(7, '<!-- blackhole:state ', 'updated\n<!-- blackhole:state wave=2 -->')).toBe('updated');
    expect(apiWrites()).toContain(`${issueEndpoint}/notes/77?body=${encodeURIComponent('updated\n<!-- blackhole:state wave=2 -->')}`);
  });
  describe('issue comments', () => {
    const note = (id: number, authorId: number | null, body: string | null = 'text', extra: Record<string, unknown> = {}) => ({ id, body, created_at: `2026-11-1${id}T00:00:00Z`, system: false, author: authorId == null ? null : { id: authorId, username: `u${authorId}` }, ...extra });
    const levels: Record<string, number> = { '1': 50, '2': 30, '3': 20 };
    const notes = [note(1, 3, 'Owner decision PD-5: go'), note(2, 1, 'Owner decision PD-5: go'), note(3, 2, null), note(4, 1), note(5, 1, 'joined', { system: true }), note(6, null)];
    const memberCalls = () => textCalls.filter((a) => a[1].includes('/members/all/')).map((a) => a[1]);
    const serve = (endpoint: string) => {
      const who = /members\/all\/(\d+)/.exec(endpoint)?.[1];
      return who ? { access_level: levels[who] } : notes;
    };

    test('associationReader maps the same access level, asks once per author, and throws without a user id', async () => {
      mockGlab(serve);
      const read = adapter.associationReader();
      expect([await read({ login: 'u1', id: 1 }), await read({ login: 'u2', id: 2 }), await read({ login: 'u3', id: 3 }), await read({ login: 'u1', id: 1 })]).toEqual(['OWNER', 'COLLABORATOR', 'NONE', 'OWNER']);
      expect(memberCalls()).toHaveLength(3);
      await expect(read({ login: 'u4' })).rejects.toThrow('u4');
    });

    test('an issue names its author and states no association', async () => {
      mockGlab(() => issue({ author: { id: 3, username: 'u3' } }));
      const read = await adapter.issueView(7);
      expect([read?.author, read?.authorAssociation]).toEqual([{ login: 'u3', id: 3 }, undefined]);
      mockGlab(() => issue({ author: null }));
      expect((await adapter.issueView(7))?.author).toBeUndefined();
    });

    test('states no edit times, so nothing on the forge accepts an outside issue', () => {
      expect('textTimes' in adapter).toBe(false);
    });

    test('lists oldest first with id, body and createdAt, mapping each access level to an association', async () => {
      mockGlab(serve);
      expect(await adapter.issueComments(7)).toEqual([
        { id: 1, body: 'Owner decision PD-5: go', createdAt: '2026-11-11T00:00:00Z', authorAssociation: 'NONE', authorLogin: 'u3' },
        { id: 2, body: 'Owner decision PD-5: go', createdAt: '2026-11-12T00:00:00Z', authorAssociation: 'OWNER', authorLogin: 'u1' },
        { id: 3, body: '', createdAt: '2026-11-13T00:00:00Z', authorAssociation: 'COLLABORATOR', authorLogin: 'u2' },
        { id: 4, body: 'text', createdAt: '2026-11-14T00:00:00Z', authorAssociation: 'OWNER', authorLogin: 'u1' },
        { id: 5, body: 'joined', createdAt: '2026-11-15T00:00:00Z', authorAssociation: null, authorLogin: 'u1' },
        { id: 6, body: 'text', createdAt: '2026-11-16T00:00:00Z', authorAssociation: null },
      ]);
      expect(textCalls[0][1]).toBe(`${issueEndpoint}/notes?per_page=100&page=1&sort=asc&order_by=created_at`);
    });

    test('asks once per distinct author and never for a system or author-less note', async () => {
      mockGlab(serve);
      await adapter.issueComments(7);
      expect(memberCalls().sort()).toEqual(['projects/group%2Fproject/members/all/1', 'projects/group%2Fproject/members/all/2', 'projects/group%2Fproject/members/all/3']);
    });

    test('with a filter, only the authors of wanted comments are asked for, and a system note is never wanted', async () => {
      const marker = '<!-- claim: lane=claude session=x -->';
      mockGlab((endpoint: string) => (endpoint.includes('/members/all/') ? { access_level: 30 } : [note(1, 3, 'LGTM'), note(2, 2, marker), note(3, 1, `changed title to ${marker}`, { system: true })]));
      expect((await adapter.issueComments(7, (body) => body.includes('<!-- claim:'))).map((c) => c.id)).toEqual([2]);
      expect(memberCalls()).toEqual(['projects/group%2Fproject/members/all/2']);
    });

    test('a below-developer author never reads as an owner while a maintainer does (the owner-decision gate)', async () => {
      mockGlab(serve);
      const owners = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
      const decided = (await adapter.issueComments(7)).filter((c) => /Owner decision PD-5/.test(c.body) && owners.has(c.authorAssociation ?? ''));
      expect(decided.map((c) => c.id)).toEqual([2]);
    });

    test('a 404 member lookup reads as NONE', async () => {
      apiSpy = spyOn(glabCli, 'runGlabText').mockImplementation(((args: string[]) => {
        if (args[1].includes('/members/all/')) throw new Error('glab: HTTP 404: 404 Not Found');
        return JSON.stringify([note(1, 9)]);
      }) as never);
      expect((await adapter.issueComments(7)).map((c) => c.authorAssociation)).toEqual(['NONE']);
    });

    test('a non-404 member failure throws, so the entry stays blocked', async () => {
      apiSpy = spyOn(glabCli, 'runGlabText').mockImplementation(((args: string[]) => {
        if (args[1].includes('/members/all/')) throw new Error('glab: 500 Internal Server Error');
        return JSON.stringify([note(1, 9)]);
      }) as never);
      await expect(adapter.issueComments(7)).rejects.toThrow('500');
    });

    test('a 403 member lookup throws, and with unknownAccess answers null, asked once per author', async () => {
      let lookups = 0;
      apiSpy = spyOn(glabCli, 'runGlabText').mockImplementation(((args: string[]) => {
        if (!args[1].includes('/members/all/')) return JSON.stringify([note(1, 9), note(2, 9)]);
        lookups += 1;
        throw new Error('glab: 403 Forbidden (HTTP 403)');
      }) as never);
      await expect(adapter.issueComments(7)).rejects.toThrow('403');
      lookups = 0;
      expect((await adapter.issueComments(7, undefined, true)).map((c) => c.authorAssociation)).toEqual([null, null]);
      expect(lookups).toBe(1);
    });

    test('a failure that merely contains 404 (a project path) is not a 404 and throws', async () => {
      apiSpy = spyOn(glabCli, 'runGlabText').mockImplementation(((args: string[]) => {
        if (args[1].includes('/members/all/')) throw new Error('glab: HTTP 500: group/app-404 Internal Server Error');
        return JSON.stringify([note(1, 9)]);
      }) as never);
      await expect(adapter.issueComments(7)).rejects.toThrow('app-404');
    });

    test('a failed read throws instead of answering an empty list', async () => {
      apiSpy = spyOn(glabCli, 'runGlabText').mockImplementation((() => {
        throw new Error('glab: 500 Internal Server Error');
      }) as never);
      await expect(adapter.issueComments(7)).rejects.toThrow('500');
    });

    test('upsertStateComment lists through the raw call and makes no member lookup', async () => {
      mockGlab((e) => (e.includes('/notes?') ? [note(7, 1, '<!-- blackhole:state wave=1 -->')] : {}));
      expect(await adapter.upsertStateComment(7, '<!-- blackhole:state ', 'x\n<!-- blackhole:state wave=2 -->')).toBe('updated');
      expect(memberCalls()).toEqual([]);
    });
  });
});

describe('GitLab issueView', () => {
  test('reads one issue by iid, answers null on 404 and throws otherwise', async () => {
    const spy = spyOn(glabCli, 'runGlabText').mockImplementation((args: string[]) => {
      if (args[1]!.endsWith('/issues/7')) return JSON.stringify({ iid: 7, title: 't', state: 'opened' });
      throw new Error(args[1]!.endsWith('/issues/8') ? 'glab: HTTP 404: 404 Not Found' : 'glab: HTTP 500');
    });
    const adapter = new GitLabForgeAdapter('group/project');
    expect(await adapter.issueView(7)).toMatchObject({ number: 7, state: 'OPEN' });
    expect(await adapter.issueView(8)).toBeNull();
    await expect(adapter.issueView(9)).rejects.toThrow('HTTP 500');
    spy.mockRestore();
  });
});
