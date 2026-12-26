import { requireFlag, type Flags } from '../argv-flags.ts';
import { prRowFetcher, readPrBaseRef, type PrRowFetcher } from '../forge-adapter/pr-landing.ts';
import type { ForgeType } from '../forge-adapter/types.ts';
import {
  fastForwardLocal,
  isAncestor,
  realGit,
  replayMerge,
  restackOnto,
  revParse,
  type GitRunner,
  type ReplayResult,
  type RestackResult,
} from '../stack-merge.ts';
import { campaignDirOf, forgeOf, printedSlug, readQueue, writeQueue } from './context.ts';
import { dispatchMergeOutcome, formatRefusedOutcome, formatUnsupportedOutcome } from './outcome.ts';
import { planRestack, recordStackEdge, type QueueIssues, type QueueJson, type StackedChild, type StackedIssue } from './plan.ts';
import { nativeRetargetGuard, printCiRetrigger, retargetAndVerify } from './retarget.ts';
import {
  buildRestackChild,
  checkStaleParentWork,
  fetchParentHead,
  hasRestackCycle,
  resolveParentBranch,
  resolveParentIdentity,
  type ParentIdentity,
  type RestackForgeContext,
} from './restack-guards.ts';

// Late or lazy restack: the child gains overlap with an open parent, or conflicts against it. An
// ordinary merge of the parent head; a parent whose head no longer descends from the recorded tip
// (force-pushed by its author) is replayed with the recorded tip as the merge base instead.

export const restoreBaseAfterPushRejected = (
  child: StackedChild,
  parentBranch: string,
  previousBase: string | null,
  repoSlug: string,
  forge: ForgeType,
  repoRoot: string,
  campaignDir: string,
): void => {
  // On Gitea the push is what starts CI on the new base, so the base moves first and a rejected push has to undo it.
  if (previousBase === parentBranch) return;
  const isRestored =
    previousBase !== null &&
    retargetAndVerify(child, previousBase, repoSlug, forge, repoRoot, nativeRetargetGuard(campaignDir));
  if (isRestored) return;
  console.error(
    previousBase === null
      ? `#${child.issue}: the PR base is now ${parentBranch}, and the one before the run could not be read: check that it is the right one`
      : `#${child.issue}: the PR base was moved to ${parentBranch} and not put back: set it to ${previousBase} by hand`,
  );
};

type RestackOutcomeContext = {
  child: StackedChild;
  parentBranch: string;
  previousBase: string | null;
  repoSlug: string;
  forge: ForgeType;
  repoRoot: string;
  campaignDir: string;
  git: GitRunner;
  retarget: () => boolean;
};

export const handleRestackOutcome = (result: ReplayResult | RestackResult, ctx: RestackOutcomeContext): boolean => {
  const { child, parentBranch, repoSlug, forge, repoRoot, git, retarget } = ctx;
  return dispatchMergeOutcome(result, {
    conflict: (r) => {
      console.error(
        `#${child.issue}: restack conflict in: ${r.conflicts.join(', ')} — nothing pushed; ` +
          `merge origin/${parentBranch} into ${child.branch}, push, then run this command again to record the parent`,
      );
      // The base moves all the same, so the forge reports the PR as conflicting until that merge is pushed.
      retarget();
      return false;
    },
    unsupported: (r) => {
      console.error(formatUnsupportedOutcome(child.issue, r.reason));
      return false;
    },
    refused: (r) => {
      console.error(formatRefusedOutcome(child.issue, 'restack', r.code, r.reason));
      if (r.code === 'push-rejected') {
        restoreBaseAfterPushRejected(child, parentBranch, ctx.previousBase, repoSlug, forge, repoRoot, ctx.campaignDir);
      }
      return false;
    },
    merged: (r) => {
      fastForwardLocal(repoRoot, r.sha, git);
      console.log(`#${child.issue}: restacked onto ${parentBranch} with ${r.sha} as a fast-forward push`);
      printCiRetrigger(forge, child, parentBranch, 'restack', r.sha);
      return true;
    },
    'up-to-date': () => {
      if (!retarget()) return false;
      console.log(`#${child.issue}: already contains ${parentBranch}`);
      printCiRetrigger(forge, child, parentBranch, 'restack', null);
      return true;
    },
  });
};

