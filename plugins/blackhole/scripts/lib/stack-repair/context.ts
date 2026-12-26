import * as fs from 'fs';
import * as path from 'path';
import type { Flags } from '../argv-flags.ts';
import { prRowFetcher, readPrLanding, type PrLanding, type PrRowFetcher } from '../forge-adapter/pr-landing.ts';
import type { ForgeType } from '../forge-adapter/types.ts';
import { readOriginUrl } from '../forge-detection.ts';
import { readJsonFile } from '../fs.ts';
import { forgeParentState } from '../stack-lifecycle.ts';
import { realGit, type ForgeParentState, type GitRunner } from '../stack-merge.ts';
import { validateStateWrite } from '../state-write-guard.ts';
import { stackRepairForgeOps } from './forge-ops.ts';
import type { QueueJson } from './plan.ts';

// Shared runtime context helpers for stack-repair commands: queue I/O, CLI flag/forge/checkout
// resolution, parent landing reads, and dash-safe git fetch.

export const readQueue = (queuePath: string): QueueJson => readJsonFile(queuePath, queuePath) as QueueJson;

export const writeQueue = (queuePath: string, queue: QueueJson): string | null => {
  const updated = { ...queue, refreshed_at: new Date().toISOString() };
  const tmpPath = `${queuePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(updated, null, 2));
  const validation = validateStateWrite({ tmpPath, livePath: queuePath, entityKey: 'issues' });
  if (!validation.ok) {
    fs.rmSync(tmpPath);
    return validation.reason ?? 'state-write-guard refused the install';
  }
  fs.renameSync(tmpPath, queuePath);
  return null;
};

export const forgeOf = (flags: Flags): ForgeType => (typeof flags.forge === 'string' ? flags.forge : 'github') as ForgeType;

/** The campaign state directory (`<repo>/.blackhole`) that holds `queue.json` and `run-context.json`. */
export const campaignDirOf = (queuePath: string): string => path.dirname(path.resolve(queuePath));

/** The checkout a command acts for: `--repo-root`, else the one that holds the campaign of `--queue`, else the working directory. */
export const checkoutOf = (flags: Flags): string => {
  if (typeof flags['repo-root'] === 'string') return flags['repo-root'];
  const holder = typeof flags.queue === 'string' ? path.dirname(campaignDirOf(flags.queue)) : null;
  return holder !== null && readOriginUrl(holder) !== null ? holder : process.cwd();
};

/** `flags` with the `--repo-slug` on the instance of the campaign (`campaignSlug`). */
export const onCampaignInstance = (flags: Flags): Flags => {
  const slug = flags['repo-slug'];
  if (typeof slug !== 'string') return flags;
  const queue = typeof flags.queue === 'string' ? flags.queue : undefined;
  const qualified = stackRepairForgeOps(forgeOf(flags)).campaignInstanceSlug(slug, { queue, checkout: checkoutOf(flags) });
  return qualified === slug ? flags : { ...flags, 'repo-slug': qualified };
};

/** The slug a printed command carries: on Gitea it names the instance the script itself would call. */
export const printedSlug = (forge: ForgeType, repo: string, checkout: string): string =>
  stackRepairForgeOps(forge).printedSlug(repo, checkout);

const FORCED_LANDING: Record<string, PrLanding> = {
  open: { state: 'open', mergedAt: null, mergeCommitSha: null },
  merged: { state: 'merged', mergedAt: null, mergeCommitSha: null },
  'closed-unmerged': { state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null },
};

export const readLanding = (flags: Flags, repoSlug: string, parentPr: number | null, fetchRow?: PrRowFetcher): PrLanding | null => {
  const forced = flags['parent-state'];
  if (forced !== undefined) {
    if (typeof forced !== 'string' || !Object.hasOwn(FORCED_LANDING, forced)) {
      throw new Error('invalid --parent-state: expected open|merged|closed-unmerged');
    }
    return FORCED_LANDING[forced];
  }
  return parentPr === null ? null : readPrLanding(forgeOf(flags), repoSlug, parentPr, fetchRow ?? prRowFetcher(checkoutOf(flags)));
};

export const readParentState = (flags: Flags, repoSlug: string, parentPr: number | null, fetchRow?: PrRowFetcher): ForgeParentState | null => {
  const landing = readLanding(flags, repoSlug, parentPr, fetchRow);
  return landing === null ? null : forgeParentState(landing);
};

// A branch is spliced into the fetch argv as a positional, so a leading '-' would be parsed by git as
// an option (e.g. `--upload-pack=<cmd>`); parseFlags only blocks `--`-prefixed values, hence any '-'.
export const gitFetch = (repoRoot: string, branch: string, git: GitRunner = realGit): boolean => {
  if (branch.startsWith('-')) {
    console.error(`refusing branch starting with '-': ${branch}`);
    return false;
  }
  return git(repoRoot, ['fetch', '--quiet', 'origin', branch]).ok;
};
