import { requireFlag, type Flags } from '../argv-flags.ts';
import { prRowFetcher, type PrRowFetcher } from '../forge-adapter/pr-landing.ts';
import type { ForgeType } from '../forge-adapter/types.ts';
import { describeTip, resolveParentTip } from '../parent-tip.ts';
import {
  changedFileCount,
  classifyParentLanding,
  fastForwardLocal,
  isAncestor,
  landingAction,
  realGit,
  replayMerge,
  type ForgeParentState,
  type GitRunner,
  type LandingAction,
  type ParentLanding,
  type ReplayResult,
} from '../stack-merge.ts';
import { campaignDirOf, forgeOf, gitFetch, printedSlug, readParentState, readQueue, writeQueue } from './context.ts';
import { dispatchMergeOutcome, formatRefusedOutcome, formatUnsupportedOutcome } from './outcome.ts';
import {
  deriveParentTips,
  findStackedChildren,
  parentPrOf,
  planRepair,
  recordStackEdge,
  type QueueIssues,
  type QueueJson,
  type RepairPlan,
  type StackEdge,
  type StackedChild,
} from './plan.ts';
import { nativeRetargetGuard, printCiRetrigger, retargetAndVerify, verifyChildFileCount, verifyPublishedReplay } from './retarget.ts';

// Post-parent-landing recovery (`repair`): retargets stacked children onto the target branch and
// replays them as a fast-forward merge from the recorded or derived parent tip.

const NO_STACK_EDGE: StackEdge = { stacked_on: null, stacked_on_pr: null, parent_branch: null, parent_tip_sha: null };

/** The tip input for a child: a recorded tip is `captured`, a derived one is the head alone. */
const tipInputOf = (child: StackedChild, target: string) => ({
  captured: child.tipSource === 'merged-parent-head' ? null : child.parentTipSha,
  head: child.tipSource === 'merged-parent-head' ? child.parentTipSha : (child.parentHead ?? null),
  parentPr: child.parentPr ?? null,
  branch: child.branch,
  target,
});

export type RepairApplyContext = {
  base: string;
  repoSlug: string;
  repoRoot: string;
  campaignDir: string;
  queue: QueueJson;
  parentState: ForgeParentState;
  acceptPatchIdChange: boolean;
  forge: ForgeType;
  git: GitRunner;
};

const isFoldedParent = (parentState: ForgeParentState): boolean =>
  parentState.state === 'closed' && !parentState.merged && parentState.foldedInto != null;

const handleFoldedParent = (child: StackedChild, target: string, ctx: RepairApplyContext): boolean => {
  const kind: ParentLanding = classifyParentLanding({ repoRoot: ctx.repoRoot, parentTip: '', target, forge: ctx.parentState, git: ctx.git });
  const action = landingAction(kind);
  console.log(`#${child.issue}: parent landing is "${kind}" — action ${action}`);
  console.log(`#${child.issue}: parent was folded into #${ctx.parentState.foldedInto} — skipping replay (no commit, no push)`);
  return true;
};

const resolveVerifiedParentTip = (child: StackedChild, target: string, ctx: RepairApplyContext): string | null => {
  if (!gitFetch(ctx.repoRoot, ctx.base, ctx.git)) {
    console.error(`#${child.issue}: git fetch origin ${ctx.base} failed`);
    return null;
  }
  const resolved = resolveParentTip(ctx.repoRoot, tipInputOf(child, target), {
    git: ctx.git,
    fetchPrHead: (pr) => ctx.git(ctx.repoRoot, ['fetch', '--quiet', 'origin', `refs/pull/${pr}/head`]).ok,
  });
  if ('refusal' in resolved) {
    console.error(`#${child.issue}: ${resolved.refusal}`);
    return null;
  }
  console.log(`#${child.issue}: ${resolved.source === 'derived' ? 'no recorded parent tip — ' : ''}${resolved.note}`);
  if (!isAncestor(ctx.repoRoot, resolved.tip, child.branch, ctx.git)) {
    console.error(
      `#${child.issue}: recorded parent tip ${resolved.tip} is not an ancestor of ${child.branch} — refusing, ` +
        'the merge base is wrong and the replay would drop or duplicate work',
    );
    return null;
  }
  return resolved.tip;
};

