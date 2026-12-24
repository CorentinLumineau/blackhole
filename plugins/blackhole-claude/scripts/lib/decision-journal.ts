import * as fs from 'fs';
import * as path from 'path';
import { BUNDLED_DOC_CONTRACT, type DecisionRecordSection } from './doc-contract.ts';
import { readJsonFile } from './fs.ts';
import { DECISIONS_FILE, readDecisions, readScopeEntries } from './campaign-status/record.ts';
import { readPendingDecisions } from './campaign-status/pending-decisions.ts';
import { paretoBucket } from './pareto.ts';
import { splitUnescapedPipes, unescapeTableCell } from './check-common.ts';

// A read-time projection of the campaign's existing decision stores into the shared decision
// record shape (ADR-083 D1/D2). Nothing here opens a file for writing: each fact keeps its one
// home, and a row that fails the contract's field check is skipped and counted, never thrown.

export type DecisionRefs = { issues: number[]; prs: number[] };
export type DecisionPareto = { gain: number; effort: number; priority: number };
/** One decision projected from a store into the shared record shape; `source` names the one store that owns the fact. */
export type DecisionRecord = {
  id: string;
  kind: string;
  at: string;
  actor: string;
  repo: string;
  refs: DecisionRefs;
  text: string;
  reason: string | null;
  outcome: string | null;
  pareto: DecisionPareto | null;
  source: { store: string; locator: string };
};
/** The projected records, newest first, and the count of rows skipped for failing the contract. */
export type DecisionJournal = { records: DecisionRecord[]; skipped: number };
/** Where to read from and what to include when building a journal; every field is optional. */
export type DecisionJournalOptions = {
  /** Repo root holding `documentation/`; defaults to the campaign dir's parent. */
  repoRoot?: string;
  /** The decision_record section to check against; defaults to the bundled one. */
  contract?: DecisionRecordSection;
  /** Also project the rotated `documentation/reference/_archive/decision-log-*.md` rows. */
  includeArchives?: boolean;
  /** Keep security-sensitive text (`V-SEC-*` findings, route/Pareto rationales, and parked-decision questions/evidence); off by default. */
  includeSecurityText?: boolean;
};
export type RecordFilters = { kind?: string; issue?: number; pr?: number; actor?: string; since?: string; text?: string };

export const DECISION_LOG_RELATIVE = 'documentation/reference/decision-log.md';
const DECISION_LOG_ARCHIVE_DIR = 'documentation/reference/_archive';
/** The record kind the default decision views hide; the one definition the journal and the status page share. */
export const ROUTE_KIND = 'route';
const NEVER_DATED = '1970-01-01';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const posInts = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n) && n > 0) : []);
const SECURITY_CODE = /\bV-SEC-\d+/i;
/** A queue issue whose title or labels name a `V-SEC-<n>` code: its Pareto rationale may describe an unfixed vulnerability. */
export const namesSecurityCode = (issue: Record<string, unknown>): boolean =>
  [issue.title, ...(Array.isArray(issue.labels) ? issue.labels : [])].some((v) => typeof v === 'string' && SECURITY_CODE.test(v));
/** Shared security-sensitivity predicate across status page and roadmap projections. */
export const isSecuritySensitive = (
  issue?: Record<string, unknown> | null,
  route?: Record<string, unknown> | null,
): boolean => {
  if (isRecord(route) && route.security_review_required === true) return true;
  if (!isRecord(issue)) return false;
  if (isRecord(issue.route) && issue.route.security_review_required === true) return true;
  return namesSecurityCode(issue);
};
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

const FIELD_CHECKS: Record<string, (v: unknown, section: DecisionRecordSection, rec: Record<string, unknown>) => string | null> = {
  string: (v) => (typeof v === 'string' && v !== '' ? null : 'must be a non-empty string'),
  'string|null': (v) => (v === null || typeof v === 'string' ? null : 'must be a string or null'),
  kind: (v, s) => (typeof v === 'string' && s.kinds.includes(v) ? null : `must be one of ${s.kinds.join('|')}`),
  date: (v) => (typeof v === 'string' && DATE_LIKE.test(v) && !Number.isNaN(Date.parse(v)) ? null : 'must be an ISO date or datetime'),
  refs: (v) => (isRecord(v) && [v.issues, v.prs].every((l) => Array.isArray(l) && l.every((n) => Number.isInteger(n) && n > 0)) ? null : 'must be {issues: number[], prs: number[]}'),
  'pareto|null': (v) => (v === null || (isRecord(v) && num(v.gain) && num(v.effort) && num(v.priority)) ? null : 'must be {gain, effort, priority} or null'),
  source: (v) => (isRecord(v) && typeof v.store === 'string' && v.store !== '' && typeof v.locator === 'string' && v.locator !== '' ? null : 'must be {store, locator}'),
};

