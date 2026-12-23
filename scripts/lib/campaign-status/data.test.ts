import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildDecisionJournal } from '../decision-journal.ts';
import { buildStatusReport } from './report.ts';
import { buildDbBatch, buildStatusData, loadVersions, STATUS_DATASET_IDS, STATUS_ROWS_COLLECTION, statusRowPath, writeDbBatch, writeStatusData, type DbVersions } from './data.ts';
import { parseStatusArgs, STATUS_COMMAND } from './cli.ts';
import { fixtureReport as report } from './data-fixture.ts';
import { STALE_AFTER_HOURS } from './staleness.ts';
import type { QueueJson } from './types.ts';

describe('buildStatusData — one source with --json', () => {
  const r = report();
  const data = buildStatusData(r);

  test('the usage budget ends with the issues per merged pull request', () => {
    const week = { merged_prs: 4, issues: 3, ratio: 0.75, closing_none: 1, closing_several: 0 };
    const last = (over: Partial<typeof r>) => buildStatusData({ ...r, ...over }).budget.at(-1);
    expect(last({ issues_per_pr: { ...r.issues_per_pr, week } })).toEqual({ key: 'Issues per merged PR (7 days)', value: '0.75 (target 2): 3 issues in 4 merged pull requests, 1 close none, 0 close several' });
    expect(last({})?.value).toBe('not read (merged pull requests not read)');
  });

  test('overview is one row whose counts, headline and state equal the report', () => {
    expect(data.overview).toHaveLength(1);
    expect(data.overview[0]).toMatchObject({
      title: 'acme/widgets',
      headline: r.headline.text,
      headline_source: r.headline.source,
      state_kind: r.state.kind,
      last_activity_at: r.state.last_activity_at,
      generated_at: r.generated_at,
      forge_checked: r.forge_checked,
      ...r.stage_counts,
    });
  });

  test('overview carries the recorded worker context as flat columns, and none when nothing is recorded', () => {
    expect(Object.keys(data.overview[0]).filter((k) => k.startsWith('worker_'))).toEqual([]);
    const recorded = ({ ...r, worker_context: { recorded_at: '2026-11-11T11:30:00.000Z', workers: 9, unattributed: 1, median_first_turn_tokens: 110_228, roles: {}, merged_prs: 2, spawns_per_merged_pr: 3.5, respawns: { total: 4, warm: 1, cold: 3 } } });
    expect(buildStatusData(recorded).overview[0]).toMatchObject({
      worker_median_first_turn_tokens: 110_228,
      worker_spawns_per_merged_pr: 3.5,
      worker_respawns: 4,
      worker_respawns_warm: 1,
      worker_respawns_cold: 3,
      worker_context_recorded_at: '2026-11-11T11:30:00.000Z',
    });
  });

  test('stale_after_hours is the one STALE_AFTER_HOURS constant', () => {
    expect(data.overview[0].stale_after_hours).toBe(STALE_AFTER_HOURS);
  });

  test('board, moves, blockers, streams, config, decisions and links are the report lists, row for row', () => {
    expect(data.board.map((c) => c.ref)).toEqual(r.board.map((c) => c.ref));
    expect(data.board.map((c) => c.stage)).toEqual(r.board.map((c) => c.stage));
    expect(data.moves).toEqual(r.moves);
    expect(data.blockers.map((b) => b.text)).toEqual(r.blockers.map((b) => b.text));
    expect(data.streams).toEqual(r.streams);
    expect(data.config).toEqual(r.config_rows);
    expect(data.decisions).toEqual(r.decisions.map((d) => ({ ...d, issues: d.issues.join(','), prs: d.prs.join(',') })));
    expect(data.decisions.map((d) => d.kind)).toEqual(['route', 'impl', 'pareto', 'parked', 'owner']);
    expect(data.links).toEqual(r.links);
  });

  test('every board row carries its issue and a numeric count of non-route decisions, matching the journal', () => {
    for (const c of data.board) expect(typeof c.decisions).toBe('number');
    const byIssue = Object.fromEntries(data.board.map((c) => [String(c.issue), c.decisions]));
    expect(byIssue['2']).toBe(2);
    expect(byIssue['1']).toBe(1);
    expect(byIssue['3']).toBe(0);
  });

  test('the decisions dataset holds no security text and no store locator column', () => {
    for (const row of data.decisions) expect(Object.keys(row).sort()).toEqual(['actor', 'at', 'id', 'issues', 'kind', 'outcome', 'prs', 'reason', 'text']);
  });

  test('a V-SEC ledger finding reaches no dataset: its summary and reason strings are absent', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'data-sec-'));
    try {
      const dir = path.join(root, '.blackhole');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'acme/widgets' }));
      fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify({ findings: [
        { id: 'F-1', vcode: 'V-SEC-03', summary: 'unique-secret-summary-xyz', reason: 'unique-secret-reason-xyz', issue_ref: 4, status: 'deferred', gain: 5, effort: 5, priority: 30, updated_at: '2026-11-27T00:00:00Z' },
      ] }));
      const journal = buildDecisionJournal(dir);
      expect(journal.records.some((x) => x.kind === 'pareto')).toBe(true);
      const sec = buildStatusReport({ config: { repo: 'acme/widgets' }, queue: { issues: {} }, ledger: { findings: [] }, checkpoint: {}, checkpointBody: '', forge: { openIssues: 0, openPrs: 0, ok: false }, paceLine: null, hostNotes: [], generatedAt: '2026-11-11T12:00:00.000Z', decisionJournal: journal });
      const json = JSON.stringify(buildStatusData(sec));
      expect(buildStatusData(sec).decisions.some((x) => x.kind === 'pareto')).toBe(true);
      expect(json).not.toContain('unique-secret-summary-xyz');
      expect(json).not.toContain('unique-secret-reason-xyz');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('your move holds the PR delivered at LGTM with its link, then the owner gate', () => {
    expect(data.moves.map((m) => m.ref)).toEqual([10, 1]);
    expect(String(data.moves[0].url)).toBe('https://github.com/acme/widgets/pull/10');
  });

  test('scope rows carry the kind word, the text, the reason and the date', () => {
    expect(data.scope).toEqual([{ kind: 'In', text: 'Open issues in milestone v1.0', reason: 'set at launch', date: '2026-11-10' }]);
  });

  test('an unrecorded scope is one Filter row carrying the shared label and no date', () => {
    const bare = buildStatusReport({ config: { repo: 'acme/widgets', scope_milestone: 'v2' }, queue: { issues: {} }, ledger: { findings: [] }, checkpoint: {}, checkpointBody: '', forge: { openIssues: 0, openPrs: 0, ok: false }, paceLine: null, hostNotes: [], generatedAt: '2026-11-11T12:00:00.000Z' });
    expect(buildStatusData(bare).scope).toEqual([{ kind: 'Filter', text: 'milestone v2', reason: null, date: null }]);
  });

  test('every dataset is an array of flat objects', () => {
    for (const id of STATUS_DATASET_IDS) {
      expect(Array.isArray(data[id])).toBe(true);
      for (const row of data[id]) {
        for (const v of Object.values(row)) expect(['string', 'number', 'boolean'].includes(typeof v) || v === null).toBe(true);
      }
    }
  });
});