export const handleReplayOutcome = (
  result: ReplayResult,
  child: StackedChild,
  kind: ParentLanding,
  action: LandingAction,
  expectedFiles: number,
  ctx: RepairApplyContext,
): boolean =>
  dispatchMergeOutcome(result, {
    conflict: (r) => {
      const note = kind === 'abandoned' ? ` (note: stack-parent-abandoned:#${child.issue}) ` : ' ';
      console.error(`#${child.issue}: replay conflict${note}in: ${r.conflicts.join(', ')} — nothing pushed`);
      return false;
    },
    unsupported: (r) => {
      console.error(formatUnsupportedOutcome(child.issue, r.reason));
      return false;
    },
    refused: (r) => {
      console.error(formatRefusedOutcome(child.issue, 'replay', r.code, r.reason));
      return false;
    },
    'up-to-date': () => {
      printCiRetrigger(ctx.forge, child, ctx.base, action, null);
      return true;
    },
    merged: (r) => {
      if (!fastForwardLocal(ctx.repoRoot, r.sha, ctx.git)) {
        console.error(
          `#${child.issue}: pushed ${r.sha} but the local fast-forward failed (dirty tree, wrong HEAD or diverged local branch) — local ${child.branch} is stale`,
        );
      }
      const counts = verifyPublishedReplay(ctx.repoRoot, `origin/${ctx.base}`, r.sha, expectedFiles, ctx.git);
      console.log(`#${child.issue}: repair — ${counts.reason}; pushed ${r.sha} as a fast-forward`);
      console.log(`#${child.issue}: review_carry: ${r.reviewCarry}`);
      printCiRetrigger(ctx.forge, child, ctx.base, action, r.sha);
      return counts.ok;
    },
  });

export const applyOneRepair = (plan: RepairPlan, ctx: RepairApplyContext): boolean => {
  const { child } = plan;
  const target = `origin/${ctx.base}`;
  if (isFoldedParent(ctx.parentState)) return handleFoldedParent(child, target, ctx);

  const parentTip = resolveVerifiedParentTip(child, target, ctx);
  if (parentTip === null) return false;

  const kind: ParentLanding = classifyParentLanding({ repoRoot: ctx.repoRoot, parentTip, target, forge: ctx.parentState, git: ctx.git });
  const action = landingAction(kind);
  console.log(`#${child.issue}: parent landing is "${kind}" — action ${action}`);
  const expectedFiles = changedFileCount(ctx.repoRoot, parentTip, child.branch, false, ctx.git);

  if (!retargetAndVerify(child, ctx.base, ctx.repoSlug, ctx.forge, ctx.repoRoot, nativeRetargetGuard(ctx.campaignDir))) return false;

  if (action === 'retarget-only') {
    const observed = changedFileCount(ctx.repoRoot, target, child.branch, true, ctx.git);
    const counts = verifyChildFileCount(expectedFiles, observed);
    console.log(`#${child.issue}: repair — no commit, no push needed; ${counts.reason}`);
    printCiRetrigger(ctx.forge, child, ctx.base, action, null);
    return counts.ok;
  }

  const result = replayMerge({
    repoRoot: ctx.repoRoot,
    child: child.branch,
    newBase: target,
    mergeBase: parentTip,
    push: { remote: 'origin', queue: ctx.queue },
    acceptPatchIdChange: ctx.acceptPatchIdChange,
    git: ctx.git,
  });
  return handleReplayOutcome(result, child, kind, action, expectedFiles, ctx);
};

const selectRepairChildren = (
  flags: Flags,
  issues: QueueIssues,
  parentIssue: number,
  repoSlug: string,
  repoRoot: string,
  forge: ForgeType,
  fetchRow?: PrRowFetcher,
): { only: number | null; children: StackedChild[] } => {
  const only = typeof flags['child-issue'] === 'string' ? Number(flags['child-issue']) : null;
  const rows = fetchRow ?? prRowFetcher(repoRoot);
  const selected = findStackedChildren(issues, parentIssue, {
    repoSlug,
    forge,
    fetchRow: rows,
    allowForge: (flags.apply === true && only !== null) || fetchRow !== undefined,
    onlyIssue: only,
  });
  return { only, children: deriveParentTips(selected, issues, parentIssue, forge, repoSlug, rows) };
};

