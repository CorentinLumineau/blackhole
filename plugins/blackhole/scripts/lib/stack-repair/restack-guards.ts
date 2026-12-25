import { requireFlag, type Flags } from '../argv-flags.ts';
import { readPrBaseRef, readPrHeadRef, type PrRowFetcher } from '../forge-adapter/pr-landing.ts';
import type { ForgeType } from '../forge-adapter/types.ts';
import { isAncestor, revParse, staleParentFiles, type GitRunner } from '../stack-merge.ts';
import { effectiveParent, reachesNode, type StackGraph } from '../stack-overlap.ts';
import { isValidBranchRef } from '../stack-parent.ts';
import { gitFetch } from './context.ts';
import { issueOfBranch, issueOfPr, resolveIssueBranch, type QueueIssues, type StackedChild, type StackedIssue } from './plan.ts';

// Parent/child resolution and safety guards (fetch, cycle detection, stale-parent-work check)
// executed before `restack` merges or replays onto an open parent.

export type ParentIdentity = {
  explicitParentBranch: string | null;
  parentIssue: number | undefined;
  parentEntry: StackedIssue | undefined;
  effectiveParentPr: number | null;
  matchingEdge: boolean;
};

export type RestackForgeContext = {
  repoSlug: string;
  forge: ForgeType;
  rows: PrRowFetcher;
  allowForge: boolean;
};

const resolveParentPr = (flags: Flags, entry: StackedIssue | undefined, explicitParentBranch: string | null): number | undefined => {
  if (typeof flags['parent-pr'] === 'string') return Number(flags['parent-pr']);
  if (explicitParentBranch !== null && entry?.parent_branch === explicitParentBranch) {
    return entry.stacked_on_pr ?? undefined;
  }
  return undefined;
};

const matchesStackEdge = (
  entry: StackedIssue | undefined,
  parentIssue: number | undefined,
  effectiveParentPr: number | null,
): boolean =>
  (parentIssue !== undefined && entry?.stacked_on === parentIssue) ||
  (effectiveParentPr !== null && entry?.stacked_on_pr === effectiveParentPr);

export const resolveParentIdentity = (flags: Flags, issues: QueueIssues, entry: StackedIssue | undefined): ParentIdentity => {
  const explicitParentBranch = typeof flags['parent-branch'] === 'string' ? flags['parent-branch'] : null;
  const parentPr = resolveParentPr(flags, entry, explicitParentBranch);
  const parentIssue =
    typeof flags['parent-issue'] === 'string'
      ? Number(flags['parent-issue'])
      : (issueOfPr(issues, parentPr) ?? issueOfBranch(issues, explicitParentBranch, parentPr));
  const parentEntry = parentIssue !== undefined ? issues[String(parentIssue)] : undefined;
  const effectiveParentPr = parentPr ?? parentEntry?.pr ?? null;
  const matchingEdge = matchesStackEdge(entry, parentIssue, effectiveParentPr);
  return { explicitParentBranch, parentIssue, parentEntry, effectiveParentPr, matchingEdge };
};

const resolveUnqueuedParentBranch = (
  flags: Flags,
  identity: ParentIdentity,
  entry: StackedIssue | undefined,
  ctx: RestackForgeContext,
): string => {
  if (ctx.allowForge && identity.effectiveParentPr !== null) {
    const fromPr = readPrHeadRef(ctx.forge, ctx.repoSlug, identity.effectiveParentPr, ctx.rows);
    if (fromPr !== null) return fromPr;
  }
  if (identity.matchingEdge && isValidBranchRef(entry?.parent_branch)) return entry.parent_branch;
  return requireFlag(flags, 'parent-branch');
};

export const resolveParentBranch = (
  flags: Flags,
  identity: ParentIdentity,
  entry: StackedIssue | undefined,
  ctx: RestackForgeContext,
): string => {
  if (identity.explicitParentBranch !== null) return identity.explicitParentBranch;
  if (identity.parentIssue !== undefined) {
    return resolveIssueBranch({
      issueId: identity.parentIssue,
      entry: identity.parentEntry,
      pr: identity.effectiveParentPr,
      recordedParentBranch: identity.matchingEdge ? entry?.parent_branch : null,
      repoSlug: ctx.repoSlug,
      forge: ctx.forge,
      fetchRow: ctx.rows,
      allowForge: ctx.allowForge,
    });
  }
  return resolveUnqueuedParentBranch(flags, identity, entry, ctx);
};

