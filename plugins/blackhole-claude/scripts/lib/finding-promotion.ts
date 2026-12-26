import * as fs from 'fs';
import * as path from 'path';
import { readScope } from '../forge-scope.ts';
import { readJsonFile } from './fs.ts';
import type { ForgeAdapter, IssueCreateParams } from './forge-adapter/types.ts';
import { formatParetoLine, paretoLabel, paretoPriority } from './pareto.ts';
import { installStateFile } from './state-write-guard.ts';
import { LEGACY_STATUS_ALIASES, OUTCOME_STATUSES } from './worker-json/constants.ts';

// A lesson caught twice becomes a deterministic check. Naming the lesson (a row's `pattern`) is the
// reviewer's judgment; counting the rows and filing the one issue per pattern happen here.

export type PatternRow = {
  id: string;
  vcode?: string | null;
  status?: string | null;
  file?: string | null;
  line?: number | null;
  pattern?: string;
  promotion_issue?: number | null;
  [key: string]: unknown;
};

export type PromotionAdapter = Pick<ForgeAdapter, 'issueList' | 'issueCreate'>;

export type PromotionConfig = Parameters<typeof readScope>[0];

type Ledger = { findings: PatternRow[]; [key: string]: unknown };

const RECURRENCE_THRESHOLD = 2;
// The title dedup must see every issue ever filed; an adapter's default page cap would hide old ones.
export const TITLE_SEARCH_LIMIT = 100_000;
const SCORE = { gain: 6, effort: 4 };
const SPAN_MAX = 200;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const requireSlug = (pattern: string): void => {
  if (!SLUG.test(pattern)) throw new Error(`pattern ${JSON.stringify(pattern)} is not a kebab-case slug`);
};

const LADDER = [
  '1. Types: make the wrong form fail to type-check.',
  '2. Module boundaries: forbid the import or the layering that allows it.',
  '3. Zero-baseline lint: a rule that starts with no allowed violation.',
  '4. CI test: a test that fails on the pattern.',
];

export const promotionTitle = (pattern: string): string => `[Kaizen] promote: ${pattern}`;

/** False for a finding judged wrong, intentional or not worth fixing: it teaches nothing. */
const counts = (row: PatternRow): boolean => {
  const status = row.status ?? '';
  return !(OUTCOME_STATUSES as readonly string[]).includes(LEGACY_STATUS_ALIASES[status] ?? status);
};

const patternsOf = (rows: PatternRow[]): string[] => [...new Set(rows.flatMap((r) => (r.pattern ? [r.pattern] : [])))];

const promotionOf = (rows: PatternRow[], pattern: string): number | null =>
  rows.find((r) => r.pattern === pattern && r.promotion_issue)?.promotion_issue ?? null;

const isDue = (rows: PatternRow[], pattern: string): boolean => {
  const ids = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.pattern !== pattern || !row.vcode || !counts(row)) continue;
    ids.set(row.vcode, (ids.get(row.vcode) ?? new Set<string>()).add(row.id));
  }
  return [...ids.values()].some((group) => group.size >= RECURRENCE_THRESHOLD);
};

const stamp = (rows: PatternRow[], pattern: string, issue: number): PatternRow[] =>
  rows.map((r) => (r.pattern === pattern && !r.promotion_issue ? { ...r, promotion_issue: issue } : r));

