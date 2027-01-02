import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { GitHubForgeAdapter } from '../forge-adapter/github.ts';
import { parseRateLimit } from '../gh-budget.ts';
import { makeTempDir } from '../fs.ts';
import { ISSUE_ROW_KEYS, PR_ROW_KEYS, UNSCRIPTED_STATUS, forgeCallKind, handle, issueRow, prRow, type ForgeContext, type ForgeState } from './fake-forge.ts';
import { parseArgv } from './fake-forge-argv.ts';

const root = path.resolve(import.meta.dirname, '..', '..', '..');
const recording = (name: string): { row: Record<string, unknown> } => JSON.parse(fs.readFileSync(path.join(root, 'e2e', 'forge-recordings', `${name}.json`), 'utf8'));

const seeded = (issueCount: number): ForgeState => ({
  repo: 'acme/widgets',
  issues: [
    ...Array.from({ length: issueCount }, (_, i) => ({ number: i + 1, title: `Issue ${i + 1}`, body: 'Pareto: gain=5 effort=2 priority=45', labels: ['blackhole/backlog'] })),
    { number: issueCount + 1, title: 'Closed one', state: 'closed' },
  ],
  prs: [],
});

/** Runs `fn` with the shim first on PATH and a state/log pair, the way a scenario runs a script. */
const withShim = async (state: ForgeState, fn: (paths: { statePath: string; logPath: string }) => Promise<void>) => {
  const saved = { ...process.env };
  const dir = makeTempDir('fake-forge');
  const shimDir = path.join(root, 'e2e', 'bin');
  const statePath = path.join(dir, 'forge.json');
  const logPath = path.join(dir, 'log.jsonl');
  fs.writeFileSync(statePath, JSON.stringify(state));
  process.env.PATH = saved.PATH === undefined ? shimDir : `${shimDir}${path.delimiter}${saved.PATH}`;
  process.env.E2E_FORGE_STATE = statePath;
  process.env.E2E_FORGE_LOG = logPath;
  try {
    const resolved = (spawnSync('sh', ['-c', 'command -v gh'], { env: process.env, encoding: 'utf8' }).stdout ?? '').trim();
    if (resolved !== path.join(shimDir, 'gh')) {
      throw new Error(`e2e: gh resolves to "${resolved || 'nothing'}", not ${path.join(shimDir, 'gh')}; refusing to run against a real forge`);
    }
    await fn({ statePath, logPath });
  } finally {
    if (saved.PATH === undefined) delete process.env.PATH;
    else process.env.PATH = saved.PATH;
    delete process.env.E2E_FORGE_STATE;
    delete process.env.E2E_FORGE_LOG;
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const logLines = (logPath: string): Array<Record<string, unknown>> =>
  fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];

describe('the real GitHubForgeAdapter through the gh shim', () => {
  test('issueList returns exactly the seeded open issues', async () => {
    await withShim(seeded(3), async () => {
      const issues = await new GitHubForgeAdapter('acme/widgets').issueList({ state: 'open' });
      expect(issues.map((i) => i.number)).toEqual([1, 2, 3]);
      expect(issues[0]).toMatchObject({ title: 'Issue 1', state: 'OPEN', labels: [{ name: 'blackhole/backlog' }] });
    });
  });

  test('a full first page is followed by a second page and read in full', async () => {
    await withShim(seeded(105), async () => {
      const issues = await new GitHubForgeAdapter('acme/widgets').issueList({ state: 'open' });
      expect(issues).toHaveLength(105);
      expect(issues[104].number).toBe(105);
    });
  });

  test('prCreate lands in the log as one pr-create line with head, base and body', async () => {
    await withShim(seeded(1), async ({ logPath }) => {
      const pr = await new GitHubForgeAdapter('acme/widgets').prCreate({ title: 'Fix', head: 'blackhole/issue-1', base: 'main', body: 'Closes #1' });
      expect(pr).toMatchObject({ number: 3, headRefName: 'blackhole/issue-1', baseRefName: 'main', state: 'OPEN' });
      expect(logLines(logPath)).toEqual([{ op: 'pr-create', number: 3, title: 'Fix', head: 'blackhole/issue-1', base: 'main', body: 'Closes #1' }]);
    });
  });

  test('prChecks reads seeded check runs and statuses through the shim', async () => {
    const pr = prRow({ number: 9, title: 'PR' }, 'acme/widgets');
    await withShim(
      {
        ...seeded(1),
        prs: [pr],
        checkRuns: { [pr.head.sha]: [{ id: 1, name: 'ci', status: 'completed', conclusion: 'success' }] },
      },
      async () => {
        const checks = await new GitHubForgeAdapter('acme/widgets').prChecks(9);
        expect(checks).toEqual([{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS', runId: 1 }]);
      },
    );
  });

  test('gh pr view with no number, run in a checkout, reads the PR of the checked-out branch', async () => {
    await withShim({ ...seeded(1), prs: [{ number: 9, title: 'PR', head: { ref: 'feat', sha: 'a'.repeat(40), repo: { full_name: 'acme/widgets' } } }] }, async ({ statePath }) => {
      const repo = path.join(path.dirname(statePath), 'checkout');
      fs.mkdirSync(repo);
      const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      git('init', '-q', '-b', 'feat');
      const gh = (cwd: string) => spawnSync('gh', ['pr', 'view', '--json', 'url'], { cwd, env: process.env, encoding: 'utf8' });
      expect(JSON.parse(gh(repo).stdout).url).toBe('https://github.com/acme/widgets/pull/9');
      git('checkout', '-q', '-b', 'other');
      expect(gh(repo)).toMatchObject({ status: 1, stderr: 'no pull requests found for branch "other"\n' });
    });
  });

  test('an unsupported call exits 97, is logged, and surfaces as an adapter error', async () => {
    await withShim({ ...seeded(1), prs: [{ number: 9, title: 'PR' }] }, async ({ logPath }) => {
      const adapter = new GitHubForgeAdapter('acme/widgets');
      await expect(adapter.issueCreate({ title: 'New', body: '' })).rejects.toThrow(/unscripted argv: api -X POST repos\/acme\/widgets\/issues/);
      expect(logLines(logPath)[0]).toMatchObject({ op: 'unscripted' });
    });
  });

  test('a > 1 MiB padded issue list flushes completely through the gh shim pipe', async () => {
    const state: ForgeState = {
      repo: 'acme/widgets',
      issues: Array.from({ length: 4 }, (_, i) => ({ number: i + 1, title: `Large ${i + 1}`, body: 'Summary', body_pad_bytes: 300_000 })),
      prs: [],
    };
    await withShim(state, async () => {
      const issues = await new GitHubForgeAdapter('acme/widgets').issueList({ state: 'open' });
      expect(issues).toHaveLength(4);
      expect(issues[3].body.length).toBeGreaterThan(300_000);
    });
  });
});

describe('handle', () => {
  test('exits UNSCRIPTED_STATUS for an argv outside the supported subset', () => {
    const result = handle(seeded(1), ['api', '-X', 'GET', 'repos/acme/widgets/actions/runs']);
    expect(result.status).toBe(UNSCRIPTED_STATUS);
    expect(result.stderr).toContain('e2e fake forge: unscripted argv: api -X GET repos/acme/widgets/actions/runs');
  });

  test('a commit read by branch name answers its tip from the origin, then the seeded branches; a read by sha is unscripted', () => {
    const tip = 'a'.repeat(40);
    const state = { ...seeded(1), branches: { main: tip } };
    const read = (ref: string, ctx = {}) => handle(state, ['api', '-X', 'GET', `repos/acme/widgets/commits/${ref}`], '', ctx);
    expect(JSON.parse(read('main').stdout)).toEqual({ sha: tip });
    expect(JSON.parse(read('main', { headSha: () => 'b'.repeat(40) }).stdout)).toEqual({ sha: 'b'.repeat(40) });
    expect(read(tip).status).toBe(UNSCRIPTED_STATUS);
  });

  test('labels are added and removed on the issue', () => {
    const added = handle(seeded(1), ['api', '-X', 'POST', 'repos/acme/widgets/issues/1/labels', '--input', '-'], JSON.stringify({ labels: ['in-progress:claude'] }));
    expect(added.write).toEqual({ op: 'label-add', number: 1, labels: ['in-progress:claude'] });
    const removed = handle(added.state, ['api', '-X', 'DELETE', 'repos/acme/widgets/issues/1/labels/in-progress%3Aclaude']);
    expect(removed.write).toEqual({ op: 'label-remove', number: 1, label: 'in-progress:claude' });
    expect(JSON.parse(handle(removed.state, ['api', '-X', 'GET', 'repos/acme/widgets/issues/1']).stdout).labels).toEqual([{ name: 'blackhole/backlog' }]);
  });

  test('assignees are added and removed on the issue', () => {
    const added = handle(seeded(1), ['api', '-X', 'POST', 'repos/acme/widgets/issues/1/assignees', '--input', '-'], JSON.stringify({ assignees: ['widget-bot'] }));
    expect(added.write).toEqual({ op: 'assign', number: 1, assignees: ['widget-bot'] });
    expect(JSON.parse(added.stdout).assignees).toEqual([{ login: 'widget-bot' }]);
    const removed = handle(added.state, ['api', '-X', 'DELETE', 'repos/acme/widgets/issues/1/assignees', '--input', '-'], JSON.stringify({ assignees: ['widget-bot'] }));
    expect(removed.write).toEqual({ op: 'unassign', number: 1, assignees: ['widget-bot'] });
    expect(JSON.parse(handle(removed.state, ['api', '-X', 'GET', 'repos/acme/widgets/issues/1']).stdout).assignees).toEqual([]);
    const missing = handle(seeded(1), ['api', '-X', 'POST', 'repos/acme/widgets/issues/9/assignees', '--input', '-'], JSON.stringify({ assignees: ['widget-bot'] }));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/HTTP 404/);
  });

  test('a repo label is created and logged', () => {
    const created = handle(seeded(1), ['api', '-X', 'POST', 'repos/acme/widgets/labels', '--input', '-'], JSON.stringify({ name: 'phase:review', color: 'fbca04' }));
    expect(created.status).toBe(0);
    expect(created.write).toEqual({ op: 'label-create', name: 'phase:review' });
    expect(JSON.parse(created.stdout)).toEqual({ name: 'phase:review', color: 'fbca04' });
  });

  test('a missing issue is a 404 the adapter can recognise', () => {
    const result = handle(seeded(1), ['api', '-X', 'GET', 'repos/acme/widgets/issues/99']);
    expect(result).toMatchObject({ status: 1 });
    expect(result.stderr).toMatch(/HTTP 404/);
  });

  test('PR reviews are created and listed', () => {
    const base = { ...seeded(1), prs: [{ number: 9, title: 'PR 9' }] };
    const created = handle(
      base,
      ['api', '-X', 'POST', 'repos/acme/widgets/pulls/9/reviews', '--input', '-'],
      JSON.stringify({ event: 'REQUEST_CHANGES', body: 'Missing criterion #12.1' }),
    );
    expect(created.status).toBe(0);
    expect(created.write).toEqual({ op: 'pr-review', number: 9, state: 'CHANGES_REQUESTED', body: 'Missing criterion #12.1' });
    const listed = handle(created.state, ['api', '-X', 'GET', 'repos/acme/widgets/pulls/9/reviews']);
    expect(JSON.parse(listed.stdout)).toMatchObject([{ id: 1, state: 'CHANGES_REQUESTED', body: 'Missing criterion #12.1' }]);
  });

  test('check runs, commit statuses, and workflow runs by head_sha are served', () => {
    const pr = prRow({ number: 9, title: 'PR 9' }, 'acme/widgets');
    const base = { ...seeded(1), prs: [pr], statuses: { [pr.head.sha]: [{ context: 'lint', state: 'success' }] } };
    const posted = handle(
      base,
      ['api', '-X', 'POST', 'repos/acme/widgets/check-runs', '--input', '-'],
      JSON.stringify({ head_sha: pr.head.sha, name: 'test', status: 'completed', conclusion: 'success' }),
    );
    expect(posted.status).toBe(0);
    expect(posted.write).toMatchObject({ op: 'check-run', sha: pr.head.sha, name: 'test', conclusion: 'success' });
    const runs = JSON.parse(handle(posted.state, ['api', '-X', 'GET', `repos/acme/widgets/commits/${pr.head.sha}/check-runs?per_page=100&page=1`]).stdout);
    expect(runs).toMatchObject({ total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] });
    const status = JSON.parse(handle(posted.state, ['api', '-X', 'GET', `repos/acme/widgets/commits/${pr.head.sha}/status?per_page=100&page=1`]).stdout);
    expect(status).toEqual({ state: 'success', statuses: [{ context: 'lint', state: 'success' }] });
    const wf = JSON.parse(handle(posted.state, ['api', '-X', 'GET', `repos/acme/widgets/actions/runs?head_sha=${pr.head.sha}&per_page=100`]).stdout);
    expect(wf).toEqual({ workflow_runs: [] });
  });

  test('PR create takes head_sha when sent and derives the head sha from the ref otherwise', () => {
    const create = (state: ForgeState, body: Record<string, string>) =>
      handle(state, ['api', '-X', 'POST', 'repos/acme/widgets/pulls', '--input', '-'], JSON.stringify(body));
    const tip = 'ab'.repeat(20);
    const tracked = create(seeded(1), { title: 'A', head: 'feature/a', base: 'main', body: 'Closes #1', head_sha: tip });
    expect(JSON.parse(tracked.stdout).head.sha).toBe(tip);
    const derived = create(tracked.state, { title: 'B', head: 'feature/b', base: 'main', body: 'Closes #1' });
    expect(JSON.parse(derived.stdout).head.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(JSON.parse(derived.stdout).head.sha).not.toBe(tip);
  });

  test('PR merge marks PR merged and rejects stale sha with HTTP 409', () => {
    const pr = prRow({ number: 9, title: 'PR 9' }, 'acme/widgets');
    const base = { ...seeded(1), prs: [pr] };
    const conflict = handle(base, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/9/merge', '--input', '-'], JSON.stringify({ sha: '0'.repeat(40) }));
    expect(conflict.status).toBe(1);
    expect(conflict.stderr).toContain('HTTP 409');
    const merged = handle(base, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/9/merge', '--input', '-'], JSON.stringify({ sha: pr.head.sha, merge_method: 'squash' }));
    expect(merged.status).toBe(0);
    expect(merged.write).toEqual({ op: 'pr-merge', number: 9, merge_method: 'squash' });
    expect(JSON.parse(handle(merged.state, ['api', '-X', 'GET', 'repos/acme/widgets/pulls/9']).stdout).merged_at).toBeTruthy();
  });

  test('PR edit, update-branch, and files routes update state and reject stale expected_head_sha', () => {
    const pr = prRow({ number: 9, title: 'PR 9', base: { ref: 'parent', repo: { full_name: 'acme/widgets' } } }, 'acme/widgets');
    const base = { ...seeded(1), prs: [pr], prFiles: { '9': ['src/a.ts'] } };
    const files = JSON.parse(handle(base, ['api', '-X', 'GET', 'repos/acme/widgets/pulls/9/files?per_page=100&page=1']).stdout);
    expect(files).toEqual([{ filename: 'src/a.ts' }]);
    const edited = handle(base, ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/9', '--input', '-'], JSON.stringify({ base: 'main' }));
    expect(edited.status).toBe(0);
    expect(JSON.parse(edited.stdout).base.ref).toBe('main');
    const stale = handle(edited.state, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/9/update-branch', '--input', '-'], JSON.stringify({ expected_head_sha: '0'.repeat(40) }));
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain('HTTP 422');
    const updated = handle(edited.state, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/9/update-branch', '--input', '-'], JSON.stringify({ expected_head_sha: pr.head.sha }));
    expect(updated.status).toBe(0);
    expect(updated.write).toMatchObject({ op: 'pr-update-branch', number: 9 });
    expect(JSON.parse(handle(updated.state, ['api', '-X', 'GET', 'repos/acme/widgets/pulls/9']).stdout).head.sha).not.toBe(pr.head.sha);
  });

  test('native stacks listing and merge-async polling transition from enqueued to merged', () => {
    const pr = prRow({ number: 9, title: 'PR 9' }, 'acme/widgets');
    const base: ForgeState = {
      ...seeded(1),
      prs: [pr],
      stacks: [{ number: 1, open: true, base: { ref: 'main' }, pull_requests: [{ number: 9, state: 'open', head: { ref: pr.head.ref, sha: pr.head.sha } }] }],
      mergeAsync: { '9': { uuid: 'u-9', pollsUntilMerged: 2 } },
    };
    const stacks = JSON.parse(handle(base, ['api', '-X', 'GET', 'repos/acme/widgets/stacks?per_page=100&page=1']).stdout);
    expect(stacks).toHaveLength(1);
    const enq = handle(base, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/9/merge-async', '--input', '-'], JSON.stringify({ sha: pr.head.sha, merge_method: 'squash' }));
    expect(JSON.parse(enq.stdout)).toMatchObject({ status: 'enqueued', details: { uuid: 'u-9' } });
    const poll1 = handle(enq.state, ['api', '-X', 'GET', 'repos/acme/widgets/pulls/9/merge-async/u-9']);
    expect(JSON.parse(poll1.stdout)).toMatchObject({ status: 'pending' });
    const poll2 = handle(poll1.state, ['api', '-X', 'GET', 'repos/acme/widgets/pulls/9/merge-async/u-9']);
    expect(JSON.parse(poll2.stdout)).toMatchObject({ status: 'merged' });
    expect(JSON.parse(handle(poll2.state, ['api', '-X', 'GET', 'repos/acme/widgets/pulls/9']).stdout).merged_at).toBeTruthy();
  });

  test.each([['no sha', {}], ['a sha that is not the head', { sha: 'f'.repeat(40) }]])('merge-async with %s is refused and changes nothing', (_name, pin) => {
    const base: ForgeState = { ...seeded(1), prs: [prRow({ number: 9, title: 'PR 9' }, 'acme/widgets')] };
    const r = handle(base, ['api', '-X', 'PUT', 'repos/acme/widgets/pulls/9/merge-async', '--input', '-'], JSON.stringify({ ...pin, merge_method: 'squash' }));
    expect(r).toMatchObject({ status: 1, stderr: 'gh: Head branch was modified (HTTP 409)\n' });
    expect(r.state).toEqual(base);
  });
});

describe('row shape contract with recorded real rows', () => {
  const readKeys = (all: readonly string[], recorded: Record<string, unknown>) => all.filter((k) => k in recorded).sort();

  test('the fake issue row carries the keys a real issue row carries that mapRestIssue reads', () => {
    expect(Object.keys(issueRow({ number: 1, title: 't' })).sort()).toEqual(readKeys(ISSUE_ROW_KEYS, recording('issue').row));
  });

  test('the fake pull row carries the keys a real pull row carries that mapRestPr reads', () => {
    expect(Object.keys(prRow({ number: 1, title: 't' }, 'a/b')).sort()).toEqual(readKeys(PR_ROW_KEYS, recording('pull').row));
  });

  test('a pull row of the list carries the keys a real one carries: no mergeable, which only the single read has', () => {
    const state: ForgeState = { repo: 'a/b', issues: [], prs: [{ number: 1, title: 't', mergeable: false }] };
    const [listed] = JSON.parse(handle(state, ['api', '-X', 'GET', 'repos/a/b/pulls?state=open&per_page=100&page=1']).stdout);
    expect(Object.keys(listed).sort()).toEqual(readKeys(PR_ROW_KEYS, recording('pull-list').row));
    expect(listed).not.toHaveProperty('mergeable');
    expect(JSON.parse(handle(state, ['api', '-X', 'GET', 'repos/a/b/pulls/1']).stdout).mergeable).toBe(false);
  });

  test('fails when a recorded key is renamed', () => {
    const { updated_at, ...rest } = recording('issue').row;
    const renamed = { ...rest, updatedAt: updated_at };
    expect(Object.keys(issueRow({ number: 1, title: 't' })).sort()).not.toEqual(readKeys(ISSUE_ROW_KEYS, renamed));
  });
});

describe('handle: gh porcelain routed to the REST handlers', () => {
  test('issue view prints the seeded issue as JSON, and -R is ignored', () => {
    const result = handle(seeded(2), ['issue', 'view', '2', '-R', 'acme/widgets', '--json', 'number,title,body,labels,state']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ number: 2, title: 'Issue 2', state: 'OPEN', labels: [{ name: 'blackhole/backlog' }] });
    expect(result.write).toBeUndefined();
  });

  test('issue view without --json prints the title and body, and a missing issue is a 404', () => {
    expect(handle(seeded(1), ['issue', 'view', '1']).stdout).toContain('Issue 1');
    expect(handle(seeded(1), ['issue', 'view', '99'])).toMatchObject({ status: 1 });
  });

  test('pr create records the body so Closes #N is matchable, and prints the PR url', () => {
    const result = handle(seeded(1), ['pr', 'create', '--title', 'Add slugify', '--body', 'Closes #1', '--head', 'blackhole/issue-1', '--base', 'main']);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('https://github.com/acme/widgets/pull/3');
    expect(result.write).toMatchObject({ op: 'pr-create', number: 3, head: 'blackhole/issue-1', base: 'main', body: 'Closes #1' });
    expect(JSON.stringify(result.write)).toContain('Closes #1');
    expect(result.state.prs).toHaveLength(1);
  });

  test('pr create defaults the base to main and honours the short flags', () => {
    const result = handle(seeded(1), ['pr', 'create', '-t', 'T', '-b', 'B', '-H', 'feat']);
    expect(result.write).toMatchObject({ op: 'pr-create', head: 'feat', base: 'main', body: 'B' });
  });

  test('pr view and pr list read the created PR back', () => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    expect(JSON.parse(handle(created, ['pr', 'view', '3', '--json', 'number,title']).stdout)).toMatchObject({ number: 3, title: 'T' });
    const list = JSON.parse(handle(created, ['pr', 'list', '--json', 'number,title']).stdout);
    expect(list.map((p: { number: number }) => p.number)).toEqual([3]);
    expect(JSON.parse(handle(created, ['pr', 'list', '--state', 'closed', '--json', 'number']).stdout)).toEqual([]);
  });

  test('pr create with a flag it cannot honour is unscripted rather than silently ignoring it', () => {
    for (const extra of [['--body-file', 'x'], ['-F', 'x'], ['--fill'], ['--draft'], ['--label', 'bug'], ['--web']]) {
      const result = handle(seeded(1), ['pr', 'create', '--title', 'T', '--head', 'feat', ...extra]);
      expect(result.status).toBe(UNSCRIPTED_STATUS);
      expect(result.state.prs).toHaveLength(0);
    }
  });

  test('--repo is accepted like -R', () => {
    const result = handle(seeded(1), ['pr', 'create', '--repo', 'acme/widgets', '--title', 'T', '--body', 'B', '--head', 'feat']);
    expect(result.status).toBe(0);
    expect(result.write).toMatchObject({ op: 'pr-create', head: 'feat' });
  });

  test('-R and --repo as values of another valued flag are preserved without corrupting subsequent flags', () => {
    const createDashR = handle(seeded(1), ['pr', 'create', '--title', '-R', '--body', 'Closes #1', '--head', 'feat']);
    expect(createDashR.status).toBe(0);
    expect(createDashR.write).toMatchObject({ op: 'pr-create', title: '-R', body: 'Closes #1', head: 'feat' });

    const createWithRepo = handle(seeded(1), ['pr', 'create', '--title', '--repo', '-b', '-R', '--head', 'feat', '-R', 'acme/widgets']);
    expect(createWithRepo.status).toBe(0);
    expect(createWithRepo.write).toMatchObject({ op: 'pr-create', title: '--repo', body: '-R', head: 'feat' });

    const edited = handle(createDashR.state, ['pr', 'edit', '3', '--body', '--repo', '-t', '-R', '--repo', 'acme/widgets']);
    expect(edited.status).toBe(0);
    expect(edited.state.prs[0]).toMatchObject({ title: '-R', body: '--repo' });

    const branchView = handle(createDashR.state, ['pr', 'view', '-R', 'acme/widgets', '--json', 'url'], '', { branch: 'feat' });
    expect(branchView.status).toBe(0);
    expect(JSON.parse(branchView.stdout)).toEqual({ url: 'https://github.com/acme/widgets/pull/3' });
  });

  test('-R/--repo targeting another repo, dangling, repeated, or unscripted spelling fails closed with UNSCRIPTED_STATUS', () => {
    const withPr = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    const cases: Array<[string[], ForgeContext?]> = [
      [['issue', 'view', '1', '-R', 'other/repo']],
      [['issue', 'view', '1', '--repo', 'other/repo']],
      [['issue', 'view', '1', '-R', '']],
      [['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat', '-R', 'other/repo']],
      [['pr', 'view', '-R', 'other/repo', '--json', 'url'], { branch: 'feat' }],
      [['issue', 'view', '1', '-R']],
      [['issue', 'view', '1', '--repo']],
      [['pr', 'view', '-R'], { branch: 'feat' }],
      [['issue', 'view', '1', '-R', 'acme/widgets', '-R', 'acme/widgets']],
      [['issue', 'view', '1', '-R', 'acme/widgets', '--repo', 'acme/widgets']],
      [['issue', 'view', '1', '--repo', 'acme/widgets', '--repo', 'other/repo']],
      [['issue', 'view', '1', '--', '-R', 'acme/widgets']],
      [['issue', 'view', '1', '--repo=acme/widgets']],
      [['-R', 'acme/widgets', 'issue', 'view', '1']],
    ];
    for (const [argv, ctx] of cases) {
      const result = handle(withPr, argv, '', ctx);
      expect(result).toMatchObject({ status: UNSCRIPTED_STATUS, state: withPr, write: { op: 'unscripted', argv } });
    }
  });

  test('issueComments reads the seeded comments of an issue through the shim, mapped by the real adapter', async () => {
    await withShim(
      { ...seeded(2), comments: { '1': [{ id: 7, body: 'Owner decision PD-1: A', created_at: '2026-01-02T00:00:00Z', author_association: 'OWNER' }] } },
      async () => {
        const adapter = new GitHubForgeAdapter('acme/widgets');
        expect(await adapter.issueComments(1)).toEqual([{ id: 7, body: 'Owner decision PD-1: A', createdAt: '2026-01-02T00:00:00Z', authorAssociation: 'OWNER' }]);
        expect(await adapter.issueComments(2)).toEqual([]);
      },
    );
  });

  test('a comment read of an unknown issue is a 404 and a page past the end is empty', () => {
    const state: ForgeState = { ...seeded(1), comments: { '1': [{ id: 7, body: 'x' }] } };
    const missing = handle(state, ['api', '-X', 'GET', 'repos/acme/widgets/issues/99/comments']);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('404');
    const past = handle(state, ['api', '-X', 'GET', 'repos/acme/widgets/issues/1/comments?per_page=100&page=2']);
    expect(past.status).toBe(0);
    expect(JSON.parse(past.stdout)).toEqual([]);
  });

  test('issue list reads the open issues as JSON, honours --state, --label and --limit, and prints text rows without --json', () => {
    const base = seeded(3);
    const state: ForgeState = { ...base, issues: [base.issues[0], base.issues[1], { number: 3, title: 'Issue 3', labels: ['bug'] }, base.issues[3]] };
    const numbers = (argv: string[]) => (JSON.parse(handle(state, argv).stdout) as Array<{ number: number }>).map((i) => i.number);
    expect(numbers(['issue', 'list', '--json', 'number,title,labels'])).toEqual([1, 2, 3]);
    expect(numbers(['issue', 'list', '--state', 'closed', '--json', 'number'])).toEqual([4]);
    expect(numbers(['issue', 'list', '--state', 'all', '--limit', '2', '--json', 'number'])).toEqual([1, 2]);
    expect(numbers(['issue', 'list', '-l', 'bug', '--json', 'number'])).toEqual([3]);
    const text = handle(state, ['issue', 'list', '--state', 'open', '--limit', '50']);
    expect(text.status).toBe(0);
    const at = '2026-01-01T00:00:00Z';
    expect(text.stdout.split('\n').filter(Boolean)).toEqual([`1\tOPEN\tIssue 1\tblackhole/backlog\t${at}`, `2\tOPEN\tIssue 2\tblackhole/backlog\t${at}`, `3\tOPEN\tIssue 3\tbug\t${at}`]);
    expect(handle(state, ['issue', 'list', '--search', 'x'])).toMatchObject({ status: UNSCRIPTED_STATUS });
    // gh ANDs a repeated --label; the fake reads one value per flag, so a repeat is unscripted, never a silent drop.
    expect(handle(state, ['issue', 'list', '-l', 'bug', '--label', 'blackhole/backlog', '--json', 'number'])).toMatchObject({ status: UNSCRIPTED_STATUS });
    expect(handle(state, ['issue', 'list', '--state', 'open', '-s', 'closed'])).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('gh api resolves the :owner/:repo placeholders to the sandbox repo', () => {
    const result = handle(seeded(2), ['api', 'repos/:owner/:repo/issues']);
    expect(result.status).toBe(0);
    expect((JSON.parse(result.stdout) as Array<{ number: number }>).map((i) => i.number)).toEqual([1, 2]);
  });

  test('pr view with no number reads the open PR of the current branch, and --json url carries its url', () => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    const view = handle(created, ['pr', 'view', '--json', 'url'], '', { branch: 'feat' });
    expect(view.status).toBe(0);
    expect(JSON.parse(view.stdout)).toEqual({ url: 'https://github.com/acme/widgets/pull/3' });
    const none = handle(created, ['pr', 'view', '--json', 'url'], '', { branch: 'other' });
    expect(none).toMatchObject({ status: 1, stderr: 'no pull requests found for branch "other"\n' });
    expect(none.write).toBeUndefined();
    expect(handle(created, ['pr', 'view', '--json', 'url'])).toMatchObject({ status: 1, stderr: 'could not determine current branch: failed to run git: not on any branch\n' });
    expect(handle(created, ['pr', 'view', 'other', '--json', 'url'], '', { branch: 'feat' })).toMatchObject({ status: 1, stderr: 'no pull requests found for branch "other"\n' });
    for (const selector of ['#3', 'https://github.com/acme/widgets/pull/77']) {
      expect(handle(created, ['pr', 'view', selector, '--json', 'url'], '', { branch: 'feat' })).toMatchObject({ status: UNSCRIPTED_STATUS });
    }
  });

  test('pr view and pr list take only the flags they map', () => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    expect(handle(created, ['pr', 'view', '3', '--json', 'number']).status).toBe(0);
    expect(handle(created, ['pr', 'list', '-s', 'open', '--json', 'number']).status).toBe(0);
    for (const argv of [['pr', 'view', '3', '--web'], ['pr', 'view', '3', '--jq', '.url'], ['pr', 'list', '--author', 'z'], ['pr', 'list', '--state', 'open', '--state', 'closed']]) {
      expect(handle(created, argv)).toMatchObject({ status: UNSCRIPTED_STATUS });
    }
  });

  test('auth status reports a logged-in account without a write, so a run-context probe sees an authenticated gh', () => {
    const res = handle(seeded(1), ['auth', 'status']);
    expect(res.status).toBe(0);
    expect(res.write).toBeUndefined();
    expect(res.stdout).toContain('Logged in to github.com');
    expect(handle(seeded(1), ['auth', 'status', '--show-token'])).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('api rate_limit answers a full core budget that gh-budget parses', () => {
    const res = handle(seeded(1), ['api', '-X', 'GET', 'rate_limit']);
    expect(res.status).toBe(0);
    expect(parseRateLimit(res.stdout)).toMatchObject({ limit: 5000, remaining: 5000 });
    expect(handle(seeded(1), ['api', 'rate_limit']).status).toBe(0);
  });

  test('a porcelain command outside the subset stays unscripted', () => {
    expect(handle(seeded(1), ['pr', 'checkout', '3'])).toMatchObject({ status: UNSCRIPTED_STATUS });
    expect(handle(seeded(1), ['issue', 'view'])).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('issue view takes one number and only --json', () => {
    for (const argv of [['issue', 'view', '1', '--comments'], ['issue', 'view', '1', '2'], ['issue', 'view', '1', '--json', 'title', '--json', 'body']]) {
      expect(handle(seeded(1), argv)).toMatchObject({ status: UNSCRIPTED_STATUS });
    }
  });

  test('a mapped flag with no value is unscripted, and a value may start with a dash', () => {
    expect(handle(seeded(1), ['issue', 'list', '--state'])).toMatchObject({ status: UNSCRIPTED_STATUS });
    expect(handle(seeded(1), ['pr', 'create', '--title', 'T', '--head', 'feat', '--body'])).toMatchObject({ status: UNSCRIPTED_STATUS });
    expect(handle(seeded(1), ['pr', 'create', '--title', 'T', '--head', 'feat', '--body', '-1 line'])).toMatchObject({ status: 0, write: { op: 'pr-create', body: '-1 line' } });
  });

  test('pr view and pr list without --json print the tab-separated text gh prints when stdout is not a terminal', () => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    const view = handle(created, ['pr', 'view', '3']);
    expect(view.status).toBe(0);
    expect(view.stdout).toBe('title:\tT\nstate:\tOPEN\nlabels:\t\nnumber:\t3\nurl:\thttps://github.com/acme/widgets/pull/3\n--\nCloses #1\n');
    expect(handle(created, ['pr', 'view'], '', { branch: 'feat' }).stdout).toBe(view.stdout);
    expect(handle(created, ['pr', 'list']).stdout).toBe('3\tT\tfeat\tOPEN\t2026-01-01T00:00:00Z\n');
  });

  test('pr merge with one method merges through the REST handler and closes the issues its body names', () => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    const merged = handle(created, ['pr', 'merge', '3', '--squash', '--delete-branch']);
    expect(merged).toMatchObject({ status: 0, write: { op: 'pr-merge', number: 3, merge_method: 'squash' } });
    expect(merged.state.prs[0].merged_at).not.toBeNull();
    expect(merged.state.issues.find((i) => i.number === 1)?.state).toBe('closed');
    expect(handle(created, ['pr', 'merge', '3', '-d', '--merge'])).toMatchObject({ status: 0, write: { merge_method: 'merge' } });
    expect(handle(created, ['pr', 'merge', '3', '--rebase'])).toMatchObject({ status: 0, write: { merge_method: 'rebase' } });
  });

  test.each([['Closes: #1', true], ['Drops the issue-close #1 note', false]])('a merged body %p closes issue 1: %p', (body, closes) => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', body, '--head', 'feat']).state;
    expect(handle(created, ['pr', 'merge', '3', '--squash']).state.issues.find((i) => i.number === 1)?.state === 'closed').toBe(closes);
  });

  test('pr merge refuses as gh does: no method when not interactive, an already merged PR, and two methods', () => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    const bare = handle(created, ['pr', 'merge', '3']);
    expect(bare).toMatchObject({ status: 1, state: created });
    expect(bare.stderr).toContain('--merge, --rebase, or --squash required when not running interactively');
    const merged = handle(created, ['pr', 'merge', '3', '--squash']).state;
    expect(handle(merged, ['pr', 'merge', '3', '--squash'])).toMatchObject({ status: 1, state: merged });
    expect(handle(created, ['pr', 'merge', '3', '--squash', '--merge'])).toMatchObject({ status: UNSCRIPTED_STATUS });
    expect(handle(created, ['pr', 'merge', '3', '--squash', '--admin'])).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('pr view takes a branch name as gh does, falls back to its merged PR, and a branch with no PR exits 1', () => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    expect(JSON.parse(handle(created, ['pr', 'view', 'feat', '--json', 'url']).stdout)).toEqual({ url: 'https://github.com/acme/widgets/pull/3' });
    const none = handle(created, ['pr', 'view', 'main', '--json', 'url']);
    expect(none).toMatchObject({ status: 1, state: created });
    expect(none.stderr).toContain('no pull requests found for branch "main"');
    const merged = handle(created, ['pr', 'merge', '3', '--squash']).state;
    expect(JSON.parse(handle(merged, ['pr', 'view', 'feat', '--json', 'number,state,mergedAt']).stdout)).toEqual({ mergedAt: '2026-01-01T00:00:00Z', number: 3, state: 'MERGED' });
  });

  test('pr edit routes --body, --title and --base to the PATCH handler and prints the PR url', () => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    const edited = handle(created, ['pr', 'edit', '3', '--body', 'Closes #1\n\nMore', '-t', 'T2']);
    expect(edited).toMatchObject({ status: 0, stdout: 'https://github.com/acme/widgets/pull/3\n', write: { op: 'pr-edit', number: 3 } });
    expect(edited.state.prs[0]).toMatchObject({ title: 'T2', body: 'Closes #1\n\nMore' });
    expect(handle(created, ['pr', 'edit', '3', '--add-label', 'x'])).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('api -f and -F build the request body as gh does, and default the method to POST', () => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    const patched = handle(created, ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/3', '-f', 'body=a=b', '--raw-field', 'title=New']);
    expect(patched.status).toBe(0);
    expect(patched.state.prs[0]).toMatchObject({ title: 'New', body: 'a=b' });
    const review = handle(created, ['api', 'repos/acme/widgets/pulls/3/reviews', '-f', 'event=APPROVE', '-F', 'body=ok']);
    expect(review).toMatchObject({ status: 0, write: { op: 'pr-review', state: 'APPROVED' } });
    expect(handle(created, ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/3', '-f', 'nokey'])).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('api -X GET sends its fields as query parameters, --input with no -X posts, and a nested field is unscripted', () => {
    const listed = handle(seeded(2), ['api', '-X', 'GET', 'repos/acme/widgets/issues', '-f', 'state=open', '-F', 'per_page=1']);
    expect(listed.status).toBe(0);
    expect((JSON.parse(listed.stdout) as unknown[]).length).toBe(1);
    const label = handle(seeded(1), ['api', 'repos/acme/widgets/labels', '--input', '-'], JSON.stringify({ name: 'phase:review', color: 'fbca04' }));
    expect(label.status).toBe(0);
    expect(label.write).toBeDefined();
    for (const key of ['labels[]=x', 'labels[0]=x']) {
      expect(handle(seeded(1), ['api', 'repos/acme/widgets/issues/1/labels', '-f', key])).toMatchObject({ status: UNSCRIPTED_STATUS });
    }
  });

  test('pr checks reports gh\'s "no checks" exit 1 when the head has none, and buckets the ones it has', () => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    const none = handle(created, ['pr', 'checks', '3']);
    expect(none).toMatchObject({ status: 1, stdout: '' });
    expect(none.stderr).toContain("no checks reported on the 'feat' branch");
    const sha = prRow(created.prs[0], created.repo).head.sha;
    const failing: ForgeState = { ...created, checkRuns: { [sha]: [{ id: 1, name: 'verify', status: 'completed', conclusion: 'failure', started_at: null }] } };
    expect(handle(failing, ['pr', 'checks', '3'])).toMatchObject({ status: 1, stdout: 'verify\tfail\t0\t\n' });
    const pending: ForgeState = { ...created, statuses: { [sha]: [{ context: 'lint', state: 'pending' }] } };
    expect(handle(pending, ['pr', 'checks', '3'])).toMatchObject({ status: 8, stdout: 'lint\tpending\t0\t\n' });
    const run = (conclusion: string) => ({ id: 1, name: 'verify', status: 'completed', conclusion, started_at: null });
    expect(handle({ ...created, checkRuns: { [sha]: [run('cancelled')] } }, ['pr', 'checks', '3'])).toMatchObject({ status: 1, stdout: 'verify\tcancel\t0\t\n' });
    expect(handle({ ...created, checkRuns: { [sha]: [run('neutral')] } }, ['pr', 'checks', '3'])).toMatchObject({ status: 0, stdout: 'verify\tskipping\t0\t\n' });
  });

  test('pr create records the head the origin holds, and an open PR follows its branch on a later call', () => {
    const heads: Record<string, string> = { feat: 'a'.repeat(40) };
    const ctx = { headSha: (ref: string) => heads[ref] };
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat'], '', ctx).state;
    expect(created.prs[0].head?.sha).toBe('a'.repeat(40));
    heads.feat = 'b'.repeat(40);
    const view = handle(created, ['pr', 'view', '3', '--json', 'headRefOid'], '', ctx);
    expect(JSON.parse(view.stdout).headRefOid).toBe('b'.repeat(40));
    expect(view.state.prs[0].head?.sha).toBe('b'.repeat(40));
    expect(handle(view.state, ['pr', 'view', '3', '--json', 'headRefOid'], '', ctx).state).toBe(view.state);
    const unread = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    expect(unread.prs[0].head?.sha).toMatch(/^[0-9a-f]{40}$/);
  });

  test('a merge goes through the context onto the origin and logs its base and sha; a conflict or an origin failure refuses it', () => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    const asked: unknown[] = [];
    const merge = (pr: unknown) => { asked.push(pr); return { sha: 'c'.repeat(40) }; };
    const merged = handle(created, ['pr', 'merge', '3', '--squash'], '', { merge });
    expect(merged).toMatchObject({ status: 0, write: { op: 'pr-merge', number: 3, merge_method: 'squash', base: 'main', merge_sha: 'c'.repeat(40) } });
    expect(asked).toEqual([{ number: 3, title: 'T', base: 'main', head: 'feat', method: 'squash' }]);
    const conflict = handle(created, ['pr', 'merge', '3', '--squash'], '', { merge: () => ({ conflict: true as const }) });
    expect(conflict).toMatchObject({ status: 1, state: created });
    expect(conflict.stderr).toContain('not mergeable (HTTP 405)');
    expect(conflict.write).toBeUndefined();
    const failed = handle(created, ['pr', 'merge', '3', '--squash'], '', { merge: () => ({ failed: 'head branch feat is not on the origin' }) });
    expect(failed).toMatchObject({ status: 1, state: created, write: { op: 'pr-merge-failed', number: 3, reason: 'head branch feat is not on the origin' } });
    expect(failed.stderr).toContain('head branch feat is not on the origin (HTTP 500)');
    expect(handle(created, ['pr', 'merge', '3', '--squash']).write).toEqual({ op: 'pr-merge', number: 3, merge_method: 'squash' });
  });

  test('pr diff prints the diff the context reads from git, and is unscripted without one', () => {
    const created = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    const asked: string[][] = [];
    const ctx = { diff: (base: string, head: string) => { asked.push([base, head]); return 'diff --git a/x b/x\n'; } };
    expect(handle(created, ['pr', 'diff', '3'], '', ctx)).toMatchObject({ status: 0, stdout: 'diff --git a/x b/x\n' });
    expect(asked).toEqual([['main', 'feat']]);
    expect(handle(created, ['pr', 'diff', '3'])).toMatchObject({ status: UNSCRIPTED_STATUS });
    expect(handle(created, ['pr', 'diff', '9'], '', ctx)).toMatchObject({ status: 1 });
  });

  test('workflow jobs and raw job logs (with --allow-escape-sequences) are served', () => {
    const state: ForgeState = {
      ...seeded(1),
      workflowJobs: { '501': [{ id: 601, name: 'Verify', conclusion: 'failure', run_id: 501 }] },
      jobLogs: { '601': 'FAIL src/shared.test.ts\n' },
    };
    const jobs = handle(state, ['api', 'repos/acme/widgets/actions/runs/501/jobs?per_page=100']);
    expect(jobs.status).toBe(0);
    expect(JSON.parse(jobs.stdout)).toEqual({ jobs: [{ id: 601, name: 'Verify', conclusion: 'failure', run_id: 501 }] });

    const log = handle(state, ['api', '--allow-escape-sequences', 'repos/acme/widgets/actions/jobs/601/logs']);
    expect(log.status).toBe(0);
    expect(log.stdout).toBe('FAIL src/shared.test.ts\n');

    const missing = handle(state, ['api', '--allow-escape-sequences', 'repos/acme/widgets/actions/jobs/999/logs']);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/HTTP 404/);
  });

  test('body_pad_bytes expands issue and PR payloads past 1 MiB without adding extra row keys', () => {
    const state: ForgeState = {
      repo: 'acme/widgets',
      issues: Array.from({ length: 10 }, (_, i) => ({ number: i + 1, title: `Issue ${i + 1}`, body: 'Summary', body_pad_bytes: 120_000 })),
      prs: Array.from({ length: 10 }, (_, i) => ({ number: 101 + i, title: `PR ${i + 1}`, body: `Closes #${i + 1}`, body_pad_bytes: 120_000 })),
    };
    const issuesRes = handle(state, ['api', '-X', 'GET', 'repos/acme/widgets/issues?state=open&per_page=100&page=1']);
    expect(issuesRes.status).toBe(0);
    expect(Buffer.byteLength(issuesRes.stdout)).toBeGreaterThan(1024 * 1024);
    const firstIssue = JSON.parse(issuesRes.stdout)[0] as Record<string, unknown>;
    expect(Object.keys(firstIssue).sort()).toEqual([...ISSUE_ROW_KEYS].sort());

    const prsRes = handle(state, ['api', '-X', 'GET', 'repos/acme/widgets/pulls?state=open&per_page=100&page=1']);
    expect(prsRes.status).toBe(0);
    expect(Buffer.byteLength(prsRes.stdout)).toBeGreaterThan(1024 * 1024);
    const firstPr = JSON.parse(prsRes.stdout)[0] as Record<string, unknown>;
    expect(Object.keys(firstPr).sort()).toEqual(PR_ROW_KEYS.filter((k) => k !== 'mergeable').sort());
  });
});

describe('handle: the gh forms the live mini-campaign uses', () => {
  const withPr = (): ForgeState => handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'blackhole/issue-1']).state;

  test('every gh argv a k=3 attestation logged as unscripted is answered', () => {
    const state = withPr();
    const sha = prRow(state.prs[0], state.repo).head.sha;
    const logged = [
      ['pr', 'list', '--repo', 'acme/widgets', '--head', 'blackhole/issue-1'],
      ['pr', 'list', '--repo', 'acme/widgets', '--head', 'blackhole/issue-2', '--state', 'all'],
      ['pr', 'view', '--json', 'url'],
      ['pr', 'merge', '--help'],
      ['pr', 'view', '3', '--json', 'headRefOid', '-q', '.headRefOid'],
      ['pr', 'merge', '3', '--squash', '--match-head-commit', sha],
    ];
    const statuses = logged.map((argv) => handle(state, argv).status);
    // The branchless view exits 1 the way gh does on a detached HEAD; every other form succeeds.
    expect(statuses).toEqual([0, 0, 1, 0, 0, 0]);
  });

  test('pr view and pr list --json print only the named fields, keys sorted, in gh\'s shape', () => {
    const state = withPr();
    const sha = prRow(state.prs[0], state.repo).head.sha;
    const view = handle(state, ['pr', 'view', '3', '--json', 'url,state,headRefOid,number']).stdout;
    expect(view).toBe(`${JSON.stringify({ headRefOid: sha, number: 3, state: 'OPEN', url: 'https://github.com/acme/widgets/pull/3' })}\n`);
    expect(JSON.parse(handle(state, ['pr', 'list', '--json', 'headRefName,baseRefName,isDraft,mergedAt,isCrossRepository']).stdout)).toEqual([
      { baseRefName: 'main', headRefName: 'blackhole/issue-1', isCrossRepository: false, isDraft: false, mergedAt: null },
    ]);
    const labelled: ForgeState = { ...state, prs: [{ ...state.prs[0], labels: ['bug'] }] };
    expect(JSON.parse(handle(labelled, ['pr', 'view', '3', '--json', 'labels']).stdout).labels).toEqual([{ id: expect.stringMatching(/^LA_[0-9a-f]{16}$/), name: 'bug', description: '', color: 'EDEDED' }]);
  });

  test('a --json field gh does not name, or one the fake does not model, leaves the call unscripted', () => {
    for (const json of ['head', 'merged_at', 'number,reviews', 'comments', 'assignees']) {
      expect(handle(withPr(), ['pr', 'view', '3', '--json', json])).toMatchObject({ status: UNSCRIPTED_STATUS, write: { op: 'unscripted', kind: 'read' } });
    }
    expect(handle(seeded(1), ['issue', 'view', '1', '--json', 'comments'])).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('mergeable and mergeStateStatus are gh\'s words where the state settles them, and unscripted where branch protection would', () => {
    const view = (pr: Partial<ForgeState['prs'][number]>, json = 'mergeable,mergeStateStatus') => {
      const state = withPr();
      return handle({ ...state, prs: [{ ...state.prs[0], ...pr }] }, ['pr', 'view', '3', '--json', json]);
    };
    expect(JSON.parse(view({}).stdout)).toEqual({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' });
    expect(JSON.parse(view({ draft: true }).stdout)).toEqual({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' });
    expect(JSON.parse(view({ mergeable: false }).stdout)).toEqual({ mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' });
    expect(JSON.parse(view({ mergeable: true, draft: true }).stdout)).toEqual({ mergeable: 'MERGEABLE', mergeStateStatus: 'DRAFT' });
    expect(view({ mergeable: false, draft: true })).toMatchObject({ status: UNSCRIPTED_STATUS });
    expect(JSON.parse(view({ mergeable: true }, 'mergeable').stdout)).toEqual({ mergeable: 'MERGEABLE' });
    expect(view({ mergeable: true })).toMatchObject({ status: UNSCRIPTED_STATUS });
    expect(view({ state: 'closed', merged_at: '2026-01-02T00:00:00Z' })).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('pr list reports the mergeability GraphQL gives gh, which the REST rows behind it leave out', () => {
    const state = withPr();
    const prs = [{ mergeable: false }, { mergeable: true }, {}].map((pr, i) => ({ ...state.prs[0], number: 3 + i, ...pr }));
    const list = (rows: ForgeState['prs'], json: string) => handle({ ...state, prs: rows }, ['pr', 'list', '--json', json]);
    expect(JSON.parse(list(prs, 'number,mergeable').stdout)).toEqual([
      { number: 3, mergeable: 'CONFLICTING' },
      { number: 4, mergeable: 'MERGEABLE' },
      { number: 5, mergeable: 'UNKNOWN' },
    ]);
    expect(JSON.parse(list([prs[0], prs[2]], 'mergeable,mergeStateStatus').stdout)).toEqual([
      { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' },
      { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' },
    ]);
    expect(list(prs, 'mergeStateStatus')).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('statusCheckRollup renders the head\'s check runs and commit statuses as gh\'s CheckRun and StatusContext items', () => {
    const state = withPr();
    const sha = prRow(state.prs[0], state.repo).head.sha;
    const checked: ForgeState = {
      ...state,
      checkRuns: { [sha]: [{ id: 1, name: 'test', status: 'completed', conclusion: 'success', started_at: '2026-01-02T00:00:00Z' }, { id: 2, name: 'lint', status: 'in_progress', conclusion: null }] },
      statuses: { [sha]: [{ context: 'ci/legacy', state: 'pending' }] },
    };
    const rollup = JSON.parse(handle(checked, ['pr', 'view', '3', '--json', 'statusCheckRollup']).stdout).statusCheckRollup;
    expect(rollup).toEqual([
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-01-02T00:00:00Z', completedAt: '2026-01-02T00:00:00Z', detailsUrl: '', workflowName: '' },
      { __typename: 'CheckRun', name: 'lint', status: 'IN_PROGRESS', conclusion: '', startedAt: '0001-01-01T00:00:00Z', completedAt: '0001-01-01T00:00:00Z', detailsUrl: '', workflowName: '' },
      { __typename: 'StatusContext', context: 'ci/legacy', state: 'PENDING', startedAt: '0001-01-01T00:00:00Z', targetUrl: '' },
    ]);
    expect(handle(checked, ['pr', 'view', '3', '--json', 'statusCheckRollup']).stdout).toContain(
      '{"__typename":"CheckRun","completedAt":"2026-01-02T00:00:00Z","conclusion":"SUCCESS","detailsUrl":"","name":"test","startedAt":"2026-01-02T00:00:00Z","status":"COMPLETED","workflowName":""}',
    );
    expect(JSON.parse(handle(state, ['pr', 'list', '--json', 'statusCheckRollup']).stdout)).toEqual([{ statusCheckRollup: [] }]);
  });

  test('files and commits come from the origin between the base and the head, the base frozen at merge, and are unscripted without one', () => {
    const asked: string[] = [];
    const ctx: ForgeContext = {
      headSha: (ref) => (ref === 'main' ? 'base-sha-1' : undefined),
      files: (base, head) => (asked.push(`files ${base}...${head}`), [{ path: 'a.ts', additions: 2, deletions: 1 }]),
      commits: (base, head) => (asked.push(`commits ${base}..${head}`), []),
    };
    const state = withPr();
    const sha = prRow(state.prs[0], state.repo).head.sha;
    expect(JSON.parse(handle(state, ['pr', 'view', '3', '--json', 'files,commits'], '', ctx).stdout)).toEqual({ commits: [], files: [{ path: 'a.ts', additions: 2, deletions: 1 }] });
    expect(asked).toEqual([`commits main..${sha}`, `files main...${sha}`]);
    const merged = handle(state, ['pr', 'merge', '3', '--merge'], '', ctx).state;
    expect(merged.prs[0].base_sha_at_merge).toBe('base-sha-1');
    asked.length = 0;
    expect(handle(merged, ['pr', 'list', '--state', 'merged', '--json', 'number,files,mergedAt'], '', ctx).status).toBe(0);
    expect(asked).toEqual([`files base-sha-1...${sha}`]);
    expect(handle(state, ['pr', 'view', '3', '--json', 'files'])).toMatchObject({ status: UNSCRIPTED_STATUS });
    const seededMerged: ForgeState = { ...state, prs: [{ ...state.prs[0], state: 'closed', merged_at: '2026-01-02T00:00:00Z' }] };
    expect(handle(seededMerged, ['pr', 'view', '3', '--json', 'files,commits'], '', ctx)).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('pr list --state merged lists only the merged PRs, and --state closed both closed and merged ones', () => {
    const created = handle(withPr(), ['pr', 'create', '--title', 'U', '--body', 'x', '--head', 'feat-2']).state;
    const merged = handle(created, ['pr', 'merge', '3', '--squash']).state;
    const closed: ForgeState = { ...merged, prs: merged.prs.map((p) => (p.number === 4 ? { ...p, state: 'closed' } : p)) };
    const numbers = (st: string) => (JSON.parse(handle(closed, ['pr', 'list', '--state', st, '--json', 'number']).stdout) as Array<{ number: number }>).map((p) => p.number);
    expect(numbers('merged')).toEqual([3]);
    expect(numbers('closed')).toEqual([3, 4]);
    const limited = (argv: string[]) => (JSON.parse(handle(closed, argv).stdout) as Array<{ number: number }>).map((p) => p.number);
    expect(limited(['pr', 'list', '--state', 'merged', '--json', 'number,mergedAt', '--limit', '100'])).toEqual([3]);
    expect(limited(['pr', 'list', '--state', 'closed', '--json', 'number', '-L', '1'])).toEqual([3]);
    expect(handle(closed, ['pr', 'list', '--limit', '0'])).toMatchObject({ status: UNSCRIPTED_STATUS });
    // --limit counts merged PRs only: with the older PR closed unmerged, the newer merged one is still listed.
    const olderClosed: ForgeState = { ...closed, prs: closed.prs.map((p) => (p.number === 3 ? { ...p, merged_at: null } : p.number === 4 ? { ...p, merged_at: '2026-01-02T00:00:00Z' } : p)) };
    expect((JSON.parse(handle(olderClosed, ['pr', 'list', '--state', 'merged', '--json', 'number', '--limit', '1']).stdout) as Array<{ number: number }>).map((p) => p.number)).toEqual([4]);
    expect(handle(closed, ['pr', 'list', '--state', 'merged']).stdout).toBe(`3\tT\tblackhole/issue-1\tMERGED\t2026-01-01T00:00:00Z\n`);
  });

  test('issue view and issue list --json project to gh\'s fields, with gh\'s state word', () => {
    const milestone = { number: 2, title: 'M2' };
    const state: ForgeState = { ...seeded(1), issues: [{ ...seeded(1).issues[0], milestone }, seeded(1).issues[1]] };
    expect(JSON.parse(handle(state, ['issue', 'list', '--state', 'all', '--json', 'number,state']).stdout)).toEqual([{ number: 1, state: 'OPEN' }, { number: 2, state: 'CLOSED' }]);
    expect(JSON.parse(handle(state, ['issue', 'view', '1', '--json', 'milestone,url']).stdout)).toEqual({ milestone: { number: 2, title: 'M2', description: '', dueOn: null }, url: 'https://github.com/acme/widgets/issues/1' });
    const titled: ForgeState = { ...state, issues: [{ ...state.issues[0], milestone: { title: 'M2' } }] };
    expect(handle(titled, ['issue', 'view', '1', '--json', 'milestone'])).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('-q and --jq print a plain .field path raw, and leave any other filter unscripted', () => {
    const state = withPr();
    const sha = prRow(state.prs[0], state.repo).head.sha;
    expect(handle(state, ['pr', 'view', '3', '--json', 'headRefOid', '-q', '.headRefOid'])).toMatchObject({ status: 0, stdout: `${sha}\n` });
    expect(handle(state, ['pr', 'view', '3', '--json', 'baseRefName', '--jq', '.baseRefName'])).toMatchObject({ status: 0, stdout: 'main\n' });
    expect(handle(seeded(1), ['issue', 'view', '1', '--json', 'title', '-q', '.title'])).toMatchObject({ status: 0, stdout: 'Issue 1\n' });
    expect(handle(state, ['pr', 'view', '3', '--json', 'number', '-q', '.number'])).toMatchObject({ status: 0, stdout: '3\n' });
    expect(handle(state, ['pr', 'list', '--json', 'number', '-q', '.[].number'])).toMatchObject({ status: UNSCRIPTED_STATUS });
    expect(handle(state, ['pr', 'view', '3', '--json', 'number', '-q', '.number | tostring'])).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('-q on a field gh names but the fake does not model, or on a REST-only name gh rejects, stays unscripted', () => {
    const state = withPr();
    for (const [json, filter] of [['reviews', '.reviews'], ['head', '.head.sha'], ['number', '.number'], ['statusCheckRollup', '.statusCheckRollup']]) {
      expect(handle(state, ['pr', 'view', '3', '--json', json, '-q', filter]).status).toBe(json === 'reviews' || json === 'head' ? UNSCRIPTED_STATUS : 0);
    }
  });

  test('-q reads only the fields --json named, as gh does, so a field the call forgot to request prints an empty line', () => {
    const state = withPr();
    expect(handle(state, ['pr', 'view', '3', '--json', 'number', '-q', '.state'])).toMatchObject({ status: 0, stdout: '\n' });
    expect(handle(state, ['pr', 'view', '3', '--json', 'number', '-q', '.constructor'])).toMatchObject({ status: 0, stdout: '\n' });
    expect(handle(state, ['pr', 'view', '3', '--json', 'number', '-q', '.state.x'])).toMatchObject({ status: 0, stdout: '\n' });
    expect(handle(state, ['pr', 'view', '3', '-q', '.number'])).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('without a host jq, a path that would index an array or a scalar is unscripted, not a guessed null', () => {
    const state = withPr();
    for (const filter of ['.labels.name', '.number.x', '.state.x']) {
      expect(handle(state, ['pr', 'view', '3', '--json', 'number,labels,state', '-q', filter])).toMatchObject({ status: UNSCRIPTED_STATUS });
    }
    const patched = handle(state, ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/3', '-f', 'body=x', '--jq', '.labels.name']);
    expect(patched).toMatchObject({ status: UNSCRIPTED_STATUS, state });
  });

  test('state is gh\'s word: OPEN, then MERGED once merged, and OPEN on an issue', () => {
    const state = withPr();
    const stateOf = (s: ForgeState) => handle(s, ['pr', 'view', '3', '--json', 'state', '-q', '.state']).stdout;
    expect(stateOf(state)).toBe('OPEN\n');
    expect(stateOf(handle(state, ['pr', 'merge', '3', '--squash']).state)).toBe('MERGED\n');
    expect(JSON.parse(handle(state, ['pr', 'list', '--json', 'state']).stdout)[0].state).toBe('OPEN');
    expect(handle(state, ['issue', 'view', '1', '--json', 'state', '-q', '.state']).stdout).toBe('OPEN\n');
  });

  test('the REST head filter matches owner:ref only, and a bare ref is unscripted', () => {
    const numbers = (q: string) => (JSON.parse(handle(withPr(), ['api', `repos/acme/widgets/pulls?head=${q}`]).stdout) as Array<{ number: number }>).map((p) => p.number);
    expect(numbers('acme:blackhole/issue-1')).toEqual([3]);
    expect(numbers('nobody:blackhole/issue-1')).toEqual([]);
    expect(handle(withPr(), ['api', 'repos/acme/widgets/pulls?head=blackhole/issue-1'])).toMatchObject({ status: UNSCRIPTED_STATUS });
  });

  test('pr list --head keeps only the PRs of that branch', () => {
    const state = handle(withPr(), ['pr', 'create', '--title', 'U', '--body', 'Closes #1', '--head', 'blackhole/issue-9']).state;
    const numbers = (argv: string[]) => (JSON.parse(handle(state, argv).stdout) as Array<{ number: number }>).map((p) => p.number);
    expect(numbers(['pr', 'list', '--head', 'blackhole/issue-9', '--json', 'number'])).toEqual([4]);
    expect(numbers(['pr', 'list', '-H', 'blackhole/issue-1', '--state', 'all', '--json', 'number'])).toEqual([3]);
    expect(numbers(['pr', 'list', '--head', 'nope', '--json', 'number'])).toEqual([]);
  });

  test('pr merge --match-head-commit merges on the head sha and refuses any other', () => {
    const state = withPr();
    const sha = prRow(state.prs[0], state.repo).head.sha;
    const stale = handle(state, ['pr', 'merge', '3', '--squash', '--match-head-commit', 'f'.repeat(40)]);
    expect(stale).toMatchObject({ status: 1, stderr: 'gh: Head branch was modified (HTTP 409)\n' });
    expect(stale.write).toBeUndefined();
    const merged = handle(state, ['pr', 'merge', '3', '--squash', '--match-head-commit', sha]);
    expect(merged.status).toBe(0);
    expect(merged.write).toMatchObject({ op: 'pr-merge', number: 3, merge_method: 'squash' });
    // gh treats an empty value as unset, so an unset shell variable merges rather than refusing.
    expect(handle(state, ['pr', 'merge', '3', '--squash', '--match-head-commit', '']).status).toBe(0);
  });

  test('pr view, checks and diff with no number and no current branch fail the way gh does on a detached HEAD', () => {
    for (const verb of ['view', 'checks', 'diff']) {
      const result = handle(withPr(), ['pr', verb]);
      expect(result).toMatchObject({ status: 1, stderr: 'could not determine current branch: failed to run git: not on any branch\n' });
      expect(result.write).toBeUndefined();
    }
  });

  test('--help on a mapped pr or issue command prints its usage and changes nothing', () => {
    const state = withPr();
    const help = handle(state, ['pr', 'merge', '--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('gh pr merge');
    expect(help.stdout).toContain('--match-head-commit');
    expect(help.write).toBeUndefined();
    expect(handle(state, ['pr', 'frobnicate', '--help'])).toMatchObject({ status: UNSCRIPTED_STATUS });
    const edit = handle(state, ['pr', 'edit', '3', '--body', '--help']);
    expect(edit.status).toBe(0);
    expect(edit.write).toMatchObject({ op: 'pr-edit' });
    expect(handle(state, ['pr', 'view', '3', '-R', '--help'])).toMatchObject({ status: UNSCRIPTED_STATUS });
    expect(handle(state, ['pr', 'edit', '3', '--', '--help'])).toMatchObject({ status: UNSCRIPTED_STATUS, write: { op: 'unscripted', kind: 'write' } });
    const switchHelp = handle(state, ['pr', 'merge', '3', '--squash', '--help']);
    expect(switchHelp.status).toBe(0);
    expect(switchHelp.stdout).toContain('gh pr merge');
    expect(switchHelp.write).toBeUndefined();
  });
});

describe('handle: unscripted calls are classed read or write, and --jq runs through the host jq', () => {
  const withPr = (): ForgeState => handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'blackhole/issue-1']).state;
  /** A stand-in for the host jq: echoes the filter and its input so a test sees what reached it. */
  const echoJq: ForgeContext['jq'] = (filter, json) => ({ ok: true, out: `${filter} <- ${json.trim()}\n` });

  test('forgeCallKind calls only a provable read a read', () => {
    const reads = [['pr', 'list', '--search', 'x'], ['issue', 'view', '1'], ['pr', 'merge', '--help'], ['api', 'repos/acme/widgets/contents/x'], ['api', '-X', 'GET', 'repos/acme/widgets/pulls'], ['auth', 'status'], ['search', 'issues', 'x']];
    const writes = [['pr', 'close', '3'], ['issue', 'comment', '1', '--body', 'x'], ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/3'], ['api', '-f', 'a=b', 'repos/acme/widgets/issues'], ['api', '--input', '-', 'repos/acme/widgets/issues'], ['frob']];
    expect(reads.map(forgeCallKind)).toEqual(reads.map(() => 'read'));
    expect(writes.map(forgeCallKind)).toEqual(writes.map(() => 'write'));
  });

  test('forgeCallKind fails closed on gh api flag spellings it does not allowlist', () => {
    const reads = [
      ['api', 'repos/acme/widgets/pulls', '--paginate', '--jq', '.[].number'],
      ['api', '--method', 'head', 'repos/acme/widgets'],
      ['api', '-H', 'Accept: x', 'repos/acme/widgets/pulls'],
      ['api', '-X', 'GET', 'search/issues', '-f', 'q=repo:acme/widgets is:pr'],
      ['api', 'repos/acme/widgets/pulls', '-F', 'per_page=100', '--method', 'GET'],
    ];
    const writes = [
      ['api', 'repos/acme/widgets/pulls/5/merge', '--method=PUT'],
      ['api', 'repos/acme/widgets/issues/1/labels/x', '--method=DELETE'],
      ['api', 'repos/acme/widgets/pulls/5', '-XPATCH'],
      ['api', 'repos/acme/widgets/issues/1/comments', '--raw-field=body=hello'],
      ['api', 'repos/acme/widgets/issues/1/comments', '--field=body=hello'],
      ['api', 'repos/acme/widgets/issues/1/comments', '-fbody=x'],
      ['api', 'repos/acme/widgets/issues', '--input=body.json'],
      ['api', '-X', 'GET', 'repos/acme/widgets/issues', '--input', 'body.json'],
      ['api', 'repos/acme/widgets/issues/1/comments', '-f', 'body=x'],
      ['api', 'repos/acme/widgets/issues', 'extra'],
      ['issue', 'comment', '1', '--body', '--help'],
    ];
    expect(reads.map(forgeCallKind)).toEqual(reads.map(() => 'read'));
    expect(writes.map(forgeCallKind)).toEqual(writes.map(() => 'write'));
    expect(handle(withPr(), ['api', 'repos/acme/widgets/pulls/5/merge', '--method=PUT']).write).toMatchObject({ op: 'unscripted', kind: 'write' });
  });

  test('an unscripted call logs its kind', () => {
    expect(handle(withPr(), ['pr', 'list', '--search', 'x']).write).toMatchObject({ op: 'unscripted', kind: 'read' });
    expect(handle(withPr(), ['pr', 'close', '3']).write).toMatchObject({ op: 'unscripted', kind: 'write' });
  });

  test('with a host jq, any filter on a view or list of modeled fields is answered through it', () => {
    const state = withPr();
    const view = handle(state, ['pr', 'view', '3', '--json', 'number,state,baseRefName,headRefOid', '-q', '[.number,.state]'], '', { jq: echoJq });
    expect(view.status).toBe(0);
    expect(view.stdout.startsWith('[.number,.state] <- {')).toBe(true);
    expect(view.stdout).toContain('"state":"OPEN"');
    const list = handle(state, ['pr', 'list', '--json', 'number', '--jq', '.[].number'], '', { jq: echoJq });
    expect(list.stdout.startsWith('.[].number <- [')).toBe(true);
    const issues = handle(state, ['issue', 'list', '--json', 'number,state', '-q', '.[].state'], '', { jq: echoJq });
    expect(issues.stdout).toContain('"state":"OPEN"');
  });

  test('with a host jq, --json naming a field the fake cannot derive is still an unscripted read', () => {
    const result = handle(withPr(), ['pr', 'view', '3', '--json', 'files', '-q', '.files[].path'], '', { jq: echoJq });
    expect(result).toMatchObject({ status: UNSCRIPTED_STATUS, write: { op: 'unscripted', kind: 'read' } });
  });

  test('gh api --jq applies the write, then filters its REST answer through jq', () => {
    const result = handle(withPr(), ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/3', '-f', 'body=Closes #1', '--jq', '.number'], '', { jq: echoJq });
    expect(result.status).toBe(0);
    expect(result.write).toMatchObject({ op: 'pr-edit', number: 3 });
    expect(result.stdout.startsWith('.number <- {')).toBe(true);
  });

  test('a jq error exits 1 with its message, and a write it followed still lands', () => {
    const failing: ForgeContext['jq'] = () => ({ ok: false, err: 'jq: error: boom\n' });
    const result = handle(withPr(), ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/3', '-f', 'body=x', '-q', '.nope | boom'], '', { jq: failing });
    expect(result).toMatchObject({ status: 1, stdout: '', stderr: 'jq: error: boom\n', write: { op: 'pr-edit' } });
  });

  test('without a host jq, gh api --jq answers a plain path and leaves any other filter unscripted before writing', () => {
    const state = withPr();
    expect(handle(state, ['api', 'repos/acme/widgets/pulls/3', '--jq', '.head.ref'])).toMatchObject({ status: 0, stdout: 'blackhole/issue-1\n' });
    const write = handle(state, ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/3', '-f', 'body=x', '--jq', '.number, .body']);
    expect(write).toMatchObject({ status: UNSCRIPTED_STATUS, write: { op: 'unscripted', kind: 'write' } });
    expect(write.state.prs[0].body).toBe('Closes #1');
  });

  test('gh api rejects repeated or dangling --jq/-q flags and valueless or repeated -X with UNSCRIPTED_STATUS', () => {
    const state = seeded(1);
    const malformed = [
      ['api', 'repos/acme/widgets/issues/1', '-q', '.number', '-q', '.title'],
      ['api', 'repos/acme/widgets/issues/1', '--jq', '.number', '-q', '.title'],
      ['api', 'repos/acme/widgets/issues/1', '-q', '.number', '--jq'],
      ['api', 'repos/acme/widgets/issues/1', '--jq'],
      ['api', 'repos/acme/widgets/issues/1', '-q'],
      ['api', 'repos/acme/widgets/issues/1', '--jq', '-q', 'EXTRA'],
      ['api', 'repos/acme/widgets/issues/1', '-X'],
      ['api', '-X', '', 'repos/acme/widgets/issues/1'],
      ['api', '-X', 'GET', '-X', 'POST', 'repos/acme/widgets/issues/1'],
      ['api', 'repos/acme/widgets/issues/1', '-X', '-q'],
    ];
    for (const argv of malformed) {
      expect(handle(state, argv)).toMatchObject({ status: UNSCRIPTED_STATUS });
      expect(handle(state, argv, '', { jq: echoJq })).toMatchObject({ status: UNSCRIPTED_STATUS });
    }
    expect(parseArgv(['api', 'repos/acme/widgets/issues/1', '-X'])).toBeNull();
    expect(parseArgv(['api', '-X', '', 'repos/acme/widgets/issues/1'])).toBeNull();
    expect(parseArgv(['api', '-X', 'GET', '-X', 'POST', 'repos/acme/widgets/issues/1'])).toBeNull();
    expect(parseArgv(['api', 'repos/acme/widgets/issues/1', '-q', '.number', '-q', '.title'])).toBeNull();
    expect(parseArgv(['api', 'repos/acme/widgets/issues/1', '--jq'])).toBeNull();
    const withPull = withPr();
    const refusedWrite = handle(withPull, ['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/3', '-f', 'body=mutated', '-q', '.number', '-q', '.body'], '', { jq: echoJq });
    expect(refusedWrite).toMatchObject({ status: UNSCRIPTED_STATUS, state: withPull });
  });
});

describe('the gh shim runs --jq through the host jq', () => {
  const hasJq = spawnSync('jq', ['--version']).status === 0;
  test.skipIf(!hasJq)('a jq expression over a modeled view prints what gh would', async () => {
    const state = handle(seeded(1), ['pr', 'create', '--title', 'T', '--body', 'Closes #1', '--head', 'feat']).state;
    await withShim(state, async () => {
      const res = spawnSync('gh', ['pr', 'view', '3', '--json', 'number,state,headRefName', '-q', '[.number,.state,.headRefName]'], { env: process.env, encoding: 'utf8' });
      expect(res.status).toBe(0);
      expect(res.stdout).toBe('[3,"OPEN","feat"]\n');
      const title = spawnSync('gh', ['api', 'repos/acme/widgets/pulls/3', '--jq', '.title + " #" + (.number|tostring)'], { env: process.env, encoding: 'utf8' });
      expect(title.stdout).toBe('T #3\n');
      const labels = spawnSync('gh', ['issue', 'view', '1', '--json', 'title,body,labels', '--jq', '.title + "|" + ([.labels[].name] | join(","))'], { env: process.env, encoding: 'utf8' });
      expect(labels.stdout).toBe('Issue 1|blackhole/backlog\n');
      // gh prints a null result as an empty line, where jq -r prints `null`.
      const unset = spawnSync('gh', ['pr', 'view', '3', '--json', 'number', '-q', '.state, .number'], { env: process.env, encoding: 'utf8' });
      expect(unset.stdout).toBe('\n3\n');
      const commented = spawnSync('gh', ['pr', 'view', '3', '--json', 'number', '-q', '.number # the PR'], { env: process.env, encoding: 'utf8' });
      expect(commented.stdout).toBe('3\n');
    });
  });
});
