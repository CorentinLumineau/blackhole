import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { budgetRows } from './budget.ts';
import { runRows } from './run-state.ts';
import { SCOPE_LABELS } from './record.ts';
import { campaignName } from './report.ts';
import { formatScopeLabel } from './scope-label.ts';
import { STALE_AFTER_HOURS } from './staleness.ts';
import type { ScopeKind, StatusReport } from './types.ts';
import { conceptHeadText, conceptRowText } from './concept-rows.ts';

/** The datasets of the Claude "Data" dashboard, one `<id>.json` file each (`status-page.md` § Claude Code). */
export const STATUS_DATASET_IDS = [
  'overview',
  'moves',
  'blockers',
  'board',
  'streams',
  'scope',
  'config',
  'decisions',
  'links',
  'budget',
  'run',
  'pending',
] as const;

export type StatusDatasetId = (typeof STATUS_DATASET_IDS)[number];
export type StatusDataRow = Record<string, string | number | boolean | null>;
export type StatusDatasets = Record<StatusDatasetId, StatusDataRow[]>;

const SCOPE_ORDER = Object.keys(SCOPE_LABELS) as ScopeKind[];

/** Flat overview columns for the recorded worker-context report; none when nothing is recorded. */
function workerContextColumns(w: StatusReport['worker_context']): StatusDataRow {
  if (!w) return {};
  return {
    worker_median_first_turn_tokens: w.median_first_turn_tokens,
    worker_spawns_per_merged_pr: w.spawns_per_merged_pr,
    worker_respawns: w.respawns.total,
    worker_respawns_warm: w.respawns.warm,
    worker_respawns_cold: w.respawns.cold,
    worker_context_recorded_at: w.recorded_at,
  };
}

function overviewRow(r: StatusReport): StatusDataRow {
  return {
    title: campaignName(r),
    headline: r.headline.text,
    headline_source: r.headline.source,
    state_kind: r.state.kind,
    last_activity_at: r.state.last_activity_at,
    stale_after_hours: STALE_AFTER_HOURS,
    generated_at: r.generated_at,
    forge_checked: r.forge_checked,
    decisions_skipped: r.decisions_skipped,
    ...r.stage_counts,
    ...workerContextColumns(r.worker_context),
  };
}

function scopeRows(r: StatusReport): StatusDataRow[] {
  if (!r.scope_record.recorded) return [{ kind: 'Filter', text: formatScopeLabel(r.campaign.scope), reason: null, date: null }];
  return [...r.scope_record.entries]
    .map((e, i) => ({ e, i }))
    .sort((a, b) => SCOPE_ORDER.indexOf(a.e.kind) - SCOPE_ORDER.indexOf(b.e.kind) || a.i - b.i)
    .map(({ e }) => ({
      kind: SCOPE_LABELS[e.kind],
      text: e.refs?.length && !e.refs.every((n) => e.text.includes(`#${n}`)) ? `${e.text} (${e.refs.map((n) => `#${n}`).join(', ')})` : e.text,
      reason: e.reason ?? null,
      date: e.set_at,
    }));
}

/** The concept-approval rows that ride the `moves` dataset: the count line, then one linked row per approval; none at zero. */
function conceptMoveRows(rows: StatusReport['concept_approvals']): StatusDataRow[] {
  if (rows.length === 0) return [];
  return [
    { text: conceptHeadText(rows.length), url: null, ref: null, kind: 'concept_head' },
    ...rows.map((c) => ({ text: conceptRowText(c), url: c.url, ref: c.issue, kind: 'concept' })),
  ];
}

