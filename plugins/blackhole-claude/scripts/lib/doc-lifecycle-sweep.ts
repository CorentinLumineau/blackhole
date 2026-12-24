import * as fs from 'fs';
import * as path from 'path';
import { parseFrontmatterFields, parseMdFrontmatter } from './build/content.ts';
import { walkMdFilesAbs } from './check-common.ts';
import { isArchivedDocPath, resolveDocContract, type ArchiveRule } from './doc-contract.ts';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import { isAdrPath, isNonEnumStatus, STATUS_ALIASES, unquote } from './doc-status-vocabulary.ts';
import { readJsonFile } from './fs.ts';
import { parseReviewTrigger } from './review-trigger-grammar.ts';

export const AMBIGUITY_LIMIT_THRESHOLD = 0.1;

export type IssueSource = 'frontmatter' | 'trigger' | 'h1';
export type ApplyLimit = 'all' | 'issue_key_and_strict_trigger';

export type NonEnumStatusEntry = { path: string; status: string };
export type StaleCurrentEntry = {
  path: string;
  status: string;
  issue: number;
  source: IssueSource;
  queue_status: string;
};
export type ArchivedOpenEntry = {
  path: string;
  issue: number;
  source: IssueSource;
  queue_status: string;
};
export type AmbiguousIssueEntry = { path: string; issues: number[]; reason: string };

export type DocLifecycleSweepReport = {
  non_enum: NonEnumStatusEntry[];
  stale_current: StaleCurrentEntry[];
  archived_open: ArchivedOpenEntry[];
  ambiguous: AmbiguousIssueEntry[];
  candidates: number;
  ambiguity_ratio: number;
  apply_limit: ApplyLimit;
  lifecycle_debt: number;
};

type QueueJsonShape = { issues?: Record<string, { status?: string }> };

// A repo-qualified reference (`monorepo#12`, `org/repo#12`) names another repo's issue, never ours.
const CROSS_REPO_REF = /[\w.-]+(?:\/[\w.-]+)?#\d+/g;
const H1_ISSUE_HEADING = /^#\s+(?:Plan|Design Note)\s+-\s+Issue\s+(#\d+(?:\s*(?:,|\/|&|\+|and|or)\s*#?\d+)*)/;

const uniquePositiveInts = (matches: Iterable<RegExpMatchArray>): number[] => {
  const seen = new Set<number>();
  for (const m of matches) {
    const n = Number(m[1] ?? m[0]);
    if (Number.isInteger(n) && n > 0) seen.add(n);
  }
  return Array.from(seen);
};

const extractFrontmatterIssues = (raw: string | undefined): number[] => {
  const val = unquote((raw ?? '').trim()).replace(CROSS_REPO_REF, '');
  if (!val) return [];
  return uniquePositiveInts(val.matchAll(/\b(\d+)\b/g));
};

const extractTriggerIssues = (raw: string | undefined): number[] => {
  const parts = unquote((raw ?? '').trim()).split(/\s*[,;/]\s*/).map((part) => parseReviewTrigger(part));
  const issues = parts.flatMap((t) => (t.kind === 'issue-close' ? [t.issue] : []));
  return issues.length === parts.length ? Array.from(new Set(issues)) : [];
};

const extractH1Issues = (body: string): number[] => {
  const h1 = /^#\s+(.+)$/m.exec(body)?.[0] ?? '';
  const match = H1_ISSUE_HEADING.exec(h1);
  if (!match) return [];
  return uniquePositiveInts(match[1].matchAll(/\b(\d+)\b/g));
};

type IssueResolution =
  | { kind: 'none' }
  | { kind: 'resolved'; issue: number; source: IssueSource }
  | { kind: 'ambiguous'; issues: number[]; reason: string };

const resolvePlanIssue = (fm: Record<string, string>, body: string): IssueResolution => {
  const candidates: Array<{ source: IssueSource; issues: number[] }> = [
    { source: 'frontmatter', issues: extractFrontmatterIssues(fm.issue) },
    { source: 'trigger', issues: extractTriggerIssues(fm.review_trigger) },
    { source: 'h1', issues: extractH1Issues(body) },
  ];
  const tiers = candidates.filter((t) => t.issues.length > 0);

  if (tiers.length === 0) return { kind: 'none' };

  const allIssues = Array.from(new Set(tiers.flatMap((t) => t.issues))).sort((a, b) => a - b);
  if (tiers[0].issues.length > 1) {
    return {
      kind: 'ambiguous',
      issues: allIssues,
      reason: `multiple issues in ${tiers[0].source}: ${tiers[0].issues.map((n) => `#${n}`).join(', ')}`,
    };
  }
  if (allIssues.length > 1) {
    return {
      kind: 'ambiguous',
      issues: allIssues,
      reason: `conflicting issues across signals: ${tiers.map((t) => `${t.source}=#${t.issues.join(',#')}`).join('; ')}`,
    };
  }
  return { kind: 'resolved', issue: allIssues[0], source: tiers[0].source };
};

