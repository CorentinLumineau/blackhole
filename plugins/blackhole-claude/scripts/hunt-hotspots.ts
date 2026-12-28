#!/usr/bin/env bun
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { errorLine } from './lib/error-line.ts';
import { isUnavailable } from './lib/forge-adapter/dependencies.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { landedOnBranch } from './lib/merge-gate/merge-base.ts';
import { FIRST_PARENT_LOG_FORMAT, parseFirstParentLog } from './lib/release-policy.ts';
import { git } from './lib/state-branch.ts';

// The files that 3 or more merged pull requests of a number band touch (`hunt/retrospective.md` § Scan heuristics, item 2):
// `bun run scripts/hunt-hotspots.ts --campaign-dir <dir> --ref origin/<target_branch> --from <n> --to <n>`.
// Prints `{"prs_read": [<n>], "hotspots": [{"file": <path>, "prs": [<n>]}]}`, the most touched file first. It writes nothing.
// Exit 0: every number of the band was read. 1: one could not be read, so the band is unread. 2: usage.

const USAGE = 'Usage: hunt-hotspots.ts --campaign-dir <dir> --ref <ref> --from <n> --to <n> (at most 100 numbers)';
const MAX_BAND = 100;
const HOTSPOT_PRS = 3;
/** GitHub's merge subject, whose number `parseFirstParentLog` does not read. */
const MERGE_SUBJECT = /^Merge pull request #(\d+) /;

type Band = { from: number; to: number };
type Forge = Pick<ForgeAdapter, 'prList' | 'prView' | 'prFiles'>;

/** The files of each pull request of the band that the history of `ref` holds, `issues` left out. */
const readHistory = (repoRoot: string, ref: string, { from, to }: Band, issues: ReadonlySet<number>): Map<number, Set<string>> => {
  // git lists the whole tree for a commit without a parent, and the oldest commit of a shallow clone is one.
  const parentless = new Set(git(repoRoot, ['rev-list', '--max-parents=0', ref]).split('\n'));
  // `-m` makes Git < 2.33 emit changed paths for merge commits; `-c log.diffMerges=first-parent` keeps a user/repo `log.diffMerges` setting (e.g. `off` or `combined`) from overriding first-parent diffing when `-m` is passed.
  const log = git(repoRoot, ['-c', 'core.quotePath=off', '-c', 'log.diffMerges=first-parent', 'log', '--first-parent', '-m', '--name-only', '--no-renames', `--format=${FIRST_PARENT_LOG_FORMAT}`, ref]);
  const files = new Map<number, Set<string>>();
  for (const { sha, subject, paths, ...commit } of parseFirstParentLog(log)) {
    const prNumber = Number(MERGE_SUBJECT.exec(subject)?.[1] ?? commit.prNumber);
    if (prNumber < from || prNumber > to || issues.has(prNumber)) continue;
    if (parentless.has(sha) || !landedOnBranch(`${sha} ${subject}`, prNumber)) continue;
    files.set(prNumber, new Set([...(files.get(prNumber) ?? []), ...paths]));
  }
  return files;
};

/** The files of a merged pull request; null when the number is an issue or was never merged. Any other failure throws. */
const readForge = async (forge: Forge, number: number): Promise<string[] | null> => {
  try {
    if ((await forge.prView(number)).mergedAt === null) return null;
  } catch (error) {
    if (isUnavailable(String(error))) return null;
    throw error;
  }
  return forge.prFiles(number);
};

/**
 * The pull requests of `band` that were read, and the files that `HOTSPOT_PRS` or more of them touch. `issues` are numbers known
 * to be no pull request. Throws when a number cannot be read, since a band with a gap must not pass for a scanned one.
 */
export const findHotspots = async (repoRoot: string, ref: string, band: Band, issues: ReadonlySet<number>, forge: Forge) => {
  const files = readHistory(repoRoot, ref, band, issues);
  const unread = Array.from({ length: band.to - band.from + 1 }, (_, i) => band.from + i).filter((n) => !files.has(n) && !issues.has(n));
  // A repository that is absent or hidden from the token answers 404 for every number, as an issue does; this read fails on it.
  if (unread.length > 0) await forge.prList({ state: 'all', limit: 1 });
  for (const n of unread) {
    const paths = await readForge(forge, n);
    if (paths) files.set(n, new Set(paths));
  }
  const touched = new Map<string, number[]>();
  const read = [...files.keys()].sort((a, b) => a - b);
  for (const pr of read) for (const file of files.get(pr)!) touched.set(file, [...(touched.get(file) ?? []), pr]);
  const hotspots = [...touched].filter(([, prs]) => prs.length >= HOTSPOT_PRS).map(([file, prs]) => ({ file, prs }));
  return { prs_read: read, hotspots: hotspots.sort((a, b) => b.prs.length - a.prs.length || (a.file < b.file ? -1 : 1)) };
};

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const { 'campaign-dir': campaignDir, ref } = flags;
  const [from, to] = [flags.from, flags.to].map((value) => (typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : NaN));
  if (unknownFlagKeys(flags, ['campaign-dir', 'ref', 'from', 'to']).length > 0 || typeof campaignDir !== 'string' || typeof ref !== 'string' || !(from <= to && to - from < MAX_BAND)) {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    const dir = path.resolve(campaignDir);
    const config = readJsonFile(path.join(dir, 'config.json'), 'config.json') as { repo: string; forge?: string };
    const queue = readJsonFile(path.join(dir, 'queue.json'), 'queue.json') as { issues?: Record<string, unknown> };
    const issues = new Set(Object.keys(queue.issues ?? {}).map(Number));
    console.log(JSON.stringify(await findHotspots(path.dirname(dir), ref, { from, to }, issues, adapterForCampaign(dir, config))));
  } catch (error) {
    console.error(`hunt-hotspots: ${errorLine(error)}`);
    process.exit(1);
  }
}
