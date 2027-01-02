import { booleanFlag, parseFlags } from './lib/argv-flags.ts';
import type { PrRowFetcher } from './lib/forge-adapter/pr-landing.ts';
import { changedFileCount, childBranchFor, realGit, type GitRunner } from './lib/stack-merge.ts';
import { capture } from './lib/stack-repair/capture-cmd.ts';
import { onCampaignInstance } from './lib/stack-repair/context.ts';
import { mergeMethod, parentLanded } from './lib/stack-repair/lifecycle-cmd.ts';
import {
  deriveParentTips,
  findStackedChildren,
  issueOfPr,
  parentPrOf,
  planRepair,
  planRestack,
  recordStackEdge,
  resolveIssueBranch,
  type FindStackedChildrenOptions,
  type QueueIssues,
  type QueueJson,
  type RepairPlan,
  type ResolveBranchOptions,
  type ResolveIssueBranchInput,
  type StackEdge,
  type StackedChild,
  type StackedIssue,
} from './lib/stack-repair/plan.ts';
import { repair } from './lib/stack-repair/repair-cmd.ts';
import { restack } from './lib/stack-repair/restack-cmd.ts';
import {
  ciRetriggerNotice,
  nativeRetargetGuard,
  retargetAndVerify,
  squashMergeWarning,
  verifyChildFileCount,
  verifyPublishedReplay,
  verifyRetarget,
  type MergeSettings,
  type RetargetGuard,
  type Verdict,
} from './lib/stack-repair/retarget.ts';

// Stacked-PR tip capture and post-parent-landing recovery CLI facade.
// Domain logic lives in `scripts/lib/stack-repair/{plan,context,retarget,lifecycle-cmd,repair-cmd,restack-guards,restack-cmd}.ts`.
// The prose half (when to run each subcommand) lives in `merge-gate.md` § 7.

export {
  changedFileCount,
  childBranchFor,
  ciRetriggerNotice,
  deriveParentTips,
  findStackedChildren,
  issueOfPr,
  nativeRetargetGuard,
  parentPrOf,
  planRepair,
  planRestack,
  recordStackEdge,
  resolveIssueBranch,
  retargetAndVerify,
  squashMergeWarning,
  verifyChildFileCount,
  verifyPublishedReplay,
  verifyRetarget,
};

export type {
  FindStackedChildrenOptions,
  MergeSettings,
  QueueIssues,
  QueueJson,
  RepairPlan,
  ResolveBranchOptions,
  ResolveIssueBranchInput,
  RetargetGuard,
  StackEdge,
  StackedChild,
  StackedIssue,
  Verdict,
};

const USAGE = `Usage:
  bun run scripts/stack-repair.ts capture --queue <path> --repo-root <abs> \\
      --child-issue <N> --parent-issue <M> [--parent-branch <b>] [--repo-slug <owner/repo>] [--forge <github|gitea>] [--apply]
  bun run scripts/stack-repair.ts repair  --queue <path> --repo-root <abs> \\
      --repo-slug <owner/repo> --base <branch> --parent-issue <M> \\
      [--child-issue <N> --apply] [--parent-state merged|closed-unmerged] [--forge <github|gitea>] [--accept-patch-id-change]
  bun run scripts/stack-repair.ts restack --queue <path> --repo-root <abs> \\
      --repo-slug <owner/repo> --child-issue <N> (--parent-issue <M> | --parent-branch <b> | --parent-pr <P>) [--child-branch <b>] [--parent-pr <P>] [--forge <github|gitea>] [--apply]
  bun run scripts/stack-repair.ts parent-landed --repo-slug <owner/repo> [--repo-root <abs>] [--forge <github|gitea>] (--parent-pr <P> | --queue <path> --child-issue <N>) [--parent-state open|merged|closed-unmerged]
      (exit 0 merged, 1 open, 4 closed unmerged, 5 folded into top PR, 3 unreadable)
  bun run scripts/stack-repair.ts merge-method --queue <path> --repo-slug <owner/repo> [--repo-root <abs>] [--forge <github|gitea>] --issue <N> [--pr <N> --body-file <path>]   (exit 3: hold)`;

export const main = (argv: string[], fetchRow?: PrRowFetcher, git: GitRunner = realGit): number => {
  const [subcommand, ...rest] = argv;
  const given = parseFlags(rest);
  try {
    booleanFlag(given, 'apply');
    const flags = onCampaignInstance(given);
    if (subcommand === 'capture') return capture(flags, fetchRow, git);
    if (subcommand === 'repair') return repair(flags, fetchRow, git);
    if (subcommand === 'restack') return restack(flags, fetchRow, git);
    if (subcommand === 'merge-method') return mergeMethod(flags);
    if (subcommand === 'parent-landed') return parentLanded(flags, fetchRow);
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  console.error(USAGE);
  return 2;
};

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