export const buildRestackChild = (
  flags: Flags,
  childIssue: number,
  entry: StackedIssue,
  ctx: RestackForgeContext,
): StackedChild => ({
  issue: childIssue,
  pr: entry.pr ?? null,
  branch: resolveIssueBranch({
    issueId: childIssue,
    entry,
    explicitBranch: typeof flags['child-branch'] === 'string' ? flags['child-branch'] : null,
    repoSlug: ctx.repoSlug,
    forge: ctx.forge,
    fetchRow: ctx.rows,
    allowForge: ctx.allowForge,
  }),
  parentTipSha: entry.parent_tip_sha ?? null,
});

export const fetchParentHead = (repoRoot: string, childIssue: number, parentBranch: string, git: GitRunner): string | null => {
  if (!gitFetch(repoRoot, parentBranch, git)) {
    console.error(`#${childIssue}: git fetch origin ${parentBranch} failed`);
    return null;
  }
  const parentHead = revParse(repoRoot, `origin/${parentBranch}`, git);
  if (parentHead === null) {
    console.error(`#${childIssue}: cannot resolve origin/${parentBranch}`);
    return null;
  }
  return parentHead;
};

const buildStackChain = (issues: QueueIssues): StackGraph => ({
  nodes: () => Object.keys(issues).map(Number),
  has: (n: number) => issues[String(n)] !== undefined,
  parentOf: (n: number) => (issues[String(n)] === undefined ? undefined : effectiveParent(issues, issues[String(n)]!)),
});

const isParentBuiltOnChild = (repoRoot: string, childHead: string | null, parentHead: string, git: GitRunner): boolean =>
  childHead !== null && childHead !== parentHead && isAncestor(repoRoot, childHead, parentHead, git);

export const hasRestackCycle = (params: {
  repoRoot: string;
  issues: QueueIssues;
  child: StackedChild;
  childHead: string | null;
  parentHead: string;
  identity: ParentIdentity;
  ctx: RestackForgeContext;
  git: GitRunner;
}): boolean => {
  const { repoRoot, issues, child, childHead, parentHead, identity, ctx, git } = params;
  // Git shows a parent built on the child only until the child gets its next commit; the recorded edges and the parent's
  // base on the forge still show it after that.
  if (isParentBuiltOnChild(repoRoot, childHead, parentHead, git)) return true;
  const parentBase =
    identity.effectiveParentPr === null ? null : readPrBaseRef(ctx.forge, ctx.repoSlug, identity.effectiveParentPr, ctx.rows);
  if (parentBase === child.branch) return true;
  const chain = buildStackChain(issues);
  const candidates = [identity.parentIssue, issueOfBranch(issues, parentBase, undefined)];
  return candidates.some((n) => n !== undefined && reachesNode(chain, n, child.issue));
};

const isRewrittenParentMergedByHand = (
  repoRoot: string,
  lastTip: string | null,
  parentHead: string,
  childHead: string | null,
  git: GitRunner,
): boolean => {
  if (lastTip === null || childHead === null) return false;
  if (revParse(repoRoot, lastTip, git) === null) return false;
  if (!isAncestor(repoRoot, parentHead, childHead, git)) return false;
  return !isAncestor(repoRoot, lastTip, parentHead, git) && !isAncestor(repoRoot, parentHead, lastTip, git);
};

export const checkStaleParentWork = (params: {
  repoRoot: string;
  entry: StackedIssue;
  child: StackedChild;
  childHead: string | null;
  parentBranch: string;
  parentHead: string;
  matchingEdge: boolean;
  git: GitRunner;
}): { ok: true; recordedTip: string | null } | { ok: false } => {
  const { repoRoot, entry, child, childHead, parentBranch, parentHead, matchingEdge, git } = params;
  // The recorded tip is a merge base only for the parent it was recorded for: replayed onto another
  // parent it would take the first one's work out of the child.
  const sameParent = isValidBranchRef(entry.parent_branch) ? entry.parent_branch === parentBranch : matchingEdge;
  const lastTip = sameParent ? child.parentTipSha : null;
  // A child that took in the rewritten parent by hand needs no replay. A parent cut back to an older commit is in the
  // child too, but the commits it dropped are still there to take out.
  const isMergedByHand = isRewrittenParentMergedByHand(repoRoot, lastTip, parentHead, childHead, git);
  const stale = isMergedByHand ? staleParentFiles(repoRoot, lastTip!, parentHead, childHead!, git) : [];
  if (stale.length > 0) {
    console.error(
      `#${child.issue}: restack refused (stale-parent-work): ${child.branch} contains ${parentBranch} but still holds work its rewrite dropped, in ` +
        `${stale.join(', ')}; take that work out, commit, push, then run this command again`,
    );
    return { ok: false };
  }
  return { ok: true, recordedTip: isMergedByHand ? null : lastTip };
};
