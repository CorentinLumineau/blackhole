import * as fs from 'fs';
import * as path from 'path';
import type { ForgeAdapter } from './forge-adapter/types.ts';
import type { OpenPrSnapshot } from './open-pr-snapshot.ts';
import { readJsonFile } from './fs.ts';
import { planBody } from './stage-document.ts';
import { waiverReasonOf } from './stage-manifest.ts';
import { loadStagedInput, sweepStaged, type SweepInput } from './staged-promotion-sweep.ts';

/** Folders deleted in one run: each costs one forge read, so a large backlog drains over several turns. */
export const MAX_DELETIONS_PER_RUN = 50;

/** Why a folder stays. Only `next-run` clears by itself. */
export type KeepReason =
  | 'manifest-unusable'
  | 'waived'
  | 'not-carried'
  | 'target-differs'
  | 'path-outside-folder'
  | 'staged-file-missing'
  | 'unlisted-file'
  | 'symlink'
  | 'open-pull-request'
  | 'open-pull-requests-unknown'
  | 'issue-open'
  | 'issue-not-found'
  | 'forge-unreadable'
  | 'next-run';

export type Kept = { issue: number; reason: KeepReason; detail?: string };

type Keep = Omit<Kept, 'issue'>;
type Entry = { staged_path: string; target_path: string; target_kind?: unknown; waiver_reason?: unknown };
type TargetReader = Required<Pick<SweepInput, 'targetExists' | 'readTarget'>>;
type StagedReader = Required<Pick<SweepInput, 'stagedPathExists' | 'readStaged'>>;

const isEntry = (raw: unknown): raw is Entry => {
  const e = raw as Partial<Entry> | null;
  return typeof e?.staged_path === 'string' && typeof e.target_path === 'string';
};

export type StagedFolderCleanupReport = {
  dryRun: boolean;
  swept: number;
  deleted: number[];
  kept: Kept[];
  errors: string[];
};

/** Regular files under `dir`, absolute; null when anything in it, or `dir` itself, is a symlink or no plain file. */
const plainFiles = (dir: string): string[] | null => {
  if (!fs.lstatSync(dir).isDirectory()) return null;
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isFile()) {
      files.push(abs);
    } else {
      const nested = entry.isDirectory() ? plainFiles(abs) : null;
      if (nested === null) return null;
      files.push(...nested);
    }
  }
  return files;
};

/**
 * Why `staged/<issue>/` must stay, judged from the disk and the target branch alone; null when nothing in it would be
 * lost. Stricter than the `carried` of `sweepStaged`, which takes an existing `new_file` target as carried: here the
 * target must hold the staged document. Frontmatter is left out of that comparison, because the carry step rewrites it.
 */
const localKeep = (campaignDir: string, issue: number, staged: StagedReader, target: TargetReader, repoRoot: string): Keep | null => {
  const dir = path.join(campaignDir, 'staged', String(issue));
  const files = plainFiles(dir);
  if (files === null) return { reason: 'symlink' };

  let manifest: { issue?: unknown; entries?: unknown } | null;
  try {
    manifest = readJsonFile(path.join(dir, 'manifest.json'), 'staged manifest') as typeof manifest;
  } catch {
    return { reason: 'manifest-unusable' };
  }
  const entries = manifest?.entries;
  if (manifest?.issue !== issue || !Array.isArray(entries) || entries.length === 0 || !entries.every(isEntry)) return { reason: 'manifest-unusable' };
  if (entries.some((e) => waiverReasonOf(e.waiver_reason))) return { reason: 'waived' };

  // Disk checks first: a folder they keep costs no git read, turn after turn.
  const listed = new Set([path.join(dir, 'manifest.json')]);
  for (const e of entries) {
    const abs = path.resolve(path.dirname(campaignDir), e.staged_path);
    if (!abs.startsWith(dir + path.sep)) return { reason: 'path-outside-folder', detail: e.staged_path };
    if (!files.includes(abs)) return { reason: 'staged-file-missing', detail: e.staged_path };
    listed.add(abs);
  }
  const unlisted = files.find((f) => !listed.has(f));
  if (unlisted) return { reason: 'unlisted-file', detail: path.relative(dir, unlisted) };

  // No queue: the forge says whether the issue is closed.
  const rows = sweepStaged({ manifests: [{ issue, manifest }], queue: {}, ...staged, ...target, repoRoot });
  const open = rows.find((r) => r.state !== 'carried' && r.state !== 'carried_out_of_date');
  if (open) return { reason: 'not-carried', detail: open.target_path ?? undefined };
  const differs = entries.find((e) => {
    if (e.target_kind === 'append_row') return false;
    const [mine, landed] = [staged.readStaged(e.staged_path), target.readTarget(e.target_path)];
    return mine === null || landed === null || planBody(landed) !== planBody(mine);
  });
  return differs ? { reason: 'target-differs', detail: differs.target_path } : null;
};

