import type { DecisionRecordSection } from '../doc-contract.ts';

// Schema types, primitive guards, security-sensitivity predicates, and contract-driven record
// validation shared across the decision-journal projectors and query builder (ADR-083 D1/D2).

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
export type Loaded = { state: 'absent' } | { state: 'bad' } | { state: 'ok'; value: unknown };
export type Sink = {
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

/** The record kind the default decision views hide; the one definition the journal and the status page share. */
export const ROUTE_KIND = 'route';
/** Stands for the text of a decision tied to a security-sensitive issue. */
export const WITHHELD_TEXT = 'Security-sensitive decision (details withheld)';
const NEVER_DATED = '1970-01-01';
const SECURITY_CODE = /\bV-SEC-\d+/i;
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
export const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const posInts = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n) && n > 0) : []);
export const dateOf = (...candidates: unknown[]): string =>
  candidates.map(str).find((c) => c !== null && DATE_LIKE.test(c)) ?? NEVER_DATED;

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

const isPosIntArray = (v: unknown): boolean => Array.isArray(v) && v.every((n) => Number.isInteger(n) && n > 0);
const isNonEmptyString = (v: unknown): boolean => typeof v === 'string' && v !== '';

const FIELD_CHECKS: Record<string, (v: unknown, section: DecisionRecordSection, rec: Record<string, unknown>) => string | null> = {
  string: (v) => (isNonEmptyString(v) ? null : 'must be a non-empty string'),
  'string|null': (v) => (v === null || typeof v === 'string' ? null : 'must be a string or null'),
  kind: (v, s) => (typeof v === 'string' && s.kinds.includes(v) ? null : `must be one of ${s.kinds.join('|')}`),
  date: (v) => (typeof v === 'string' && DATE_LIKE.test(v) && !Number.isNaN(Date.parse(v)) ? null : 'must be an ISO date or datetime'),
  refs: (v) => (isRecord(v) && isPosIntArray(v.issues) && isPosIntArray(v.prs) ? null : 'must be {issues: number[], prs: number[]}'),
  'pareto|null': (v) => (v === null || (isRecord(v) && num(v.gain) && num(v.effort) && num(v.priority)) ? null : 'must be {gain, effort, priority} or null'),
  source: (v) => (isRecord(v) && isNonEmptyString(v.store) && isNonEmptyString(v.locator) ? null : 'must be {store, locator}'),
};

function checkField(
  rec: Record<string, unknown>,
  field: DecisionRecordSection['fields'][number],
  section: DecisionRecordSection,
): string | null {
  if (!(field.name in rec)) return field.required ? `${field.name} is missing` : null;
  const check = FIELD_CHECKS[field.type];
  const why = check ? check(rec[field.name], section, rec) : `has unknown field type ${field.type}`;
  return why ? `${field.name} ${why}` : null;
}

/** The contract-driven field check: why `rec` is not a valid decision record, or `[]` when it is one. */
export function checkRecord(rec: unknown, section: DecisionRecordSection): string[] {
  if (!isRecord(rec)) return ['record is not an object'];
  const errors: string[] = [];
  for (const field of section.fields) {
    const err = checkField(rec, field, section);
    if (err) errors.push(err);
  }
  const allowed = typeof rec.kind === 'string' ? section.outcomes[rec.kind] : undefined;
  if (allowed && !(typeof rec.outcome === 'string' && allowed.includes(rec.outcome))) {
    errors.push(`outcome must be one of ${allowed.join('|')} for kind ${String(rec.kind)}`);
  }
  return errors;
}