const executeRestackMerge = (params: {
  repoRoot: string;
  campaignDir: string;
  queue: QueueJson;
  child: StackedChild;
  parentBranch: string;
  parentHead: string;
  recordedTip: string | null;
  ctx: RestackForgeContext;
  git: GitRunner;
}): boolean => {
  const { repoRoot, campaignDir, queue, child, parentBranch, parentHead, recordedTip, ctx, git } = params;
  const previousBase = readPrBaseRef(ctx.forge, ctx.repoSlug, child.pr as number, ctx.rows);
  const guard = nativeRetargetGuard(campaignDir);
  const retarget = (): boolean => retargetAndVerify(child, parentBranch, ctx.repoSlug, ctx.forge, repoRoot, guard);
  const push = { remote: 'origin', queue, retarget };
  const result =
    recordedTip !== null && !isAncestor(repoRoot, recordedTip, parentHead, git)
      ? replayMerge({ repoRoot, child: child.branch, newBase: parentHead, mergeBase: recordedTip, push, git })
      : restackOnto({ repoRoot, child: child.branch, parentHead, push, git });
  return handleRestackOutcome(result, {
    child,
    parentBranch,
    previousBase,
    repoSlug: ctx.repoSlug,
    forge: ctx.forge,
    repoRoot,
    campaignDir,
    git,
    retarget,
  });
};

const persistRestackEdge = (
  queuePath: string,
  queue: QueueJson,
  childIssue: number,
  identity: ParentIdentity,
  parentBranch: string,
  parentHead: string,
): number => {
  recordStackEdge(queue, childIssue, {
    stacked_on: identity.parentIssue ?? null,
    stacked_on_pr: identity.effectiveParentPr,
    parent_branch: parentBranch,
    parent_tip_sha: parentHead,
  });
  const failure = writeQueue(queuePath, queue);
  if (failure !== null) {
    console.error(`state-write-guard refused install: ${failure}`);
    return 1;
  }
  console.log(`#${childIssue}: parent_tip_sha = ${parentHead}`);
  return 0;
};

const applyRestack = (params: {
  queuePath: string;
  repoRoot: string;
  queue: QueueJson;
  issues: QueueIssues;
  entry: StackedIssue;
  child: StackedChild;
  parentBranch: string;
  identity: ParentIdentity;
  ctx: RestackForgeContext;
  git: GitRunner;
}): number => {
  const { queuePath, repoRoot, queue, issues, entry, child, parentBranch, identity, ctx, git } = params;
  const parentHead = fetchParentHead(repoRoot, child.issue, parentBranch, git);
  if (parentHead === null) return 1;

  const childHead = revParse(repoRoot, `origin/${child.branch}`, git) ?? revParse(repoRoot, child.branch, git);
  if (hasRestackCycle({ repoRoot, issues, child, childHead, parentHead, identity, ctx, git })) {
    console.error(`#${child.issue}: restack refused (cycle): ${parentBranch} is built on ${child.branch}`);
    return 1;
  }

  const staleCheck = checkStaleParentWork({
    repoRoot,
    entry,
    child,
    childHead,
    parentBranch,
    parentHead,
    matchingEdge: identity.matchingEdge,
    git,
  });
  if (!staleCheck.ok) return 1;

  if (
    !executeRestackMerge({
      repoRoot,
      campaignDir: campaignDirOf(queuePath),
      queue,
      child,
      parentBranch,
      parentHead,
      recordedTip: staleCheck.recordedTip,
      ctx,
      git,
    })
  ) {
    return 1;
  }
  return persistRestackEdge(queuePath, queue, child.issue, identity, parentBranch, parentHead);
};

export const restack = (flags: Flags, fetchRow?: PrRowFetcher, git: GitRunner = realGit): number => {
  const queuePath = requireFlag(flags, 'queue');
  const repoRoot = requireFlag(flags, 'repo-root');
  const repoSlug = requireFlag(flags, 'repo-slug');
  const childIssue = Number(requireFlag(flags, 'child-issue'));
  const queue = readQueue(queuePath);
  const issues = queue.issues ?? {};
  const entry = issues[String(childIssue)];
  const ctx: RestackForgeContext = {
    repoSlug,
    forge: forgeOf(flags),
    rows: fetchRow ?? prRowFetcher(repoRoot),
    allowForge: flags.apply === true || fetchRow !== undefined,
  };
  const identity = resolveParentIdentity(flags, issues, entry);
  const parentBranch = resolveParentBranch(flags, identity, entry, ctx);

  if (entry === undefined) {
    console.error(`issue #${childIssue} is not in ${queuePath}`);
    return 1;
  }
  const child = buildRestackChild(flags, childIssue, entry, ctx);
  const plan = planRestack(child, parentBranch, printedSlug(ctx.forge, repoSlug, repoRoot), repoRoot, ctx.forge);
  if (plan.refusal !== null) {
    console.error(`#${childIssue}: REFUSED — ${plan.refusal}`);
    return 1;
  }
  for (const command of plan.commands) console.log(`#${childIssue}: ${command}`);
  if (flags.apply !== true) {
    console.log('Dry run — no command executed. Re-run with --apply.');
    return 0;
  }
  return applyRestack({ queuePath, repoRoot, queue, issues, entry, child, parentBranch, identity, ctx, git });
};
