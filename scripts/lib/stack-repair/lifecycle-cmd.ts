import { requireFlag, type Flags } from '../argv-flags.ts';
import { readRepoMergeSettings } from '../forge-adapter/merge-settings.ts';
import type { PrRowFetcher } from '../forge-adapter/pr-landing.ts';
import { parentLandedReport, parentMergeMethod } from '../stack-lifecycle.ts';
import { effectiveParent } from '../stack-overlap.ts';
import { checkoutOf, forgeOf, readLanding, readQueue } from './context.ts';
import { findStackedChildren } from './plan.ts';

// Lifecycle query subcommands: `merge-method` (choose merge vs squash when a PR has open stacked
// children) and `parent-landed` (read parent landing state from the forge rather than git ancestry).

// Merge method for the parent about to merge (merge-risk.md): a merge commit when it has open
// stacked children and the repo allows one, squash otherwise. Prints the choice as JSON.
export const mergeMethod = (flags: Flags): number => {
  const queue = readQueue(requireFlag(flags, 'queue'));
  const issue = Number(requireFlag(flags, 'issue'));
  const children = findStackedChildren(queue.issues ?? {}, issue);
  const settings = readRepoMergeSettings(forgeOf(flags), requireFlag(flags, 'repo-slug'), checkoutOf(flags));
  const openChildren = children.map((c) => c.issue);
  if (settings === null && children.length > 0) {
    // A silent squash would strand the open children; hold the merge until the settings can be read.
    console.log(
      JSON.stringify({
        method: null,
        flag: null,
        hold: true,
        reason: 'merge settings unreadable and the PR has open stacked children: do not merge, retry next turn or ask the owner',
        openChildren,
      }),
    );
    return 3;
  }
  const choice = parentMergeMethod({ hasOpenChildren: children.length > 0, settings });
  console.log(JSON.stringify({ ...choice, openChildren }));
  return 0;
};

const resolveParentPrFromQueue = (flags: Flags): number | null => {
  const issues = readQueue(requireFlag(flags, 'queue')).issues ?? {};
  const child = issues[requireFlag(flags, 'child-issue')];
  if (child === undefined) return null;
  if (child.stacked_on_pr != null) return child.stacked_on_pr;
  const parentIssue = effectiveParent(issues, child);
  if (parentIssue === null) return null;
  return issues[String(parentIssue)]?.pr ?? null;
};

// Has the parent landed? The forge's merged state answers it; git ancestry never can, because a
// squash or rebase landing is not an ancestor of the base (merge-gate.md § 7).
export const parentLanded = (flags: Flags, fetchRow?: PrRowFetcher): number => {
  const repoSlug = requireFlag(flags, 'repo-slug');
  const parentPr = typeof flags['parent-pr'] === 'string' ? Number(flags['parent-pr']) : resolveParentPrFromQueue(flags);
  if (parentPr === null || !Number.isInteger(parentPr)) {
    console.error('no parent PR: pass --parent-pr, or --queue and --child-issue naming a child with a stack edge');
    return 3;
  }
  const { report, exit } = parentLandedReport(parentPr, readLanding(flags, repoSlug, parentPr, fetchRow));
  if (report === null) console.error(`could not read PR #${parentPr} state — unknown, not open; retry next turn`);
  else console.log(JSON.stringify(report));
  return exit;
};