/** The contract-driven field check: why `rec` is not a valid decision record, or `[]` when it is one. */
export function checkRecord(rec: unknown, section: DecisionRecordSection): string[] {
  if (!isRecord(rec)) return ['record is not an object'];
  const errors: string[] = [];
  for (const field of section.fields) {
    if (!(field.name in rec)) {
      if (field.required) errors.push(`${field.name} is missing`);
      continue;
    }
    const check = FIELD_CHECKS[field.type];
    const why = check ? check(rec[field.name], section, rec) : `has unknown field type ${field.type}`;
    if (why) errors.push(`${field.name} ${why}`);
  }
  const allowed = typeof rec.kind === 'string' ? section.outcomes[rec.kind] : undefined;
  if (allowed && !(typeof rec.outcome === 'string' && allowed.includes(rec.outcome))) {
    errors.push(`outcome must be one of ${allowed.join('|')} for kind ${String(rec.kind)}`);
  }
  return errors;
}

type Loaded = { state: 'absent' } | { state: 'bad' } | { state: 'ok'; value: unknown };
const loadJson = (file: string): Loaded => {
  if (!fs.existsSync(file)) return { state: 'absent' };
  try {
    return { state: 'ok', value: readJsonFile(file, file) };
  } catch {
    return { state: 'bad' };
  }
};

const dateOf = (...candidates: unknown[]): string => candidates.map(str).find((c) => c !== null && DATE_LIKE.test(c)) ?? NEVER_DATED;

const logDate = (file: string, text: string): string => {
  const declared = /^last_updated:\s*(\S+)/m.exec(text.slice(0, 600))?.[1];
  return dateOf(declared, fs.statSync(file).mtime.toISOString());
};

const scopeOutcome = (kind: string): string => kind.replace(/_/g, '-');

type Sink = {
  campaignDir: string;
  repoRoot: string;
  section: DecisionRecordSection;
  configValue: Record<string, unknown>;
  opts: DecisionJournalOptions;
  ledger: Loaded;
  queue: Loaded;
  issueFor: (issueNumber: unknown) => Record<string, unknown> | null;
  routeFor: (issueNumber: unknown) => Record<string, unknown> | null;
  /** Whether free text tied to any of these issues must stay out of the journal. */
  withheld: (issues: readonly number[]) => boolean;
  add: (rec: Omit<DecisionRecord, 'repo'>) => void;
  skip: (n?: number) => void;
};

/** Stands for the text of a decision tied to a security-sensitive issue. */
const WITHHELD_TEXT = 'Security-sensitive decision (details withheld)';

/** Owner rows. `readDecisions` validates and drops rows silently, so the raw row count is read only to count what it dropped. */
function projectOwner(sink: Sink): void {
  const { campaignDir, add } = sink;
  const ownerFile = path.join(campaignDir, DECISIONS_FILE);
  const owner = loadJson(ownerFile);
  if (owner.state === 'bad') sink.skip();
  if (owner.state === 'ok') {
    const rows = isRecord(owner.value) && Array.isArray(owner.value.decisions) ? owner.value.decisions.length : null;
    const valid = readDecisions(campaignDir);
    sink.skip(rows === null ? 1 : rows - valid.length);
    valid.forEach((d, i) => {
      const issues = [...new Set([...(d.refs ?? []), ...(d.concept_approval ? [d.concept_approval.issue] : [])])].filter((n) => Number.isInteger(n) && n > 0);
      const redacted = sink.withheld(issues);
      add({
        id: d.id ? `owner:${d.id}` : `${DECISIONS_FILE}#${i}`,
        kind: 'owner', at: d.date, actor: 'owner', refs: { issues, prs: [] },
        text: redacted ? WITHHELD_TEXT : d.text, reason: null, outcome: redacted ? null : str(d.answer), pareto: null,
        source: { store: DECISIONS_FILE, locator: `decisions[${i}]` },
      });
    });
  }
}

