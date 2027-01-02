import * as fs from 'fs';
import * as path from 'path';
import { runGhApiRestJson } from './forge-adapter/cli.ts';
import {
  activeSubfolderIndexes,
  isRegenerableRootIndex,
  renderRootIndexFile,
  renderSubfolderIndexFile,
  setIndexStatusCell,
  SUBFOLDER_DOC_INDEXES,
  subfolderIndexForRelPath,
  type SubfolderDocIndex,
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

const isRegularSubfolderIndexFile = (docsDir: string, spec: SubfolderDocIndex): boolean => {
  try {
    return (
      fs.lstatSync(path.join(docsDir, spec.folder)).isDirectory() &&
      fs.lstatSync(path.join(docsDir, spec.relPath)).isFile()
    );
  } catch {
    return false;
  }
};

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

  const docsByIndex = new Map<string, { file: string; spec: SubfolderDocIndex | null; entries: typeof docs }>();
  const rootFile = path.join(docsDir, 'INDEX.md');
  if (fs.existsSync(rootFile)) {
    docsByIndex.set('INDEX.md', { file: rootFile, spec: null, entries: [] });
  }
  const activeSubs = activeSubfolderIndexes(docsDir);
  const activeRelPaths = new Set(activeSubs.map((s) => s.relPath));
  for (const spec of SUBFOLDER_DOC_INDEXES) {
    if (activeRelPaths.has(spec.relPath) || isRegularSubfolderIndexFile(docsDir, spec)) {
      docsByIndex.set(spec.relPath, { file: path.join(docsDir, spec.relPath), spec, entries: [] });
    }
  }
  for (const docItem of docs) {
    const sub = subfolderIndexForRelPath(docsDir, docItem.entry.path);
    if (sub) {
      docsByIndex.get(sub.relPath)?.entries.push(docItem);
    } else {
      docsByIndex.get('INDEX.md')?.entries.push(docItem);
      const foreignSpec = SUBFOLDER_DOC_INDEXES.find(
        (s) => !activeRelPaths.has(s.relPath) && docItem.entry.path.startsWith(`${s.folder}/`),
      );
      if (foreignSpec) docsByIndex.get(foreignSpec.relPath)?.entries.push(docItem);
    }
  }

  const index: ApplyIndexResult = { mode: 'absent', changed: false };
  const rawByKey = new Map<string, string>();
  const foreignKeys = new Set<string>();

  for (const [key, group] of docsByIndex) {
    const raw = fs.readFileSync(group.file, 'utf-8');
    rawByKey.set(key, raw);
    const regenerable = (!group.spec || activeRelPaths.has(key)) && isRegenerableRootIndex(raw);
    if (!regenerable) {
      foreignKeys.add(key);
      if (index.mode === 'absent') index.mode = 'foreign';
      let content = raw;
      for (const { entry } of group.entries) {
        const subPath = group.spec ? entry.path.slice(group.spec.folder.length + 1) : entry.path;
        const updated = setIndexStatusCell(content, subPath, 'archived');
        content = updated.changed || !group.spec ? updated.content : setIndexStatusCell(content, entry.path, 'archived').content;
      }
      if (content !== raw) {
        writeAtomic(group.file, content);
        index.changed = true;
      }
    }
  }

  for (const { file, next } of docs) writeAtomic(file, next);

  const archiveRule = docs.length > 0 ? resolveDocContract(repoRoot).contract.archive : undefined;
  for (const [key, group] of docsByIndex) {
    if (foreignKeys.has(key)) continue;
    index.mode = 'regenerated';
    if (group.entries.length === 0) continue;
    const raw = rawByKey.get(key)!;
    const regenerated = group.spec
      ? renderSubfolderIndexFile(raw, docsDir, group.spec, archiveRule)
      : renderRootIndexFile(raw, docsDir, archiveRule);
    if (regenerated !== raw) {
      writeAtomic(group.file, regenerated);
      index.changed = true;
    }
  }

  return {
    applied: docs.map(({ entry, outcome }) => ({ path: entry.path, issue: entry.issue, outcome })),
    unconfirmed,
    skipped,
    index,
  };
};