/** Every dataset, derived from the one `StatusReport` that `--json` prints; nothing is recomputed. */
export function buildStatusData(r: StatusReport): StatusDatasets {
  return {
    overview: [overviewRow(r)],
    moves: [...r.moves.map((m) => ({ text: m.text, url: m.url, ref: m.ref })), ...conceptMoveRows(r.concept_approvals)],
    blockers: r.blockers.map((b) => ({ text: b.text, tone: b.tone, source: b.source })),
    board: r.board.map((c) => ({ stage: c.stage, ref: c.ref, kind: c.kind, title: c.title, status: c.status, tone: c.tone, url: c.url, stream: c.stream, issue: c.issue, decisions: c.decisions })),
    streams: r.streams.map((s) => ({ ...s })),
    scope: scopeRows(r),
    config: r.config_rows.map((c) => ({ ...c })),
    decisions: r.decisions.map((d) => ({
      id: d.id, kind: d.kind, at: d.at, actor: d.actor, issues: d.issues.join(','), prs: d.prs.join(','), text: d.text, reason: d.reason, outcome: d.outcome,
    })),
    links: r.links.map((l) => ({ ...l })),
    budget: budgetRows(r.budget),
    run: runRows(r.run),
    pending: r.pending_decisions.map((d) => ({ ...d })),
  };
}

/** Writes `<dir>/<id>.json` for every dataset (atomic per file) and returns the paths. */
export function writeStatusData(dir: string, report: StatusReport): string[] {
  const data = buildStatusData(report);
  fs.mkdirSync(dir, { recursive: true });
  return STATUS_DATASET_IDS.map((id) => {
    const target = path.join(dir, `${id}.json`);
    fs.writeFileSync(`${target}.tmp`, `${JSON.stringify(data[id], null, 2)}\n`);
    fs.renameSync(`${target}.tmp`, target);
    return target;
  });
}

/** The `ArtifactData` collection holding one store document per dataset (`status-page.md` § Claude Code). */
export const STATUS_ROWS_COLLECTION = 'data/team/status-rows';
const DATASETS_COLLECTION = 'datasets';

/** Limits of one `ArtifactData batch` call; a refresh that exceeds one fails loud, never splits or truncates. */
export const DB_BATCH_MAX_WRITES = 50;
export const DB_DOC_MAX_BYTES = 240 * 1024;
export const DB_BATCH_MAX_BYTES = 1_000_000;

export const statusRowPath = (id: StatusDatasetId): string => `${STATUS_ROWS_COLLECTION}/${id}`;

/** What `ArtifactData list` saved for one document: its version, where, and (for a dataset) the stored source. */
export type DbVersionEntry = { version: number; sourcePath: string; source?: { kind?: string; path?: string; url?: string } };
export type DbVersions = { docs: Record<string, DbVersionEntry> };
export type DbWrite = { op: 'set'; collection: string; doc_id: string; file_path: string; if_version?: number };

/** Per dataset: the title and description its `datasets/<id>` document carries; the template's `dash.loader` descriptions must equal these. */
export const DATASET_META: Record<StatusDatasetId, { title: string; description: string }> = {
  overview: { title: 'Overview', description: 'Campaign state, headline and stage counts' },
  moves: { title: 'Next moves', description: 'What needs the owner next' },
  blockers: { title: 'Blockers', description: 'What is stopping work' },
  board: { title: 'Board', description: 'Every issue as a card, by stage' },
  streams: { title: 'Streams', description: 'Parallel work streams' },
  scope: { title: 'Scope', description: 'The recorded scope of the campaign' },
  config: { title: 'Config', description: 'Campaign configuration rows' },
  decisions: { title: 'Decisions', description: 'Decision journal: owner, parked, Pareto, route and implementation records' },
  links: { title: 'Links', description: 'Links to the campaign artifacts' },
  budget: { title: 'Usage budget', description: 'Usage budget rows' },
  run: { title: 'Run', description: 'Run route, decisions mode and coordination role' },
  pending: { title: 'Pending decisions', description: 'Owner decisions parked for the next decide round' },
};

function datasetDoc(id: StatusDatasetId, at: string): Record<string, unknown> {
  return {
    title: DATASET_META[id].title,
    description: DATASET_META[id].description,
    source: { kind: 'store', path: statusRowPath(id) },
    updated: { at, by: 'claude' },
    edit: { via: 'claude', at },
  };
}

