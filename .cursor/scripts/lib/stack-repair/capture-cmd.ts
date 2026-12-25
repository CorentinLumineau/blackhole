import { requireFlag, type Flags } from '../argv-flags.ts';
import { readRepoMergeSettings } from '../forge-adapter/merge-settings.ts';
import { prRowFetcher, type PrRowFetcher } from '../forge-adapter/pr-landing.ts';
import type { ForgeType } from '../forge-adapter/types.ts';
import { realGit, revParse, type GitRunner } from '../stack-merge.ts';
import { forgeOf, readQueue, writeQueue } from './context.ts';
import { recordStackEdge, resolveIssueBranch, type QueueIssues, type QueueJson, type StackEdge } from './plan.ts';
import { squashMergeWarning } from './retarget.ts';

// Subcommand for capturing a stack's parent tip sha into queue.json before the parent merges.

const resolveCaptureParentBranch = (
  flags: Flags,
  issues: QueueIssues,
  childIssue: number,
  parentIssue: number,
  repoSlug: string | null,
  repoRoot: string,
  forge: ForgeType,
  fetchRow?: PrRowFetcher,
): string => {
  const childEntry = issues[String(childIssue)];
  const parentEntry = issues[String(parentIssue)];
  return resolveIssueBranch({
    issueId: parentIssue,
    entry: parentEntry,
    explicitBranch: typeof flags['parent-branch'] === 'string' ? flags['parent-branch'] : null,
    recordedParentBranch: childEntry?.stacked_on === parentIssue ? childEntry.parent_branch : null,
    repoSlug: repoSlug ?? undefined,
    forge,
    fetchRow: fetchRow ?? prRowFetcher(repoRoot),
    allowForge: repoSlug !== null,
  });
};

const resolveParentTipSha = (repoRoot: string, parentBranch: string, git: GitRunner): string | null => {
  if (parentBranch.startsWith('-')) return null;
  return revParse(repoRoot, parentBranch, git) ?? revParse(repoRoot, `origin/${parentBranch}`, git);
};

const logSquashMergeStatus = (forge: ForgeType, repoSlug: string | null, repoRoot: string): void => {
  if (repoSlug === null) {
    console.log('no --repo-slug given — skipping the squash-merge warning (merge settings not read)');
    return;
  }
  const settings = readRepoMergeSettings(forge, repoSlug, repoRoot);
  if (settings === null) {
    console.log(`could not read merge settings for ${repoSlug} — squash-merge warning not evaluated`);
    return;
  }
  console.log(squashMergeWarning(settings) ?? `${repoSlug} does not allow squash merges — stacking is lossless here.`);
};

const persistCapturedEdge = (queuePath: string, queue: QueueJson, childIssue: number, edge: StackEdge): number => {
  if (!recordStackEdge(queue, childIssue, edge)) {
    console.error(`issue #${childIssue} is not in ${queuePath}`);
    return 1;
  }
  const failure = writeQueue(queuePath, queue);
  if (failure !== null) {
    console.error(`state-write-guard refused install: ${failure}`);
    return 1;
  }
  console.log('queue.json updated.');
  return 0;
};

export const capture = (flags: Flags, fetchRow?: PrRowFetcher, git: GitRunner = realGit): number => {
  const queuePath = requireFlag(flags, 'queue');
  const repoRoot = requireFlag(flags, 'repo-root');
  const childIssue = Number(requireFlag(flags, 'child-issue'));
  const parentIssue = Number(requireFlag(flags, 'parent-issue'));
  const repoSlug = typeof flags['repo-slug'] === 'string' ? flags['repo-slug'] : null;
  const forge = forgeOf(flags);
  const queue = readQueue(queuePath);
  const issues = queue.issues ?? {};
  const parentBranch = resolveCaptureParentBranch(flags, issues, childIssue, parentIssue, repoSlug, repoRoot, forge, fetchRow);
  const tip = resolveParentTipSha(repoRoot, parentBranch, git);
  if (tip === null) {
    console.error(`cannot resolve ${parentBranch} in ${repoRoot} — the parent tip must be captured while its branch still exists`);
    return 1;
  }

  logSquashMergeStatus(forge, repoSlug, repoRoot);
  console.log(`#${childIssue}: stacked_on = ${parentIssue}, parent_tip_sha = ${tip} (${parentBranch})`);
  if (flags.apply !== true) {
    console.log('Dry run — no write performed. Re-run with --apply to record it in queue.json.');
    return 0;
  }
  const parentPr = issues[String(parentIssue)]?.pr ?? null;
  return persistCapturedEdge(queuePath, queue, childIssue, {
    stacked_on: parentIssue,
    stacked_on_pr: parentPr,
    parent_branch: parentBranch,
    parent_tip_sha: tip,
  });
};
