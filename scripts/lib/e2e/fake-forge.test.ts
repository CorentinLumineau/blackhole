import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { GitHubForgeAdapter } from '../forge-adapter/github.ts';
import { makeTempDir } from '../fs.ts';
import { ISSUE_ROW_KEYS, PR_ROW_KEYS, UNSCRIPTED_STATUS, handle, issueRow, prRow, type ForgeState } from './fake-forge.ts';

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

  test('an unsupported call exits 97, is logged, and surfaces as an adapter error', async () => {
    await withShim({ ...seeded(1), prs: [{ number: 9, title: 'PR' }] }, async ({ logPath }) => {
      const adapter = new GitHubForgeAdapter('acme/widgets');
      await expect(adapter.prChecks(9)).rejects.toThrow(/unscripted argv: api -X GET repos\/acme\/widgets\/commits/);
      expect(logLines(logPath)[0]).toMatchObject({ op: 'unscripted' });
    });
  });
});

describe('handle', () => {
  test('exits UNSCRIPTED_STATUS for an argv outside the supported subset', () => {
    const result = handle(seeded(1), ['api', '-X', 'GET', 'repos/acme/widgets/actions/runs']);
    expect(result.status).toBe(UNSCRIPTED_STATUS);
    expect(result.stderr).toContain('e2e fake forge: unscripted argv: api -X GET repos/acme/widgets/actions/runs');
  });

  test('labels are added and removed on the issue', () => {
    const added = handle(seeded(1), ['api', '-X', 'POST', 'repos/acme/widgets/issues/1/labels', '--input', '-'], JSON.stringify({ labels: ['in-progress:claude'] }));
    expect(added.write).toEqual({ op: 'label-add', number: 1, labels: ['in-progress:claude'] });
    const removed = handle(added.state, ['api', '-X', 'DELETE', 'repos/acme/widgets/issues/1/labels/in-progress%3Aclaude']);
    expect(removed.write).toEqual({ op: 'label-remove', number: 1, label: 'in-progress:claude' });
    expect(JSON.parse(handle(removed.state, ['api', '-X', 'GET', 'repos/acme/widgets/issues/1']).stdout).labels).toEqual([{ name: 'blackhole/backlog' }]);
  });

  test('a missing issue is a 404 the adapter can recognise', () => {
    const result = handle(seeded(1), ['api', '-X', 'GET', 'repos/acme/widgets/issues/99']);
    expect(result).toMatchObject({ status: 1 });
    expect(result.stderr).toMatch(/HTTP 404/);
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

  test('fails when a recorded key is renamed', () => {
    const { updated_at, ...rest } = recording('issue').row;
    const renamed = { ...rest, updatedAt: updated_at };
    expect(Object.keys(issueRow({ number: 1, title: 't' })).sort()).not.toEqual(readKeys(ISSUE_ROW_KEYS, renamed));
  });
});