// Ledger text is untrusted: one line, inside a code span so that no mention or markup in it takes effect.
const codeSpan = (text: string): string => {
  const flat = text.replace(/`/g, '').replace(/\s+/g, ' ').trim();
  return `\`${flat.length > SPAN_MAX ? `${flat.slice(0, SPAN_MAX - 1)}…` : flat}\``;
};

/**
 * One plain path inside the repository. `file` may hold anything, such as a file followed by a home directory, and that
 * names the machine the finding was made on.
 */
const isRepoPath = (file: string): boolean => /^[\w.@+-]+(?:\/[\w.@+-]+)*$/.test(file) && !file.split('/').includes('..');

const isLedgerId = (id: unknown): boolean => /^(?:F-)?\d+$/.test(String(id));
const isVcode = (vcode: string): boolean => /^V-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(vcode);

/**
 * The issue may be public and nobody reads it before it is filed, so it never carries a summary, which is free text,
 * nor the place of a security finding, which may still be open. The id leads back to both in the ledger. A row is not
 * checked when it is read: a value that lacks its ledger shape is left out, and without a valid code the place is too,
 * because the finding may be a security one.
 */
const findingLine = (row: PatternRow): string => {
  const id = isLedgerId(row.id) ? codeSpan(String(row.id)) : 'an id that is not in the ledger format';
  if (!row.vcode || !isVcode(row.vcode)) return `- ${id}`;
  const isPublishable = row.file && isRepoPath(row.file) && !row.vcode.startsWith('V-SEC-');
  const at = isPublishable ? ` at ${codeSpan(Number.isInteger(row.line) ? `${row.file}:${row.line}` : row.file!)}` : '';
  return `- ${id} (${codeSpan(row.vcode)})${at}`;
};

const issueBody = (pattern: string, rows: PatternRow[]): string =>
  [
    `The findings ledger holds the pattern ${codeSpan(pattern)} more than once. Turn it into a deterministic check, so that review does not have to catch it again.`,
    '',
    '## Ladder',
    '',
    'Take the first rung that can express the check:',
    '',
    ...LADDER,
    '',
    'A written rule alone is never the answer.',
    '',
    '## Findings',
    '',
    ...rows.filter((r) => r.pattern === pattern && r.vcode && counts(r)).map(findingLine),
    '',
    formatParetoLine(SCORE),
  ].join('\n');

/** The campaign's scope labels, its own label and the Pareto label of `score`. */
export const issueLabels = (config: PromotionConfig, score: { gain: number; effort: number }): string[] => {
  const campaign = config.issue_labels?.campaign;
  return [...new Set([...(readScope(config).labels ?? []), ...(campaign ? [campaign] : []), paretoLabel(paretoPriority(score.gain, score.effort))])];
};

/** Files an issue unless one with its exact title exists, open or closed, so that a rerun files nothing twice. */
export const titleFiler = async (adapter: PromotionAdapter): Promise<(issue: IssueCreateParams) => Promise<{ number: number; reused: boolean }>> => {
  const issues = [...(await adapter.issueList({ state: 'all', limit: TITLE_SEARCH_LIMIT }))];
  return async (issue) => {
    const existing = issues.find((i) => i.title === issue.title);
    if (existing) return { number: existing.number, reused: true };
    const created = await adapter.issueCreate(issue);
    issues.push(created);
    return { number: created.number, reused: false };
  };
};

const readLedger = (ledgerPath: string): Ledger => {
  const ledger = readJsonFile(ledgerPath, ledgerPath) as Partial<Ledger>;
  if (!Array.isArray(ledger.findings)) throw new Error(`${ledgerPath}: no findings array`);
  return ledger as Ledger;
};

/**
 * Applies `update` to the ledger as it is on disk now and installs it through the write guard: another writer may have
 * changed rows since the caller read them. An unchanged ledger is left untouched.
 */
const updateLedger = (ledgerPath: string, update: (rows: PatternRow[]) => PatternRow[]): void => {
  const ledger = readLedger(ledgerPath);
  const findings = update(ledger.findings);
  if (JSON.stringify(ledger.findings) === JSON.stringify(findings)) return;
  const result = installStateFile({
    livePath: ledgerPath,
    archiveDir: path.join(path.dirname(ledgerPath), 'archive'),
    content: JSON.stringify({ ...ledger, findings, refreshed_at: new Date().toISOString() }, null, 2),
    entityKey: 'findings',
  });
  if (!result.ok) throw new Error(`state-write-guard refused install: ${result.reason}`);
};

/** Gives the rows of an already promoted pattern the number the others carry. */
const stampKnown = (rows: PatternRow[]): PatternRow[] =>
  patternsOf(rows).reduce((acc, pattern) => {
    const issue = promotionOf(acc, pattern);
    return issue ? stamp(acc, pattern, issue) : acc;
  }, rows);

/**
 * Names the lesson of the rows `ids`; all or nothing. A row moved to another pattern loses
 * `promotion_issue`, which belongs to the pattern it leaves.
 */
export function tagPattern(ledgerPath: string, ids: string[], pattern: string): void {
  requireSlug(pattern);
  if (ids.length === 0) throw new Error('--ids names no finding');
  const wanted = new Set(ids);
  updateLedger(ledgerPath, (rows) => {
    const known = new Set(rows.map((row) => String(row.id)));
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length) throw new Error(`no finding with id ${unknown.join(', ')}`);
    return rows.map((row) => {
      if (!wanted.has(String(row.id)) || row.pattern === pattern) return row;
      const { promotion_issue: _old, ...rest } = row;
      return { ...rest, pattern };
    });
  });
}

export type PromotionResult = {
  /** Patterns caught twice that no row yet links to an issue. */
  due: string[];
  filed: { pattern: string; number: number }[];
  reused: { pattern: string; number: number }[];
};

/**
 * Files one issue for each due pattern (`titleFiler`) and stamps its number on every row of the pattern. A dry run
 * calls no forge and writes nothing.
 */
export async function promoteFindings({
  ledgerPath,
  adapter,
  config,
  dryRun = false,
}: {
  ledgerPath: string;
  adapter: PromotionAdapter;
  config: PromotionConfig;
  dryRun?: boolean;
}): Promise<PromotionResult> {
  if (!fs.existsSync(ledgerPath)) throw new Error(`Ledger file not found: ${ledgerPath}`);
  const findings = stampKnown(readLedger(ledgerPath).findings);
  const due = patternsOf(findings).filter((p) => !promotionOf(findings, p) && isDue(findings, p));
  const result: PromotionResult = { due, filed: [], reused: [] };
  due.forEach(requireSlug);
  if (dryRun) return result;
  updateLedger(ledgerPath, stampKnown);
  if (due.length === 0) return result;

  const file = await titleFiler(adapter);
  for (const pattern of due) {
    const { number, reused } = await file({ title: promotionTitle(pattern), body: issueBody(pattern, findings), labels: issueLabels(config, SCORE) });
    result[reused ? 'reused' : 'filed'].push({ pattern, number });
    updateLedger(ledgerPath, (rows) => stamp(rows, pattern, number));
  }
  return result;
}