/** Parked questions: a malformed file makes the reader throw, which counts as one skipped source. */
function projectParked(sink: Sink): void {
  const { campaignDir, add } = sink;
  try {
    for (const d of readPendingDecisions(campaignDir).decisions) {
      const refs = posInts(d.blocks);
      const redacted = sink.withheld(refs);
      add({
        id: `parked:${d.id}`, kind: 'parked', at: d.created_at, actor: 'orchestrator', refs: { issues: refs, prs: [] },
        text: redacted ? WITHHELD_TEXT : d.question,
        reason: redacted ? null : str(d.evidence), outcome: 'open', pareto: null,
        source: { store: 'pending-decisions.json', locator: d.id },
      });
    }
  } catch {
    sink.skip();
  }
}

/** Scope arbitration. Parked and deferred entries are Pareto arbitrations, the rest owner decisions. */
function projectScope(sink: Sink): void {
  const { configValue, add } = sink;
  const entries = isRecord(configValue.campaign_scope) && Array.isArray(configValue.campaign_scope.entries) ? configValue.campaign_scope.entries : null;
  const scope = readScopeEntries(configValue);
  if (entries) sink.skip(entries.length - scope.length);
  scope.forEach((e, i) => {
    const arbitration = e.kind === 'parked' || e.kind === 'deferred';
    const redacted = sink.withheld(e.refs ?? []);
    add({
      id: `campaign_scope#${i}`, kind: arbitration ? 'pareto' : 'owner', at: e.set_at, actor: 'owner', refs: { issues: e.refs ?? [], prs: [] },
      text: redacted ? WITHHELD_TEXT : e.text, reason: redacted ? null : e.reason ?? null, outcome: scopeOutcome(e.kind), pareto: null,
      source: { store: 'config.json', locator: `campaign_scope.entries[${i}]` },
    });
  });
}

/** Ledger: route records and Pareto arbitrations on findings. */
function projectLedger(sink: Sink): void {
  const { ledger, opts, add } = sink;
  const ledgerFile = 'findings-ledger.json';
  if (ledger.state === 'bad') sink.skip();
  if (ledger.state === 'ok' && isRecord(ledger.value)) {
    const refreshed = ledger.value.refreshed_at;
    const routes = Array.isArray(ledger.value.routing_decisions) ? ledger.value.routing_decisions : [];
    routes.forEach((r: unknown, i: number) => {
      if (!isRecord(r)) return void sink.skip();
      const flags = isRecord(r.route) ? r.route : {};
      const set = Object.keys(flags).filter((k) => flags[k] === true && (k.startsWith('needs_') || k === 'security_review_required' || k === 'docs_impact' || k === 'ui'));
      const shape = [str(flags.plan_mode), str(flags.task_type)].filter(Boolean).join('/');
      const redacted = isSecuritySensitive(sink.issueFor(r.issue_ref), flags) && !opts.includeSecurityText;
      add({
        id: str(r.id) ? `route:${String(r.id)}` : `${ledgerFile}#${i}`,
        kind: ROUTE_KIND, at: dateOf(r.created_at, refreshed), actor: 'router', refs: { issues: posInts([r.issue_ref]), prs: [] },
        text: `Route${shape ? ` ${shape}` : ''}: ${set.length ? set.join(', ') : 'no flags set'}`, reason: redacted ? null : str(r.rationale), outcome: null, pareto: null,
        source: { store: ledgerFile, locator: `routing_decisions[${i}]` },
      });
    });
    const findings = Array.isArray(ledger.value.findings) ? ledger.value.findings : [];
    findings.forEach((f: unknown, i: number) => {
      if (!isRecord(f)) return void sink.skip();
      const scored = num(f.gain) && num(f.effort);
      const outcome = f.status === 'not-worth' || (f.status === 'deferred' && scored) ? String(f.status) : null;
      if (!outcome) return;
      const vcode = str(f.vcode);
      const issues = [...new Set([...posInts([f.issue_ref]), ...posInts([f.deferred_to_issue])])];
      const redacted = (Boolean(vcode?.startsWith('V-SEC-')) && !opts.includeSecurityText) || sink.withheld(issues);
      const text = (redacted ? null : str(f.summary)) ?? vcode ?? 'finding';
      add({
        id: str(f.id) ? `pareto:${String(f.id)}` : `${ledgerFile}#${i}`,
        kind: 'pareto', at: dateOf(f.reconciled_at, f.updated_at, f.created_at, refreshed), actor: 'orchestrator',
        refs: { issues, prs: posInts([f.pr_ref]) },
        text, reason: redacted ? null : str(f.reason) ?? str(f.note), outcome,
        pareto: scored ? { gain: f.gain as number, effort: f.effort as number, priority: num(f.priority) ? f.priority : (f.gain as number) * (11 - (f.effort as number)) } : null,
        source: { store: ledgerFile, locator: `findings[${i}]` },
      });
    });
  }
}