/** Reads the `<out_dir>` an `ArtifactData list` saved (`<out_dir>/<collection>/<doc_id>.json`, each carrying `version`); a missing directory is an empty store. */
export function loadVersions(dir: string): DbVersions {
  const docs: Record<string, DbVersionEntry> = {};
  for (const collection of [DATASETS_COLLECTION, STATUS_ROWS_COLLECTION]) {
    const folder = path.join(dir, collection);
    if (!fs.existsSync(folder)) continue;
    for (const name of fs.readdirSync(folder)) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(folder, name);
      const saved = readJsonFile(file, file) as { version?: unknown; data?: { source?: DbVersionEntry['source'] }; source?: DbVersionEntry['source'] };
      if (typeof saved.version !== 'number') continue;
      const source = saved.data?.source ?? saved.source;
      docs[`${collection}/${name.slice(0, -'.json'.length)}`] = { version: saved.version, sourcePath: file, ...(source ? { source } : {}) };
    }
  }
  return { docs };
}

const storeSourceCurrent = (entry: DbVersionEntry | undefined, id: StatusDatasetId): boolean => entry?.source?.kind === 'store' && entry.source.path === statusRowPath(id);

/**
 * Builds the writes of one refresh: a row document per dataset every time, and a `datasets/<id>`
 * document only when it is absent or still points at a legacy source. Rows come from
 * `writeStatusData` into `<dir>/rows/`, so `--data` and `--db-batch` share one writer. Each doc is
 * written to `<dir>/docs/` and referenced by `file_path`; nothing is ever deleted or truncated.
 */
export function buildDbBatch(dir: string, report: StatusReport, versions: DbVersions, maxWrites = DB_BATCH_MAX_WRITES): { writes: DbWrite[] } {
  const rowsDir = path.join(dir, 'rows');
  const docsDir = path.join(dir, 'docs');
  writeStatusData(rowsDir, report);
  fs.mkdirSync(docsDir, { recursive: true });

  const writes: DbWrite[] = [];
  let totalBytes = 0;
  const add = (collection: string, id: StatusDatasetId, data: Record<string, unknown>): void => {
    const text = `${JSON.stringify(data)}\n`;
    const bytes = Buffer.byteLength(text);
    const key = `${collection}/${id}`;
    if (bytes > DB_DOC_MAX_BYTES) throw new Error(`${key} is ${bytes} bytes, over the 240 KB document limit; rows are never truncated`);
    totalBytes += bytes;
    const file = path.join(docsDir, `${collection.replaceAll('/', '-')}-${id}.json`);
    fs.writeFileSync(`${file}.tmp`, text);
    fs.renameSync(`${file}.tmp`, file);
    const existing = versions.docs[key];
    writes.push({ op: 'set', collection, doc_id: id, file_path: file, ...(existing ? { if_version: existing.version } : {}) });
  };

  for (const id of STATUS_DATASET_IDS) {
    const rowFile = path.join(rowsDir, `${id}.json`);
    const rows = readJsonFile(rowFile, rowFile) as StatusDataRow[];
    add(STATUS_ROWS_COLLECTION, id, { rows: JSON.stringify(rows), n: rows.length, at: report.generated_at });
  }
  for (const id of STATUS_DATASET_IDS) {
    if (!storeSourceCurrent(versions.docs[`${DATASETS_COLLECTION}/${id}`], id)) add(DATASETS_COLLECTION, id, datasetDoc(id, report.generated_at));
  }

  if (writes.length > maxWrites) throw new Error(`the refresh needs ${writes.length} writes, at most ${maxWrites} writes fit one batch`);
  if (totalBytes > DB_BATCH_MAX_BYTES) throw new Error(`the refresh docs total ${totalBytes} bytes, over the 1,000,000 byte batch limit`);
  return { writes };
}

/** Writes `<dir>/writes.json` (the array to pass to `ArtifactData batch` as `writes`) and returns its path. */
export function writeDbBatch(dir: string, report: StatusReport, versions: DbVersions): string {
  const { writes } = buildDbBatch(dir, report, versions);
  const target = path.join(dir, 'writes.json');
  fs.writeFileSync(`${target}.tmp`, `${JSON.stringify(writes, null, 2)}\n`);
  fs.renameSync(`${target}.tmp`, target);
  return target;
}
