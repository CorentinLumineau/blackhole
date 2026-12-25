import * as fs from 'fs';
import * as path from 'path';
import { runGhApiRestJson } from './forge-adapter/cli.ts';
import {
  isRegenerableRootIndex,
  renderRootIndexFile,
  setIndexStatusCell,
} from './doc-index-generate.ts';
import { resolveDocContract } from './doc-contract.ts';
import { sweepDocLifecycle, type StaleCurrentEntry } from './doc-lifecycle-sweep.ts';
import { archiveDocInContent, type TerminalOutcome } from './doc-status-vocabulary.ts';

/** The subset of a GitHub REST issue row the close-reason lookup needs. */
export type ClosedIssueRow = { number: number; state_reason?: string | null; pull_request?: unknown };
export type ClosedIssuePager = (page: number, perPage: number) => ClosedIssueRow[];

export const CLOSED_ISSUES_PAGE_SIZE = 100;
export const CLOSED_ISSUES_MAX_PAGES = 50;

/** Last changed first: an issue the campaign just closed is on the first pages, however old it is. */
export const makeGhClosedIssuePager =
  (repo: string): ClosedIssuePager =>
  (page, perPage) =>
    runGhApiRestJson<ClosedIssueRow[]>('GET', `repos/${repo}/issues?state=closed&sort=updated&per_page=${perPage}&page=${page}`);

/**
 * Close reason (`state_reason`) of each wanted issue the forge lists as closed. Pages until every
 * wanted number is seen, a short page ends the list or `maxPages` are read: one wanted issue that is
 * not closed would otherwise read the whole history. Pull requests share the endpoint and are
 * dropped. An issue absent from the result is not confirmed closed. With nothing wanted the pager
 * is never called.
 */
export const confirmClosedIssues = (
  pager: ClosedIssuePager,
  wanted: Iterable<number>,
  perPage = CLOSED_ISSUES_PAGE_SIZE,
  maxPages = CLOSED_ISSUES_MAX_PAGES,
): Map<number, string | null> => {
  const pending = new Set(wanted);
  const reasons = new Map<number, string | null>();
  for (let page = 1; pending.size > 0 && page <= maxPages; page++) {
    const rows = pager(page, perPage);
    for (const row of rows) {
      if (row.pull_request || !pending.has(row.number)) continue;
      reasons.set(row.number, row.state_reason ?? null);
      pending.delete(row.number);
    }
    if (rows.length < perPage) break;
  }
  return reasons;
};

const outcomeFor = (reason: string | null | undefined): TerminalOutcome | undefined =>
  reason === 'completed' ? 'implemented' : reason === 'not_planned' ? 'not-planned' : undefined;

export type AppliedEntry = { path: string; issue: number; outcome: TerminalOutcome };
export type PendingEntry = { path: string; issue: number; reason: string };
export type ApplyIndexResult = { mode: 'absent' | 'foreign' | 'regenerated'; changed: boolean };
export type ApplyResult = {
  applied: AppliedEntry[];
  unconfirmed: PendingEntry[];
  skipped: PendingEntry[];
  index: ApplyIndexResult;
};

const writeAtomic = (file: string, content: string): void => {
  fs.writeFileSync(`${file}.tmp`, content, 'utf-8');
  fs.renameSync(`${file}.tmp`, file);
};

const describeReason = (reason: string | null | undefined, listed: boolean): string =>
  listed ? `forge close reason: ${reason ?? 'none'}` : `not found in the forge closed-issue list (at most ${CLOSED_ISSUES_MAX_PAGES} pages read)`;

/**
 * Archives, in place, the stale `current` docs whose single issue the forge confirms closed, sets
 * `outcome` from the close reason and updates each doc's INDEX Status cell. The forge is read
 * before any write, so a forge error leaves the tree untouched. No file is moved or deleted.
 */
export const applyLifecycle = (
  repoRoot: string,
  opts: { pager: ClosedIssuePager; queuePath?: string; docsDir?: string; perPage?: number },
): ApplyResult => {
  const docsDir = opts.docsDir ?? path.join(repoRoot, 'documentation');
  const report = sweepDocLifecycle(repoRoot, { queuePath: opts.queuePath, docsDir });

  const skipped: PendingEntry[] = [];
  const eligible: StaleCurrentEntry[] = [];
  for (const entry of report.stale_current) {
    if (report.apply_limit === 'issue_key_and_strict_trigger' && entry.source === 'h1') {
      skipped.push({ path: entry.path, issue: entry.issue, reason: 'h1_over_ambiguity_limit' });
    } else {
      eligible.push(entry);
    }
  }

  const reasons = confirmClosedIssues(opts.pager, eligible.map((e) => e.issue), opts.perPage);

  const unconfirmed: PendingEntry[] = [];
  const confirmed: Array<{ entry: StaleCurrentEntry; outcome: TerminalOutcome }> = [];
  for (const entry of eligible) {
    const outcome = outcomeFor(reasons.get(entry.issue));
    if (outcome) confirmed.push({ entry, outcome });
    else unconfirmed.push({ path: entry.path, issue: entry.issue, reason: describeReason(reasons.get(entry.issue), reasons.has(entry.issue)) });
  }

  const docs = confirmed.flatMap(({ entry, outcome }) => {
    const file = path.join(docsDir, entry.path);
    const raw = fs.readFileSync(file, 'utf-8');
    const next = archiveDocInContent(raw, outcome);
    return next === raw ? [] : [{ entry, outcome, file, next }];
  });

  const indexFile = path.join(docsDir, 'INDEX.md');
  const indexRaw = fs.existsSync(indexFile) ? fs.readFileSync(indexFile, 'utf-8') : null;
  const index: ApplyIndexResult = { mode: 'absent', changed: false };

  if (indexRaw !== null && !isRegenerableRootIndex(indexRaw)) {
    index.mode = 'foreign';
    let content = indexRaw;
    for (const { entry } of docs) content = setIndexStatusCell(content, entry.path, 'archived').content;
    if (content !== indexRaw) {
      writeAtomic(indexFile, content);
      index.changed = true;
    }
  }

  for (const { file, next } of docs) writeAtomic(file, next);

  if (indexRaw !== null && index.mode !== 'foreign') {
    index.mode = 'regenerated';
    if (docs.length > 0) {
      const regenerated = renderRootIndexFile(indexRaw, docsDir, resolveDocContract(repoRoot).contract.archive);
      if (regenerated !== indexRaw) {
        writeAtomic(indexFile, regenerated);
        index.changed = true;
      }
    }
  }

  return {
    applied: docs.map(({ entry, outcome }) => ({ path: entry.path, issue: entry.issue, outcome })),
    unconfirmed,
    skipped,
    index,
  };
};