/** Issues filed at a Pareto priority of 30 or more (the P4 bucket is below the filing gate). */
function projectQueue(sink: Sink): void {
  const { queue, opts, add } = sink;
  if (queue.state === 'bad') sink.skip();
  if (queue.state === 'ok' && isRecord(queue.value) && isRecord(queue.value.issues)) {
    for (const [key, issue] of Object.entries(queue.value.issues)) {
      if (!isRecord(issue) || issue.pareto === undefined || issue.pareto === null) continue;
      const p = issue.pareto;
      if (!isRecord(p) || !num(p.gain) || !num(p.effort) || !num(p.priority)) {
        sink.skip();
        continue;
      }
      if (paretoBucket(p.priority) === 'P4') continue;
      const redacted = isSecuritySensitive(issue, sink.routeFor(Number(key))) && !opts.includeSecurityText;
      add({
        id: `pareto:${key}`, kind: 'pareto', at: dateOf(p.scored_at, queue.value.refreshed_at), actor: 'orchestrator',
        refs: { issues: posInts([Number(key)]), prs: posInts([issue.pr]) },
        text: `#${key} filed at Pareto ${p.priority}${str(issue.title) ? `: ${str(issue.title)}` : ''}`, reason: redacted ? null : str(p.rationale), outcome: 'filed',
        pareto: { gain: p.gain, effort: p.effort, priority: p.priority },
        source: { store: 'queue.json', locator: `issues.${key}.pareto` },
      });
    }
  }
}

