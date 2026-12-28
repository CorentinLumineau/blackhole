import * as path from 'path';
import { BUNDLED_DOC_CONTRACT } from './doc-contract.ts';
import { DECISIONS_FILE } from './campaign-status/record.ts';
import {
  ROUTE_KIND,
  checkRecord,
  isRecord,
  isSecuritySensitive,
  namesSecurityCode,
  str,
  type DecisionJournal,
  type DecisionJournalOptions,
  type DecisionPareto,
  type DecisionRecord,
  type DecisionRefs,
  type Loaded,
  type RecordFilters,
  type Sink,
} from './decision-journal/schema.ts';
import {
  loadJson,
  projectLedger,
  projectOwner,
  projectParked,
  projectQueue,
  projectScope,
} from './decision-journal/projectors.ts';
import { DECISION_LOG_RELATIVE, projectImplLog } from './decision-journal/impl-log.ts';

// A read-time projection of the campaign's existing decision stores into the shared decision
// record shape (ADR-083 D1/D2). Nothing here opens a file for writing: each fact keeps its one
// home, and a row that fails the contract's field check is skipped and counted, never thrown.

export {
  DECISION_LOG_RELATIVE,
  ROUTE_KIND,
  checkRecord,
  isSecuritySensitive,
  namesSecurityCode,
  type DecisionJournal,
  type DecisionJournalOptions,
  type DecisionPareto,
  type DecisionRecord,
  type DecisionRefs,
  type RecordFilters,
};

const PROJECTORS = [projectOwner, projectParked, projectScope, projectLedger, projectQueue, projectImplLog] as const;

const isPositiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
const routeIdNum = (id: unknown): number => Number(String(id ?? '').replace(/\D/g, '')) || 0;
const isRouteRow = (r: unknown): r is { id?: unknown; issue_ref: number; route: Record<string, unknown> } =>
  isRecord(r) && isPositiveInt(r.issue_ref) && isRecord(r.route);

function indexLatestRoutes(ledger: Loaded): Map<number, Record<string, unknown>> {
  const latest = new Map<number, { num: number; route: Record<string, unknown> }>();
  if (ledger.state !== 'ok' || !isRecord(ledger.value) || !Array.isArray(ledger.value.routing_decisions)) {
    return new Map();
  }
  for (const r of ledger.value.routing_decisions) {
    if (!isRouteRow(r)) continue;
    const num = routeIdNum(r.id);
    const prev = latest.get(r.issue_ref);
    if (prev === undefined || num >= prev.num) latest.set(r.issue_ref, { num, route: r.route });
  }
  return new Map([...latest.entries()].map(([k, v]) => [k, v.route]));
}

function createStoreLookups(queue: Loaded, ledger: Loaded): {
  issueFor: (issueNumber: unknown) => Record<string, unknown> | null;
  routeFor: (issueNumber: unknown) => Record<string, unknown> | null;
} {
  const queueIssues = queue.state === 'ok' && isRecord(queue.value) && isRecord(queue.value.issues) ? queue.value.issues : null;
  const routesByIssue = indexLatestRoutes(ledger);
  const issueFor = (issueNumber: unknown): Record<string, unknown> | null => {
    if (!isPositiveInt(issueNumber)) return null;
    const issue = queueIssues?.[String(issueNumber)];
    return isRecord(issue) ? issue : null;
  };
  const routeFor = (issueNumber: unknown): Record<string, unknown> | null =>
    isPositiveInt(issueNumber) ? routesByIssue.get(issueNumber) ?? null : null;
  return { issueFor, routeFor };
}

const runProjectors = (sink: Sink): void => {
  for (const project of PROJECTORS) project(sink);
};

/** Position of an owner decision in `owner-decisions.json` (the file is append-only, so a higher one is newer); -1 for any other record. */
export const ownerIndex = (r: DecisionRecord): number => {
  const m = r.source.store === DECISIONS_FILE ? /^decisions\[(\d+)\]$/.exec(r.source.locator) : null;
  return m ? Number(m[1]) : -1;
};

const compareRecords = (a: DecisionRecord, b: DecisionRecord): number =>
  Date.parse(b.at) - Date.parse(a.at) || ownerIndex(b) - ownerIndex(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Projects every decision store under `campaignDir` (plus the decision log under `repoRoot`) into one newest-first journal; unreadable or contract-failing rows are counted in `skipped`, never thrown. */
export function buildDecisionJournal(campaignDir: string, opts: DecisionJournalOptions = {}): DecisionJournal {
  const section = opts.contract ?? BUNDLED_DOC_CONTRACT.decision_record;
  const repoRoot = opts.repoRoot ?? path.dirname(path.resolve(campaignDir));
  const records: DecisionRecord[] = [];
  let skipped = 0;

  const config = loadJson(path.join(campaignDir, 'config.json'));
  const configValue = config.state === 'ok' && isRecord(config.value) ? config.value : {};
  const repo = str(configValue.repo) ?? 'unknown';
  if (config.state === 'bad') skipped++;

  const ledger = loadJson(path.join(campaignDir, 'findings-ledger.json'));
  const queue = loadJson(path.join(campaignDir, 'queue.json'));
  const { issueFor, routeFor } = createStoreLookups(queue, ledger);

  const sink: Sink = {
    campaignDir,
    repoRoot,
    section,
    configValue,
    opts,
    ledger,
    queue,
    issueFor,
    routeFor,
    withheld: (issues) => !opts.includeSecurityText && issues.some((n) => isSecuritySensitive(issueFor(n), routeFor(n))),
    add: (rec) => {
      const full: DecisionRecord = { ...rec, repo };
      if (checkRecord(full, section).length) skipped++;
      else records.push(full);
    },
    skip: (n = 1) => {
      skipped += n;
    },
  };
  runProjectors(sink);
  records.sort(compareRecords);
  return { records, skipped };
}

const matchesKind = (r: DecisionRecord, kind: string | undefined): boolean =>
  kind === undefined ? r.kind !== ROUTE_KIND : r.kind === kind;

const matchesRefs = (r: DecisionRecord, filters: RecordFilters): boolean =>
  (filters.issue === undefined || r.refs.issues.includes(filters.issue)) &&
  (filters.pr === undefined || r.refs.prs.includes(filters.pr));

const matchesText = (r: DecisionRecord, needle: string | undefined): boolean =>
  needle === undefined || r.text.toLowerCase().includes(needle) || (r.reason ?? '').toLowerCase().includes(needle);

const matchesRecord = (r: DecisionRecord, filters: RecordFilters, since: number | null, needle: string | undefined): boolean =>
  matchesKind(r, filters.kind) &&
  matchesRefs(r, filters) &&
  (filters.actor === undefined || r.actor === filters.actor) &&
  (since === null || Date.parse(r.at) >= since) &&
  matchesText(r, needle);

/** The records matching every given filter; with no `kind`, `route` records are left out. */
export function filterRecords(records: DecisionRecord[], filters: RecordFilters = {}): DecisionRecord[] {
  const since = filters.since === undefined ? null : Date.parse(filters.since);
  if (since !== null && Number.isNaN(since)) throw new RangeError(`since must be an ISO date, got ${filters.since}`);
  const needle = filters.text?.toLowerCase();
  return records.filter((r) => matchesRecord(r, filters, since, needle));
}