const isExcludedDocPath = (relPath: string, rule: ArchiveRule): boolean =>
  path.basename(relPath) === 'INDEX.md' ||
  relPath.startsWith('decisions/') ||
  isAdrPath(relPath) ||
  isArchivedDocPath(relPath, rule);

const isPlanOrDesign = (relPath: string, docType: string): boolean =>
  docType === 'plan' || docType === 'design' || relPath.startsWith('plans/') || relPath.startsWith('designs/');

const emptyReport = (): DocLifecycleSweepReport => ({
  non_enum: [],
  stale_current: [],
  archived_open: [],
  ambiguous: [],
  candidates: 0,
  ambiguity_ratio: 0,
  apply_limit: 'all',
  lifecycle_debt: 0,
});

const readQueueIssues = (queuePath: string): Record<string, { status?: string }> | null => {
  if (!queuePath || !fs.existsSync(queuePath)) return null;
  const parsed = readJsonFile(queuePath, queuePath) as QueueJsonShape;
  return parsed.issues ?? null;
};

/**
 * Offline read-only sweep of `documentation/` for non-enum lifecycle statuses, stale current/draft
 * plans on terminal issues, and archived plans on open issues.
 */
export const sweepDocLifecycle = (
  repoRoot: string,
  opts?: { queuePath?: string; docsDir?: string },
): DocLifecycleSweepReport => {
  const docsDir = opts?.docsDir ?? path.join(repoRoot, 'documentation');
  if (!fs.existsSync(docsDir) || !fs.statSync(docsDir).isDirectory()) return emptyReport();

  const queuePath = opts?.queuePath !== undefined ? opts.queuePath : path.join(repoRoot, '.blackhole', 'queue.json');
  const queueIssues = readQueueIssues(queuePath);

  const non_enum: NonEnumStatusEntry[] = [];
  const stale_current: StaleCurrentEntry[] = [];
  const archived_open: ArchivedOpenEntry[] = [];
  const ambiguous: AmbiguousIssueEntry[] = [];
  let candidates = 0;

  const archiveRule = resolveDocContract(repoRoot).contract.archive;
  const relPaths = walkMdFilesAbs(docsDir)
    .map((abs) => path.relative(docsDir, abs).split(path.sep).join('/'))
    .filter((rel) => !isExcludedDocPath(rel, archiveRule))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const relPath of relPaths) {
    const content = fs.readFileSync(path.join(docsDir, relPath), 'utf-8');
    const { frontmatter, body } = parseMdFrontmatter(content);
    const fm = parseFrontmatterFields(frontmatter);
    const status = unquote((fm.status ?? '').trim());
    const docType = unquote((fm.type ?? '').trim());

    if (isNonEnumStatus(status)) {
      non_enum.push({ path: relPath, status });
    }

    if (!isPlanOrDesign(relPath, docType)) continue;

    const resolution = resolvePlanIssue(fm, body);
    if (resolution.kind === 'none') continue;

    candidates++;
    if (resolution.kind === 'ambiguous') {
      ambiguous.push({ path: relPath, issues: resolution.issues, reason: resolution.reason });
      continue;
    }

    const queueStatus = queueIssues?.[String(resolution.issue)]?.status;
    if (typeof queueStatus !== 'string') continue;

    const effectiveStatus = STATUS_ALIASES[status]?.status ?? status;
    const isTerminal = DONE_STATUSES.includes(queueStatus);

    if (effectiveStatus === 'current' && isTerminal) {
      stale_current.push({
        path: relPath,
        status,
        issue: resolution.issue,
        source: resolution.source,
        queue_status: queueStatus,
      });
    } else if (status === 'archived' && !isTerminal) {
      archived_open.push({
        path: relPath,
        issue: resolution.issue,
        source: resolution.source,
        queue_status: queueStatus,
      });
    }
  }

  const ambiguity_ratio = candidates > 0 ? ambiguous.length / candidates : 0;
  const apply_limit: ApplyLimit = ambiguity_ratio > AMBIGUITY_LIMIT_THRESHOLD ? 'issue_key_and_strict_trigger' : 'all';
  const lifecycle_debt = new Set([
    ...non_enum.map((e) => e.path),
    ...stale_current.map((e) => e.path),
    ...archived_open.map((e) => e.path),
  ]).size;

  return {
    non_enum,
    stale_current,
    archived_open,
    ambiguous,
    candidates,
    ambiguity_ratio,
    apply_limit,
    lifecycle_debt,
  };
};