const printRepairPlans = (plans: RepairPlan[], base: string): RepairPlan[] => {
  for (const plan of plans) {
    if (plan.refusal !== null) console.log(`#${plan.child.issue}: REFUSED — ${plan.refusal}`);
    else {
      console.log(`#${plan.child.issue}: ${describeTip(tipInputOf(plan.child, `origin/${base}`))}`);
      for (const command of plan.commands) console.log(`#${plan.child.issue}: ${command}`);
    }
  }
  return plans.filter((p) => p.refusal !== null);
};

const checkDryRunAndRefusals = (plans: RepairPlan[], refused: RepairPlan[], isApply: boolean): number | null => {
  if (!isApply) {
    console.log(`Dry run — ${plans.length - refused.length} child(ren) repairable, ${refused.length} refused. No command executed.`);
    return refused.length === 0 ? 0 : 1;
  }
  if (refused.length > 0) {
    console.error('Refusing to apply: at least one child cannot be repaired mechanically (see REFUSED above).');
    return 1;
  }
  return null;
};

const resolveRepairParentState = (
  flags: Flags,
  issues: QueueIssues,
  parentIssue: number,
  firstChildIssue: number,
  repoSlug: string,
  fetchRow?: PrRowFetcher,
): ForgeParentState | null => {
  const parentPr = issues[String(parentIssue)]?.pr ?? parentPrOf(issues, firstChildIssue, parentIssue);
  const parentState = readParentState(flags, repoSlug, parentPr, fetchRow);
  if (parentState === null) {
    console.error(`cannot tell how parent #${parentIssue} landed — pass --parent-state merged|closed-unmerged`);
    return null;
  }
  if (parentState.state === 'open') {
    console.error(`parent #${parentIssue} is still open — use the restack subcommand, not repair`);
    return null;
  }
  return parentState;
};

const applyRepairPlans = (plans: RepairPlan[], queuePath: string, parentIssue: number, ctx: RepairApplyContext): number => {
  for (const plan of plans) {
    if (!applyOneRepair(plan, ctx)) return 1;
    // A folded parent has not landed: its children stay stacked.
    if (ctx.parentState.foldedInto == null) recordStackEdge(ctx.queue, plan.child.issue, NO_STACK_EDGE);
  }
  if (ctx.parentState.foldedInto == null) {
    const failure = writeQueue(queuePath, ctx.queue);
    if (failure !== null) {
      console.error(`state-write-guard refused install: ${failure}`);
      return 1;
    }
  }
  console.log(`Repaired ${plans.length} stacked child(ren) of #${parentIssue}.`);
  return 0;
};

export const repair = (flags: Flags, fetchRow?: PrRowFetcher, git: GitRunner = realGit): number => {
  const queuePath = requireFlag(flags, 'queue');
  const repoRoot = requireFlag(flags, 'repo-root');
  const repoSlug = requireFlag(flags, 'repo-slug');
  const base = requireFlag(flags, 'base');
  const parentIssue = Number(requireFlag(flags, 'parent-issue'));
  const queue = readQueue(queuePath);
  const issues = queue.issues ?? {};
  const forge = forgeOf(flags);
  const { only, children } = selectRepairChildren(flags, issues, parentIssue, repoSlug, repoRoot, forge, fetchRow);
  if (children.length === 0) {
    console.log(`No open children stacked on #${parentIssue}${only === null ? '' : ` matching #${only}`} — nothing to repair.`);
    return 0;
  }
  // Planning is a read over queue.json, so a dry run covers every child at once. Applying is
  // per-child: `--repo-root` has to be that child's own worktree and cannot be shared across
  // siblings, because the fast-forward of the local branch happens inside it.
  if (flags.apply === true && only === null) {
    console.error('--apply requires --child-issue: the replay runs inside one child worktree at a time.');
    return 2;
  }

  const plans = children.map((child) => planRepair(child, base, printedSlug(forge, repoSlug, repoRoot), repoRoot, forge));
  const refused = printRepairPlans(plans, base);
  const stopCode = checkDryRunAndRefusals(plans, refused, flags.apply === true);
  if (stopCode !== null) return stopCode;

  const parentState = resolveRepairParentState(flags, issues, parentIssue, plans[0].child.issue, repoSlug, fetchRow);
  if (parentState === null) return 1;

  return applyRepairPlans(plans, queuePath, parentIssue, {
    base,
    repoSlug,
    repoRoot,
    campaignDir: campaignDirOf(queuePath),
    queue,
    parentState,
    acceptPatchIdChange: flags['accept-patch-id-change'] === true,
    forge,
    git,
  });
};
