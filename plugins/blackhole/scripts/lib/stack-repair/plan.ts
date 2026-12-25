import { parseCampaignWorkerBranch } from '../campaign-branch.ts';
import { giteaApiSlug } from '../forge-adapter/gitea.ts';
import { readPrHeadRef, readPrHeadSha, type PrRowFetcher } from '../forge-adapter/pr-landing.ts';
import type { ForgeType } from '../forge-adapter/types.ts';
import { childBranchFor } from '../stack-merge.ts';
import { effectiveParent } from '../stack-overlap.ts';
import { isValidBranchRef, uniqueLaneFromLabels } from '../stack-parent.ts';

// Pure stack-repair domain model: queue/branch/child resolution, stack-edge mutations, and
// dry-run command planning. No filesystem writes or forge mutations live here.

export type StackedIssue = {
  title?: string;
  status?: string;
  pr?: number | null;
  labels?: string[];
  stacked_on?: number | null;
  stacked_on_pr?: number | null;
  parent_branch?: string | null;
  parent_tip_sha?: string | null;
  [key: string]: unknown;
};

export type QueueIssues = Record<string, StackedIssue>;

export type QueueJson = { issues?: QueueIssues; [key: string]: unknown };

export type StackedChild = {
  issue: number;
  pr: number | null;
  branch: string;
  parentTipSha: string | null;
  /** Set by `deriveParentTips`: `parentTipSha` is then the parent PR's head, not yet the merge base. */
  tipSource?: 'merged-parent-head';
  parentPr?: number | null;
  /** The parent PR's head when readable, kept beside a recorded tip so the repair can cross-check it. */
  parentHead?: string | null;
};

const OPEN_STATUSES_EXCLUDED = new Set(['merged', 'closed']);

export type ResolveBranchOptions = {
  repoSlug?: string;
  forge?: ForgeType;
  fetchRow?: PrRowFetcher;
  allowForge?: boolean;
};

export type ResolveIssueBranchInput = ResolveBranchOptions & {
  issueId: number;
  entry?: StackedIssue;
  explicitBranch?: string | null;
  pr?: number | null;
  recordedParentBranch?: string | null;
};

const resolveForgeHeadRef = (input: ResolveIssueBranchInput): string | null => {
  if (input.allowForge !== true || !input.repoSlug) return null;
  const pr = input.pr ?? input.entry?.pr ?? null;
  if (pr == null) return null;
  return readPrHeadRef(input.forge ?? 'github', input.repoSlug, pr, input.fetchRow);
};

/**
 * Resolve the head branch for a queue issue across stack repair/capture/restack.
 * Precedence: explicit CLI branch > `readPrHeadRef` when `allowForge` is true and a PR exists >
 * recorded `parent_branch` (for a matching `stacked_on` parent) > unique lane from `labels` >
 * `childBranchFor(issueId)`.
 */
export const resolveIssueBranch = (input: ResolveIssueBranchInput): string => {
  if (typeof input.explicitBranch === 'string' && input.explicitBranch !== '') return input.explicitBranch;
  const forgeRef = resolveForgeHeadRef(input);
  if (forgeRef !== null) return forgeRef;
  if (isValidBranchRef(input.recordedParentBranch)) return input.recordedParentBranch;
  return childBranchFor(input.issueId, uniqueLaneFromLabels(input.entry?.labels));
};

export type FindStackedChildrenOptions = ResolveBranchOptions & {
  onlyIssue?: number | null;
};

/**
 * Open children stacked on `parentIssue`, ascending by issue number. A child whose own status is
 * already `merged`/`closed` needs no repair; everything else does, including one whose
 * `parent_tip_sha` was never recorded — that child is reported with a null tip so `planRepair`
 * can refuse loudly instead of the caller never learning it exists. When `opts.onlyIssue` is set,
 * other siblings are filtered out before resolving branches via the forge.
 */
export const findStackedChildren = (
  issues: QueueIssues,
  parentIssue: number,
  opts: FindStackedChildrenOptions = {},
): StackedChild[] =>
  Object.entries(issues)
    .filter(
      ([id, issue]) =>
        (opts.onlyIssue == null || Number(id) === opts.onlyIssue) &&
        effectiveParent(issues, issue) === parentIssue &&
        !OPEN_STATUSES_EXCLUDED.has(issue.status ?? ''),
    )
    .map(([id, issue]) => ({
      issue: Number(id),
      pr: issue.pr ?? null,
      branch: resolveIssueBranch({ issueId: Number(id), entry: issue, ...opts }),
      parentTipSha: issue.parent_tip_sha ?? null,
    }))
    .sort((a, b) => a.issue - b.issue);

/** The PR a child is stacked on: its own `stacked_on_pr` edge, else the parent issue's PR. */
export const parentPrOf = (issues: QueueIssues, childIssue: number, parentIssue: number): number | null =>
  issues[String(childIssue)]?.stacked_on_pr ?? issues[String(parentIssue)]?.pr ?? null;

const readCachedParentHead = (
  cache: Map<number, string | null>,
  parentPr: number | null,
  forge: ForgeType,
  repoSlug: string,
  fetchRow?: PrRowFetcher,
): string | null => {
  if (parentPr === null) return null;
  if (cache.has(parentPr)) return cache.get(parentPr)!;
  const head = readPrHeadSha(forge, repoSlug, parentPr, fetchRow);
  cache.set(parentPr, head);
  return head;
};

/**
 * A child with no recorded tip takes its parent PR's head as the tip to resolve (`resolveParentTip`
 * turns it into the merge base once the ref is fetched). A recorded tip always wins and stays the
 * tip; the head is read only to ride along as `parentHead` for the cross-check. Without a readable
 * head a tip-less child stays null and `planRepair` refuses.
 */