/** Implementation decision records: the live log, then the rotated archives on request. */
function projectImplLog(sink: Sink): void {
  const { repoRoot, section, opts, add } = sink;
  const logs = [path.join(repoRoot, DECISION_LOG_RELATIVE)];
  if (opts.includeArchives) {
    const dir = path.join(repoRoot, DECISION_LOG_ARCHIVE_DIR);
    const archived = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /^decision-log-.*\.md$/.test(n)).sort() : [];
    logs.push(...archived.map((n) => path.join(dir, n)));
  }
  const perIssue = new Map<string, number>();
  const columns = section.decision_log_columns;
  logs.filter((file) => fs.existsSync(file)).forEach((file) => {
    const text = fs.readFileSync(file, 'utf-8');
    const at = logDate(file, text);
    const store = path.relative(repoRoot, file);
    text.split('\n').forEach((line, lineNo) => {
      if (!line.trim().startsWith('|')) return;
      const cells = splitUnescapedPipes(line.trim().replace(/^\|/, '').replace(/\|$/, '')).map((c) => unescapeTableCell(c.trim()));
      if (cells.every((c) => /^:?-+:?$/.test(c)) || cells[0].toLowerCase() === columns[0].toLowerCase()) return;
      if (cells.length !== columns.length) return void sink.skip();
      const [issueCell, kind, , decision, why] = cells;
      // A cell reads `PR #428 / #421` (PR first, then the issue) or a bare issue number.
      const prPart = /PR\s*#?(\d+)/i.exec(issueCell);
      const prs = prPart ? [Number(prPart[1])].filter((n) => n > 0) : [];
      const numbers = [...new Set((issueCell.replace(/PR\s*#?\d+/gi, '').match(/\d+/g) ?? []).map(Number))].filter((n) => n > 0);
      const nativeId = numbers[0] !== undefined ? String(numbers[0]) : null;
      const seen = (perIssue.get(nativeId ?? '') ?? 0) + 1;
      perIssue.set(nativeId ?? '', seen);
      const redacted = sink.withheld(numbers);
      add({
        id: nativeId ? `impl:${nativeId}#${seen}` : `decision-log#${lineNo}`,
        kind: 'impl', at, actor: 'implementer', refs: { issues: numbers, prs },
        text: redacted ? WITHHELD_TEXT : decision, reason: redacted ? null : why || null, outcome: kind,
        pareto: null, source: { store, locator: `line ${lineNo + 1}` },
      });
    });
  });
}

/** Position of an owner decision in `owner-decisions.json` (the file is append-only, so a higher one is newer); -1 for any other record. */
export const ownerIndex = (r: DecisionRecord): number => {
  const m = r.source.store === DECISIONS_FILE ? /^decisions\[(\d+)\]$/.exec(r.source.locator) : null;
  return m ? Number(m[1]) : -1;
};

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
  const queueIssues = queue.state === 'ok' && isRecord(queue.value) && isRecord(queue.value.issues) ? queue.value.issues : null;
  const routeIdNum = (id: unknown): number => Number(String(id ?? '').replace(/\D/g, '')) || 0;
  const routesByIssue = new Map<number, { num: number; route: Record<string, unknown> }>();
  if (ledger.state === 'ok' && isRecord(ledger.value) && Array.isArray(ledger.value.routing_decisions)) {
    for (const r of ledger.value.routing_decisions) {
      if (!isRecord(r) || !Number.isInteger(r.issue_ref) || (r.issue_ref as number) <= 0 || !isRecord(r.route)) continue;
      const num = routeIdNum(r.id);
      const prev = routesByIssue.get(r.issue_ref as number);
      if (prev === undefined || num >= prev.num) routesByIssue.set(r.issue_ref as number, { num, route: r.route });
    }
  }
  const issueFor = (issueNumber: unknown): Record<string, unknown> | null => {
    if (typeof issueNumber !== 'number' || !Number.isInteger(issueNumber) || issueNumber <= 0) return null;
    const issue = queueIssues?.[String(issueNumber)];
    return isRecord(issue) ? issue : null;
  };
  const routeFor = (issueNumber: unknown): Record<string, unknown> | null =>
    typeof issueNumber === 'number' && Number.isInteger(issueNumber) && issueNumber > 0
      ? routesByIssue.get(issueNumber)?.route ?? null
      : null;

  const sink: Sink = {
    campaignDir, repoRoot, section, configValue, opts, ledger, queue, issueFor, routeFor,
    withheld: (issues) => !opts.includeSecurityText && issues.some((n) => isSecuritySensitive(issueFor(n), routeFor(n))),
    add: (rec) => {
      const full: DecisionRecord = { ...rec, repo };
      if (checkRecord(full, section).length) skipped++;
      else records.push(full);
    },
    skip: (n = 1) => { skipped += n; },
  };
  [projectOwner, projectParked, projectScope, projectLedger, projectQueue, projectImplLog].forEach((project) => project(sink));

  const time = (r: DecisionRecord): number => Date.parse(r.at);
  records.sort((a, b) => time(b) - time(a) || ownerIndex(b) - ownerIndex(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { records, skipped };
}

/** The records matching every given filter; with no `kind`, `route` records are left out. */
export function filterRecords(records: DecisionRecord[], filters: RecordFilters = {}): DecisionRecord[] {
  const since = filters.since === undefined ? null : Date.parse(filters.since);
  if (since !== null && Number.isNaN(since)) throw new RangeError(`since must be an ISO date, got ${filters.since}`);
  const needle = filters.text?.toLowerCase();
  return records.filter((r) =>
    (filters.kind === undefined ? r.kind !== ROUTE_KIND : r.kind === filters.kind) &&
    (filters.issue === undefined || r.refs.issues.includes(filters.issue)) &&
    (filters.pr === undefined || r.refs.prs.includes(filters.pr)) &&
    (filters.actor === undefined || r.actor === filters.actor) &&
    (since === null || Date.parse(r.at) >= since) &&
    (needle === undefined || r.text.toLowerCase().includes(needle) || (r.reason ?? '').toLowerCase().includes(needle)));
}