describe('buildStatusData — the whole board, the page folds it', () => {
  test('every ready issue is a card; the page shows four per column and folds the rest', () => {
    const issues: QueueJson['issues'] = {};
    for (let n = 1; n <= 12; n++) issues[String(n)] = { title: `t${n}`, status: 'ready', phase: 'handle' };
    const big = report({ issues });
    expect(buildStatusData(big).board.filter((c) => c.stage === 'todo')).toHaveLength(12);
  });
});

describe('writeStatusData', () => {
  test('writes one <id>.json per dataset, parseable and equal to the built rows', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-data-'));
    try {
      const r = report();
      const files = writeStatusData(dir, r);
      expect(files.map((f) => path.basename(f)).sort()).toEqual(STATUS_DATASET_IDS.map((id) => `${id}.json`).sort());
      const built = buildStatusData(r);
      for (const id of STATUS_DATASET_IDS) {
        expect(JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8'))).toEqual(built[id]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('parseStatusArgs --data', () => {
  test('--data selects the data mode and resolves the directory', () => {
    const args = parseStatusArgs(['--data', '/abs/out', '--no-gh']);
    expect(args).toMatchObject({ mode: 'data', dataDir: '/abs/out', skipGh: true });
  });

  test('--data is mutually exclusive with --json and --html', () => {
    expect(() => parseStatusArgs(['--data', 'd', '--json'])).toThrow(/only one of/);
    expect(() => parseStatusArgs(['--data', 'd', '--html'])).toThrow(/only one of/);
  });

  test('--data without a value, or followed by a flag, throws instead of printing the text dashboard', () => {
    expect(() => parseStatusArgs(['--data'])).toThrow(/--data requires a directory/);
    expect(() => parseStatusArgs(['--data', '--no-gh'])).toThrow(/--data requires a directory/);
  });

  test('the usage line names the script by absolute path, not the package.json alias', () => {
    expect(STATUS_COMMAND).toBe(`bun run "${path.resolve(import.meta.dir, '..', '..', 'campaign-status.ts')}"`);
    expect(() => parseStatusArgs(['--data'])).toThrow(`Usage: ${STATUS_COMMAND} [config-summary`);
  });

  test('--out still requires --html', () => {
    expect(() => parseStatusArgs(['--data', 'd', '--out', 'x'])).toThrow(/--out requires --html/);
  });
});

describe('buildStatusData: run dataset', () => {
  test('has the run rows, parallel work last', () => {
    const run = buildStatusData(report()).run;
    expect(run.map((r) => r.key)).toEqual(['Run route', 'Decisions', 'Coordination', 'Doc carry', 'Docs lifecycle', 'Parallel workers', 'Worker slots', 'Lanes']);
  });
});

describe('buildDbBatch — one ArtifactData batch from the same report', () => {
  const withTmp = <T>(fn: (dir: string) => T): T => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-dbbatch-'));
    try {
      return fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const storePath = (id: string) => `${STATUS_ROWS_COLLECTION}/${id}`;
  const settled = (): DbVersions => ({
    docs: Object.fromEntries(
      STATUS_DATASET_IDS.flatMap((id, n) => [
        [`${STATUS_ROWS_COLLECTION}/${id}`, { version: n + 1, sourcePath: 'x' }],
        [`datasets/${id}`, { version: n + 100, sourcePath: 'x', source: { kind: 'store', path: storePath(id) } }],
      ]),
    ),
  });
  const doc = (dir: string, w: { file_path: string }) => JSON.parse(fs.readFileSync(w.file_path, 'utf8'));

  test('statusRowPath is the store path of a dataset', () => {
    expect(statusRowPath('board')).toBe('data/team/status-rows/board');
  });

  test('one row write per dataset whose rows parse back to the built rows; on an empty store each is created without if_version and every dataset doc is written', () =>
    withTmp((dir) => {
      const r = report();
      const { writes } = buildDbBatch(dir, r, { docs: {} });
      const built = buildStatusData(r);
      const rowWrites = writes.filter((w) => w.collection === STATUS_ROWS_COLLECTION);
      expect(rowWrites.map((w) => w.doc_id).sort()).toEqual([...STATUS_DATASET_IDS].sort());
      for (const w of rowWrites) {
        const d = doc(dir, w);
        expect(JSON.parse(d.rows)).toEqual(built[w.doc_id as keyof typeof built]);
        expect(d.n).toBe(built[w.doc_id as keyof typeof built].length);
        expect(d.at).toBe(r.generated_at);
        expect(w.op).toBe('set');
        expect('if_version' in w).toBe(false);
      }
      expect(writes.filter((w) => w.collection === 'datasets')).toHaveLength(STATUS_DATASET_IDS.length);
      expect(writes.length).toBeLessThanOrEqual(50);
    }));

  test('a doc present in the listing carries its version as if_version, an absent one carries none', () =>
    withTmp((dir) => {
      const versions: DbVersions = { docs: { [storePath('board')]: { version: 7, sourcePath: 'x' } } };
      const { writes } = buildDbBatch(dir, report(), versions);
      const byId = (id: string) => writes.find((w) => w.collection === STATUS_ROWS_COLLECTION && w.doc_id === id)!;
      expect(byId('board').if_version).toBe(7);
      expect('if_version' in byId('moves')).toBe(false);
    }));

  test('a settled store writes the 12 row docs only; a legacy file source is replaced with a store source and its version', () =>
    withTmp((dir) => {
      const steady = buildDbBatch(dir, report(), settled()).writes;
      expect(steady).toHaveLength(STATUS_DATASET_IDS.length);
      expect(steady.every((w) => w.collection === STATUS_ROWS_COLLECTION)).toBe(true);

      const legacy = settled();
      legacy.docs['datasets/board'] = { version: 55, sourcePath: 'x', source: { kind: 'file', path: '/_blob/abc' } };
      const migrated = buildDbBatch(dir, report(), legacy).writes;
      const ds = migrated.filter((w) => w.collection === 'datasets');
      expect(ds.map((w) => w.doc_id)).toEqual(['board']);
      expect(ds[0].if_version).toBe(55);
      const d = doc(dir, ds[0]);
      expect(d.source).toEqual({ kind: 'store', path: storePath('board') });
      expect(d.updated.by).toBe('claude');
      expect(d.edit.via).toBe('claude');
    }));

  test('rows are produced through writeStatusData: <dir>/rows/<id>.json equal the built rows', () =>
    withTmp((dir) => {
      const r = report();
      buildDbBatch(dir, r, { docs: {} });
      const built = buildStatusData(r);
      for (const id of STATUS_DATASET_IDS) expect(JSON.parse(fs.readFileSync(path.join(dir, 'rows', `${id}.json`), 'utf8'))).toEqual(built[id]);
    }));

  test('a doc over 240 KB throws and never truncates', () =>
    withTmp((dir) => {
      const r = report();
      const big = { ...r, moves: [{ text: 'x'.repeat(241 * 1024), url: null, ref: 1 }] } as unknown as typeof r;
      expect(() => buildDbBatch(dir, big, { docs: {} })).toThrow(/240 KB/);
    }));

  test('docs each under 240 KB whose bytes sum past 1,000,000 throw', () =>
    withTmp((dir) => {
      const r = report();
      const pad = (n: number) => 'y'.repeat(n);
      const heavy = { ...r, moves: [{ text: pad(200_000), url: null, ref: 1 }], blockers: [{ text: pad(200_000), tone: 'bad', source: 's' }], decisions: [{ id: 'i', kind: 'owner', at: 'd', actor: 'a', issues: [1], prs: [], text: pad(200_000), reason: null, outcome: null }], links: [{ label: pad(200_000), url: 'u' }], streams: [{ name: pad(200_000) }] } as unknown as typeof r;
      expect(() => buildDbBatch(dir, heavy, { docs: {} })).toThrow(/1,000,000/);
    }));

  test('more than 50 writes throws', () =>
    withTmp((dir) => {
      const r = report();
      const manyIds = { docs: Object.fromEntries(STATUS_DATASET_IDS.map((id) => [`datasets/${id}`, { version: 1, sourcePath: 'x', source: { kind: 'file', path: 'p' } }])) } as DbVersions;
      expect(buildDbBatch(dir, r, manyIds).writes.length).toBeLessThanOrEqual(50);
      expect(() => buildDbBatch(dir, r, { docs: {} }, 10)).toThrow(/at most 10 writes/);
    }));

  test('writeDbBatch writes writes.json, every file_path exists, and returns the writes.json path', () =>
    withTmp((dir) => {
      const out = writeDbBatch(dir, report(), { docs: {} });
      expect(out).toBe(path.join(dir, 'writes.json'));
      const writes = JSON.parse(fs.readFileSync(out, 'utf8')) as { file_path: string }[];
      expect(writes.length).toBeGreaterThan(0);
      for (const w of writes) expect(fs.existsSync(w.file_path)).toBe(true);
    }));
});

describe('loadVersions — reads an ArtifactData list out_dir', () => {
  test('maps <collection>/<doc_id> to its version and exposes a dataset source; a missing dir is an empty map', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-versions-'));
    try {
      fs.mkdirSync(path.join(dir, 'datasets'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'data/team/status-rows'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'datasets/board.json'), JSON.stringify({ version: 4, data: { source: { kind: 'file', url: '/_blob/z' } } }));
      fs.writeFileSync(path.join(dir, 'data/team/status-rows/board.json'), JSON.stringify({ version: 9, data: { rows: '[]' } }));
      const v = loadVersions(dir);
      expect(v.docs['datasets/board']).toMatchObject({ version: 4, source: { kind: 'file' } });
      expect(v.docs['data/team/status-rows/board']).toMatchObject({ version: 9 });
      expect(loadVersions(path.join(dir, 'nope')).docs).toEqual({});
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('parseStatusArgs --db-batch', () => {
  test('--db-batch selects the mode; --versions rides along', () => {
    expect(parseStatusArgs(['--db-batch', '/abs/b', '--versions', '/abs/v', '--no-gh'])).toMatchObject({ mode: 'db-batch', dbBatchDir: '/abs/b', versionsDir: '/abs/v' });
    expect(parseStatusArgs(['--db-batch', '/abs/b'])).toMatchObject({ mode: 'db-batch', versionsDir: null });
  });

  test('--db-batch is mutually exclusive with --json, --html and --data', () => {
    for (const f of [['--json'], ['--html'], ['--data', 'd']]) expect(() => parseStatusArgs(['--db-batch', 'b', ...f])).toThrow(/only one of/);
  });

  test('--db-batch without a directory throws; --versions without --db-batch throws', () => {
    expect(() => parseStatusArgs(['--db-batch'])).toThrow(/--db-batch requires a directory/);
    expect(() => parseStatusArgs(['--db-batch', '--no-gh'])).toThrow(/--db-batch requires a directory/);
    expect(() => parseStatusArgs(['--versions', 'v'])).toThrow(/--versions requires --db-batch/);
  });
});

describe('moves dataset — concept approvals', () => {
  const r = report();
  const concepts = [
    { id: 'PD-7', issue: 2, title: 'motion', url: 'https://github.com/acme/widgets/issues/2' },
    { id: 'PD-8', issue: 9, title: 'next', url: null },
  ];

  test('ends with one concept_head row then one concept row per approval', () => {
    const rows = buildStatusData({ ...r, concept_approvals: concepts }).moves;
    expect(rows.slice(0, r.moves.length)).toEqual(r.moves);
    expect(rows.slice(r.moves.length)).toEqual([
      { text: 'awaiting your concept approval: 2', url: null, ref: null, kind: 'concept_head' },
      { text: '#2 motion', url: 'https://github.com/acme/widgets/issues/2', ref: 2, kind: 'concept' },
      { text: '#9 next', url: null, ref: 9, kind: 'concept' },
    ]);
  });

  test('with no approvals the rows are exactly the report moves, no kind key', () => {
    const rows = buildStatusData(r).moves;
    expect(rows).toEqual(r.moves);
    expect(rows.some((m) => 'kind' in m)).toBe(false);
  });
});