export const deriveParentTips = (
  children: StackedChild[],
  issues: QueueIssues,
  parentIssue: number,
  forge: ForgeType,
  repoSlug: string,
  fetchRow?: PrRowFetcher,
): StackedChild[] => {
  const headByPr = new Map<number, string | null>();
  return children.map((child) => {
    const parentPr = parentPrOf(issues, child.issue, parentIssue);
    const head = readCachedParentHead(headByPr, parentPr, forge, repoSlug, fetchRow);
    if (child.parentTipSha !== null) return { ...child, parentPr, parentHead: head };
    return head === null ? child : { ...child, parentTipSha: head, tipSource: 'merged-parent-head', parentPr, parentHead: head };
  });
};

export type RepairPlan = { child: StackedChild; commands: string[]; refusal: string | null };

/** The retarget PATCH and its read-back, spelled for the forge's REST channel (`gh api` or `gt api`). */
const retargetCommands = (forge: ForgeType, repoSlug: string, pr: number, base: string): string[] => {
  if (forge !== 'gitea') return [`gh api -X PATCH repos/${repoSlug}/pulls/${pr} -f base=${base}`, `gh api repos/${repoSlug}/pulls/${pr} --jq .base.ref`];
  const host = repoSlug.split('/').slice(0, -2).join('/');
  const api = host ? `gt api --host ${host}` : 'gt api';
  return [
    `${api} -X PATCH repos/${giteaApiSlug(repoSlug)}/pulls/${pr} --input - (stdin ${JSON.stringify({ base })})`,
    `${api} repos/${giteaApiSlug(repoSlug)}/pulls/${pr} (compare .base.ref)`,
  ];
};

/**
 * The exact command sequence for one child, in execution order, for a parent that landed as new
 * commits. A parent merged with a merge commit stops after the read-back: the child already
 * contains the parent tip, so there is nothing to commit or push. `gh pr edit --base` is
 * deliberately absent: on a repo with classic Projects enabled it exits non-zero from a GraphQL
 * deprecation before it ever applies the base change, so the REST PATCH form is the only one that
 * both works and can be read back.
 */
export const planRepair = (child: StackedChild, base: string, repoSlug: string, repoRoot: string, forge: ForgeType = 'github'): RepairPlan => {
  if (child.parentTipSha === null) {
    return {
      child,
      commands: [],
      refusal:
        `no parent_tip_sha recorded for #${child.issue} and the parent PR's head could not be read ` +
        '(no stacked_on_pr edge, no parent issue PR, or the forge read failed); record the tip with ' +
        "`capture` or recover it by hand from the merged parent PR's commit list",
    };
  }
  if (child.pr === null) {
    return { child, commands: [], refusal: `no PR recorded for #${child.issue} — nothing to retarget` };
  }
  return {
    child,
    commands: [
      `git -C ${repoRoot} fetch origin ${base}`,
      ...retargetCommands(forge, repoSlug, child.pr, base),
      `git -C ${repoRoot} merge-tree --write-tree --name-only --merge-base=${child.parentTipSha} ${child.branch} origin/${base}`,
      `git -C ${repoRoot} commit-tree <tree> -p ${child.branch} -p origin/${base} -m "Merge ${base} into ${child.branch} (replay from recorded parent tip)"`,
      `git -C ${repoRoot} push origin <merge-commit>:refs/heads/${child.branch}`,
    ],
    refusal: null,
  };
};

/** The commands a late restack runs: merge the parent head into the child, retarget the PR, then push. */
export const planRestack = (child: StackedChild, parentBranch: string, repoSlug: string, repoRoot: string, forge: ForgeType = 'github'): RepairPlan => {
  if (child.pr === null) {
    return { child, commands: [], refusal: `no PR recorded for #${child.issue} — nothing to retarget` };
  }
  return {
    child,
    commands: [
      `git -C ${repoRoot} fetch origin ${parentBranch}`,
      `git -C ${repoRoot} merge-tree --write-tree --name-only ${child.branch} origin/${parentBranch}`,
      `git -C ${repoRoot} commit-tree <tree> -p ${child.branch} -p origin/${parentBranch} -m "Merge ${parentBranch} into ${child.branch}"`,
      ...retargetCommands(forge, repoSlug, child.pr, parentBranch),
      `git -C ${repoRoot} push origin <merge-commit>:refs/heads/${child.branch}`,
    ],
    refusal: null,
  };
};

/** The queue issue whose PR is `pr`, or undefined when the parent PR belongs to no queue issue. */
export const issueOfPr = (issues: QueueIssues, pr: number | undefined): number | undefined => {
  if (pr === undefined) return undefined;
  const hit = Object.entries(issues).find(([, v]) => v.pr === pr);
  return hit ? Number(hit[0]) : undefined;
};

/** The queue issue whose campaign branch is `branch`, or undefined. An outside PR can use a campaign-like name, so a known `pr` must be that issue's. */
export const issueOfBranch = (issues: QueueIssues, branch: string | null, pr: number | undefined): number | undefined => {
  const issue = branch === null ? undefined : parseCampaignWorkerBranch(branch)?.issue;
  if (issue === undefined || !Object.hasOwn(issues, String(issue))) return undefined;
  return pr === undefined || issues[String(issue)]!.pr === pr ? issue : undefined;
};

/** What a queue entry says about its parent. The four fields describe one parent, so they are only ever written together. */
export type StackEdge = { stacked_on: number | null; stacked_on_pr: number | null; parent_branch: string | null; parent_tip_sha: string | null };

export const recordStackEdge = (queue: QueueJson, childIssue: number, edge: StackEdge): boolean => {
  const entry = queue.issues?.[String(childIssue)];
  if (entry === undefined) return false;
  Object.assign(entry, edge);
  return true;
};
