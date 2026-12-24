import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { mercureCompanion } from './lib/mercure-drift.ts';
import { REVIEWED_MERCURE } from './lib/mercure-compat.ts';
import { makeTempDir } from './lib/fs.ts';
import type { ForgeAdapter, ForgeIssue, IssueCreateParams } from './lib/forge-adapter/index.ts';
import { driftIssueTitlePrefix, fileMercureDriftIssue, pluginRepoSlug, runMercureDriftIssue } from './mercure-drift-issue.ts';

const issue = (number: number, title: string, state: 'OPEN' | 'CLOSED' = 'OPEN'): ForgeIssue => ({ number, title, body: '', labels: [], milestone: null, state });

/** The two adapter calls the filer makes; anything else would throw, so an extra call fails the test. */
const fakeAdapter = (existing: ForgeIssue[], opts: { listThrows?: boolean } = {}) => {
  const calls = { list: [] as unknown[], create: [] as IssueCreateParams[] };
  const adapter = {
    issueList: async (filter: unknown) => {
      calls.list.push(filter);
      if (opts.listThrows) throw new Error('gh: authentication required');
      return existing;
    },
    issueCreate: async (params: IssueCreateParams) => {
      calls.create.push(params);
      return issue(900, params.title);
    },
  } as unknown as ForgeAdapter;
  return { adapter, calls };
};

const drifted = mercureCompanion('9.19.0');

describe('fileMercureDriftIssue', () => {
  test('creates one issue when none matches, titled per mercure minor, with a Pareto line and no labels', async () => {
    const { adapter, calls } = fakeAdapter([issue(1, '[Upstream] mercure 9.18 is newer than the reviewed 9.18, run prj-mercure-sync')]);
    const result = await fileMercureDriftIssue({ adapter, companion: drifted, host: 'claude' });
    expect(result).toEqual({ action: 'created', number: 900 });
    expect(calls.list).toEqual([{ state: 'all', limit: 500 }]);
    expect(calls.create).toHaveLength(1);
    const [created] = calls.create;
    expect(created.title).toBe('[Upstream] mercure 9.19 is newer than the reviewed 9.18, run prj-mercure-sync');
    expect(created.labels).toBeUndefined();
    for (const part of ['9.19.0', REVIEWED_MERCURE.version, REVIEWED_MERCURE.reviewed_at, 'claude', 'V-INT-01', 'prj-mercure-sync', 'Pareto: gain=4 effort=3 priority=32']) {
      expect(created.body).toContain(part);
    }
  });

  test('an open or a closed issue with the same prefix is a no-op', async () => {
    for (const state of ['OPEN', 'CLOSED'] as const) {
      const { adapter, calls } = fakeAdapter([issue(7, `${driftIssueTitlePrefix('9.19')}reworded later`, state)]);
      expect(await fileMercureDriftIssue({ adapter, companion: drifted, host: null })).toEqual({ action: 'exists', number: 7 });
      expect(calls.create).toHaveLength(0);
    }
  });

  test('the prefix keeps 9.1 apart from 9.19', async () => {
    const { adapter, calls } = fakeAdapter([issue(7, `${driftIssueTitlePrefix('9.1')}x`)]);
    expect((await fileMercureDriftIssue({ adapter, companion: drifted, host: null })).action).toBe('created');
    expect(calls.create).toHaveLength(1);
  });

  test('a companion that is not unreviewed makes no adapter call at all', async () => {
    for (const companion of [mercureCompanion(null), mercureCompanion('9.16.9'), mercureCompanion(REVIEWED_MERCURE.version)]) {
      const { adapter, calls } = fakeAdapter([]);
      expect(await fileMercureDriftIssue({ adapter, companion, host: null })).toEqual({ action: 'skipped' });
      expect(calls.list).toHaveLength(0);
      expect(calls.create).toHaveLength(0);
    }
  });

  test('the body names no consumer repository, path or user data', async () => {
    const { adapter, calls } = fakeAdapter([]);
    const companion = { ...drifted, consumer: 'acme/secret-consumer-repo', path: '/home/jdoe/work' } as typeof drifted;
    await fileMercureDriftIssue({ adapter, companion, host: 'claude' });
    expect(calls.create[0].body).not.toContain('secret-consumer-repo');
    expect(calls.create[0].body).not.toContain('jdoe');
  });
});

