import * as fs from 'fs';
import { requireFlag, type Flags } from '../argv-flags.ts';
import { squashBody } from '../attribution.ts';
import { errorLine } from '../error-line.ts';
import { readRepoMergeSettings } from '../forge-adapter/merge-settings.ts';
import type { PrRowFetcher } from '../forge-adapter/pr-landing.ts';
import { parentLandedReport, parentMergeMethod } from '../stack-lifecycle.ts';
import { effectiveParent } from '../stack-overlap.ts';
import { checkoutOf, forgeOf, readLanding, readQueue } from './context.ts';
import { findStackedChildren } from './plan.ts';
import { readSquashSource } from './squash-source.ts';

// Lifecycle query subcommands: `merge-method` (choose merge vs squash when a PR has open stacked
// children) and `parent-landed` (read parent landing state from the forge rather than git ancestry).

// Merge method for the parent about to merge (merge-risk.md): a merge commit when it has open
// stacked children and the repo allows one, squash otherwise. Prints the choice as JSON. With `--pr` and
// `--body-file`, a GitHub squash whose default body would carry AI attribution writes `squashBody` to that file and
// names it as `bodyFile`.
export const mergeMethod = (flags: Flags, readSource = readSquashSource): number => {
  const bodyRequest =
    flags.pr === undefined && flags['body-file'] === undefined
      ? null
      : { pr: Number(requireFlag(flags, 'pr')), file: requireFlag(flags, 'body-file') };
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
  let bodyFile: string | undefined;
  if (bodyRequest && choice.method === 'squash' && forgeOf(flags) === 'github') {
    try {
      const source = readSource(requireFlag(flags, 'repo-slug'), bodyRequest.pr);
      // With no settings read, the default could copy the PR body too, and the text to keep is unknown: only a PR
      // that is clean under `PR_BODY`, the widest check, may merge.
      const setting = settings === null ? 'PR_BODY' : settings.squash_merge_commit_message;
      const body = squashBody({ ...source, setting });
      if (body !== null) {
        if (settings === null) throw new Error('merge settings unreadable and the default body would carry AI attribution');
        fs.writeFileSync(bodyRequest.file, body);
        bodyFile = bodyRequest.file;
      }
    } catch (error) {
      const reason = `squash body not built: ${errorLine(error)}; do not merge, retry next turn`;
      console.log(JSON.stringify({ method: null, flag: null, hold: true, reason, openChildren }));
      return 3;
    }
  }
  console.log(JSON.stringify({ ...choice, openChildren, ...(bodyFile ? { bodyFile } : {}) }));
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