/** The folders that open pull requests edit, or null when that could not be read in full. */
const foldersInOpenPrs = (snapshot: OpenPrSnapshot, campaignDir: string): Map<number, number> | null => {
  if (snapshot.status !== 'ok') return null;
  const marker = `/${path.basename(campaignDir)}/staged/`;
  const edited = new Map<number, number>();
  for (const pr of snapshot.prs) {
    if (pr.files === null) return null;
    for (const file of pr.files) {
      const at = `/${file}`.indexOf(marker);
      if (at !== -1) edited.set(Number(`/${file}`.slice(at + marker.length).split('/')[0]), pr.number);
    }
  }
  return edited;
};

/** Moves the folder out of the state files in one step, then deletes it: a kill in between leaves no half folder. */
const deleteFolder = (campaignDir: string, issue: number): void => {
  const scratch = path.join(campaignDir, '.tmp');
  fs.mkdirSync(scratch, { recursive: true });
  const doomed = path.join(fs.mkdtempSync(path.join(scratch, `staged-${issue}-`)), String(issue));
  fs.renameSync(path.join(campaignDir, 'staged', String(issue)), doomed);
  fs.rmSync(path.dirname(doomed), { recursive: true });
};

/**
 * Deletes each `staged/<issue>/` whose issue is closed and whose content is on the target branch; every other folder
 * stays, with the reason. The forge is asked only about folders that pass on disk, and any failed read keeps them.
 */
export async function cleanStagedFolders(opts: {
  campaignDir: string;
  repoRoot: string;
  issue?: string;
  dryRun: boolean;
  limit?: number;
  target: TargetReader;
  adapter: Pick<ForgeAdapter, 'issueView'>;
  openPrs: () => Promise<OpenPrSnapshot>;
  /** Throws when state here must not be written; asked only before a real deletion. */
  assertWritable: () => void;
}): Promise<StagedFolderCleanupReport> {
  const { campaignDir, dryRun } = opts;
  const report: StagedFolderCleanupReport = { dryRun, swept: 0, deleted: [], kept: [], errors: [] };
  const keep = (issue: number, k: Keep): void => void report.kept.push({ issue, ...k });
  const { manifests, stagedPathExists, readStaged } = loadStagedInput(campaignDir, opts.issue);
  const local = (issue: number): Keep | null => localKeep(campaignDir, issue, { stagedPathExists, readStaged }, opts.target, opts.repoRoot);

  const issues = manifests.map((m) => m.issue).sort((a, b) => a - b);
  report.swept = issues.length;
  const candidates = issues.filter((issue) => {
    const why = local(issue);
    if (why) keep(issue, why);
    return why === null;
  });
  if (candidates.length === 0) return report;
  if (!dryRun) opts.assertWritable();

  const snapshot = await opts.openPrs();
  const inOpenPr = foldersInOpenPrs(snapshot, campaignDir);
  if (inOpenPr === null) {
    report.errors.push(`open pull requests not read: ${snapshot.status === 'ok' ? 'the files of one are unknown' : snapshot.reason}`);
    for (const issue of candidates) keep(issue, { reason: 'open-pull-requests-unknown' });
    return report;
  }

  let forgeDown = false;
  for (const issue of candidates) {
    if (inOpenPr.has(issue)) {
      keep(issue, { reason: 'open-pull-request', detail: `#${inOpenPr.get(issue)}` });
      continue;
    }
    if (forgeDown) {
      keep(issue, { reason: 'forge-unreadable' });
      continue;
    }
    if (report.deleted.length >= (opts.limit ?? MAX_DELETIONS_PER_RUN)) {
      keep(issue, { reason: 'next-run' });
      continue;
    }
    try {
      const found = await opts.adapter.issueView(issue);
      if (!found || found.pullRequest) {
        keep(issue, { reason: 'issue-not-found' });
        continue;
      }
      if (found.state !== 'CLOSED') {
        keep(issue, { reason: 'issue-open' });
        continue;
      }
    } catch (error) {
      forgeDown = true;
      report.errors.push(`issue #${issue} not read: ${error instanceof Error ? error.message : String(error)}`);
      keep(issue, { reason: 'forge-unreadable' });
      continue;
    }
    // Judged again: another session may have staged something while the forge was read.
    const changed = local(issue);
    if (changed) {
      keep(issue, changed);
      continue;
    }
    if (!dryRun) deleteFolder(campaignDir, issue);
    report.deleted.push(issue);
  }
  report.kept.sort((a, b) => a.issue - b.issue);
  return report;
}