const withTempDir = async (prefix: string, fn: (dir: string) => Promise<void>): Promise<void> => {
  const dir = makeTempDir(prefix);
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

describe('runMercureDriftIssue', () => {
  const writeRecord = (dir: string, companion: unknown) => {
    fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ context: { host: { value: 'claude' } }, companions: { mercure: companion } }));
  };

  test('a boundary without the host of the plugin repository files nothing there', async () => {
    await withTempDir('mercure-issue', async (dir) => {
      writeRecord(dir, drifted);
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ boundary: { forge_hosts: ['forge.work.example'] } }));
      const { adapter, calls } = fakeAdapter([]);
      const lines: string[] = [];
      expect(await runMercureDriftIssue({ campaignDir: dir, adapter: () => adapter, log: (l) => lines.push(l) })).toBe(0);
      expect(calls.list).toHaveLength(0);
      expect(lines).toEqual(['mercure drift issue not filed: the plugin repository is outside boundary.forge_hosts, or GH_HOST or GH_REPO names another host']);
    });
  });

  test('files from the run-context record, exit 0, one line', async () => {
    await withTempDir('mercure-issue', async (dir) => {
      writeRecord(dir, drifted);
      const { adapter, calls } = fakeAdapter([]);
      const lines: string[] = [];
      expect(await runMercureDriftIssue({ campaignDir: dir, adapter: () => adapter, log: (l) => lines.push(l) })).toBe(0);
      expect(calls.create).toHaveLength(1);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('#900');
    });
  });

  test('an adapter throw prints one line and still exits 0', async () => {
    await withTempDir('mercure-issue', async (dir) => {
      writeRecord(dir, drifted);
      const { adapter, calls } = fakeAdapter([], { listThrows: true });
      const lines: string[] = [];
      expect(await runMercureDriftIssue({ campaignDir: dir, adapter: () => adapter, log: (l) => lines.push(l) })).toBe(0);
      expect(calls.create).toHaveLength(0);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('authentication required');
    });
  });

  test('an adapter that cannot be constructed prints one line and exits 0', async () => {
    await withTempDir('mercure-issue', async (dir) => {
      writeRecord(dir, drifted);
      const lines: string[] = [];
      const code = await runMercureDriftIssue({
        campaignDir: dir,
        adapter: () => {
          throw new Error('gh not found');
        },
        log: (l) => lines.push(l),
      });
      expect(code).toBe(0);
      expect(lines).toHaveLength(1);
    });
  });

  test('a missing, unreadable or not-unreviewed record makes no adapter call and exits 0', async () => {
    await withTempDir('mercure-issue', async (dir) => {
      const { adapter, calls } = fakeAdapter([]);
      const build = () => adapter;
      expect(await runMercureDriftIssue({ campaignDir: dir, adapter: build, log: () => {} })).toBe(0);
      fs.writeFileSync(path.join(dir, 'run-context.json'), '{not json');
      expect(await runMercureDriftIssue({ campaignDir: dir, adapter: build, log: () => {} })).toBe(0);
      writeRecord(dir, mercureCompanion('9.16.9'));
      expect(await runMercureDriftIssue({ campaignDir: dir, adapter: build, log: () => {} })).toBe(0);
      writeRecord(dir, { installed: 5, reviewed: null });
      expect(await runMercureDriftIssue({ campaignDir: dir, adapter: build, log: () => {} })).toBe(0);
      expect(calls.list).toHaveLength(0);
      expect(calls.create).toHaveLength(0);
    });
  });
});

describe('pluginRepoSlug', () => {
  test('derives owner/name from the project identity repository URL', () => {
    expect(pluginRepoSlug('https://github.com/CorentinLumineau/blackhole')).toBe('CorentinLumineau/blackhole');
    expect(pluginRepoSlug('https://github.com/owner/name.git')).toBe('owner/name');
  });
});

describe('mercure-drift-issue CLI', () => {
  const cli = (args: string[], stdin = '') =>
    Bun.spawnSync([process.execPath, 'run', path.join(import.meta.dirname, 'mercure-drift-issue.ts'), ...args], { stdin: Buffer.from(stdin), timeout: 60_000 });

  test('an unknown flag exits 2 before any forge read', () => {
    const run = cli(['--nope']);
    expect(run.exitCode).toBe(2);
    expect(run.stderr.toString()).toContain('unknown flag(s): --nope');
  });
});
