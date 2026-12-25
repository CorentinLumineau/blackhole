import * as fs from 'fs';
import * as path from 'path';
import { validateStateWrite } from './lib/state-write-guard.ts';
import { readJsonFile } from './lib/fs.ts';
import { parseCampaignWorkerBranch } from './lib/campaign-branch.ts';
import { changePrBase } from './lib/forge-adapter/github-rest.ts';
import { listNativeStacks } from './lib/forge-adapter/github.ts';
import { guardNativeMember, readRecordedStackApi, type GuardVerdict } from './lib/native-stack.ts';
import { changeGiteaPrBase, giteaApiSlug } from './lib/forge-adapter/gitea.ts';
import { qualifiedRepo } from './lib/forge-adapter/gt-cli.ts';
import { campaignSlug, prRowFetcher, readPrBaseRef, readPrHeadRef, readPrHeadSha, readPrLanding, type PrLanding, type PrRowFetcher } from './lib/forge-adapter/pr-landing.ts';
import { isValidBranchRef, uniqueLaneFromLabels } from './lib/stack-parent.ts';
import { booleanFlag, parseFlags, requireFlag, type Flags } from './lib/argv-flags.ts';
import {
  changedFileCount,
  childBranchFor,
  classifyParentLanding,
  fastForwardLocal,
  isAncestor,
  landingAction,
  realGit,
  replayMerge,
  restackOnto,
  revParse,
  staleParentFiles,
  type ForgeParentState,
  type LandingAction,
  type GitRunner,
  type ParentLanding,
} from './lib/stack-merge.ts';
import { describeTip, resolveParentTip } from './lib/parent-tip.ts';
import { forgeParentState, parentLandedReport, parentMergeMethod } from './lib/stack-lifecycle.ts';
import { readOriginUrl } from './lib/forge-detection.ts';
import { effectiveParent, reachesNode } from './lib/stack-overlap.ts';
import { readRepoMergeSettings } from './lib/forge-adapter/merge-settings.ts';
import type { ForgeType, PrChangeBaseResult, RepoMergeSettings } from './lib/forge-adapter/types.ts';

export { changedFileCount, childBranchFor };

// Stacked-PR tip capture and post-parent-landing recovery. A parent that lands as a squash, as
// replayed commits, or not at all leaves the child claiming the parent's work as its own. The
// recovery is a merge, never a history rewrite: the child's remote head gains one commit whose
// tree is a three-way merge with the tip recorded at stack creation as the base, published as a
// fast-forward push (`lib/stack-merge.ts`). `<parent-tip>` is best recorded before the parent
// merges; a child without one derives it from the parent PR's head (`deriveParentTips`), because
// `refs/pull/<N>/head` still resolves after the parent branch is deleted.
// The prose half (when to run each subcommand) lives in `merge-gate.md` § 7.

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

/**
 * Resolve the head branch for a queue issue across stack repair/capture/restack.
 * Precedence: explicit CLI branch > `readPrHeadRef` when `allowForge` is true and a PR exists >
 * recorded `parent_branch` (for a matching `stacked_on` parent) > unique lane from `labels` >
 * `childBranchFor(issueId)`.
 */
export const resolveIssueBranch = (input: ResolveIssueBranchInput): string => {
  if (typeof input.explicitBranch === 'string' && input.explicitBranch !== '') return input.explicitBranch;
  const pr = input.pr ?? input.entry?.pr ?? null;
  if (input.allowForge === true && input.repoSlug && pr != null) {
    const ref = readPrHeadRef(input.forge ?? 'github', input.repoSlug, pr, input.fetchRow);
    if (ref !== null) return ref;
  }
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
    let head: string | null = null;
    if (parentPr !== null) {
      if (headByPr.has(parentPr)) {
        head = headByPr.get(parentPr)!;
      } else {
        head = readPrHeadSha(forge, repoSlug, parentPr, fetchRow);
        headByPr.set(parentPr, head);
      }
    }
    if (child.parentTipSha !== null) return { ...child, parentPr, parentHead: head };
    return head === null ? child : { ...child, parentTipSha: head, tipSource: 'merged-parent-head', parentPr, parentHead: head };
  });
};

/** The tip input for a child: a recorded tip is `captured`, a derived one is the head alone. */
const tipInputOf = (child: StackedChild, target: string) => ({
  captured: child.tipSource === 'merged-parent-head' ? null : child.parentTipSha,
  head: child.tipSource === 'merged-parent-head' ? child.parentTipSha : (child.parentHead ?? null),
  parentPr: child.parentPr ?? null,
  branch: child.branch,
  target,
});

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

/** The slug a printed command carries: on Gitea it names the instance the script itself would call. */
const printedSlug = (forge: ForgeType, repo: string, checkout: string): string => (forge === 'gitea' ? qualifiedRepo({ repo, checkout }) : repo);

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
const issueOfBranch = (issues: QueueIssues, branch: string | null, pr: number | undefined): number | undefined => {
  const issue = branch === null ? undefined : parseCampaignWorkerBranch(branch)?.issue;
  if (issue === undefined || !Object.hasOwn(issues, String(issue))) return undefined;
  return pr === undefined || issues[String(issue)]!.pr === pr ? issue : undefined;
};

/** What a queue entry says about its parent. The four fields describe one parent, so they are only ever written together. */
export type StackEdge = { stacked_on: number | null; stacked_on_pr: number | null; parent_branch: string | null; parent_tip_sha: string | null };

const NO_STACK_EDGE: StackEdge = { stacked_on: null, stacked_on_pr: null, parent_branch: null, parent_tip_sha: null };

export const recordStackEdge = (queue: QueueJson, childIssue: number, edge: StackEdge): boolean => {
  const entry = queue.issues?.[String(childIssue)];
  if (entry === undefined) return false;
  Object.assign(entry, edge);
  return true;
};

export type Verdict = { ok: boolean; reason: string };

/**
 * Retarget verification. The PATCH's own exit status is not evidence: the observed `base.ref` read
 * back off the PR is.
 */
export const verifyRetarget = (observedBaseRef: string, expectedBase: string): Verdict => {
  const observed = observedBaseRef.trim();
  return observed === expectedBase
    ? { ok: true, reason: `base.ref == ${expectedBase}` }
    : { ok: false, reason: `retarget did not apply — base.ref is "${observed}", expected "${expectedBase}"` };
};

/**
 * Repair verification. `expected` is the child's own file count measured from the recorded parent
 * tip before the rebase runs, which is the same number the PR showed while its base was still the
 * parent branch — so this is the "returned to its pre-merge value" check without needing a
 * snapshot carried across the merge boundary.
 */
export const verifyChildFileCount = (expected: number, observed: number): Verdict =>
  expected === observed
    ? { ok: true, reason: `changed-file count ${observed} matches the pre-merge value` }
    : {
        ok: false,
        reason: `changed-file count is ${observed}, expected ${expected} — the child is still claiming the parent's files`,
      };

/** Verifies the commit that was published, so the evidence cannot drift onto a stale local branch. */
export const verifyPublishedReplay = (
  repoRoot: string,
  target: string,
  sha: string,
  expectedFiles: number,
  git: GitRunner = realGit,
): Verdict => verifyChildFileCount(expectedFiles, changedFileCount(repoRoot, target, sha, true, git));

export type MergeSettings = RepoMergeSettings;

/**
 * Stack-creation-time warning. Squash is what makes stacking lossy; a repo that can also produce a
 * merge commit has an escape hatch for this stack, and one that cannot does not. Null, the only
 * lossless case, needs a reported `false`: a forge may leave the setting out of its answer.
 */
export const squashMergeWarning = (settings: MergeSettings): string | null => {
  if (settings.allow_squash_merge === false) return null;
  if (settings.allow_squash_merge !== true) {
    return 'WARNING: the forge did not report whether this repo allows squash merges. If the parent is squash-merged, this stack needs the post-merge repair.';
  }
  if ((settings.allow_merge_commit ?? settings.allow_merge_commits) === true) {
    return 'WARNING: this repo allows squash merges. Squash-merging the parent will break this stack unless the post-merge repair runs; merging the parent with a merge commit avoids the whole problem.';
  }
  return 'WARNING: this repo squash-merges and offers no merge-commit alternative. This stack WILL break when the parent lands — the post-merge repair is mandatory, not optional.';
};

const readQueue = (queuePath: string): QueueJson => readJsonFile(queuePath, queuePath) as QueueJson;

const writeQueue = (queuePath: string, queue: QueueJson): string | null => {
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

const forgeOf = (flags: Flags): ForgeType => (typeof flags.forge === 'string' ? flags.forge : 'github') as ForgeType;

/** The checkout a command acts for: `--repo-root`, else the one that holds the campaign of `--queue`, else the working directory. */
const checkoutOf = (flags: Flags): string => {
  if (typeof flags['repo-root'] === 'string') return flags['repo-root'];
  const holder = typeof flags.queue === 'string' ? path.dirname(path.dirname(path.resolve(flags.queue))) : null;
  return holder !== null && readOriginUrl(holder) !== null ? holder : process.cwd();
};

/** `flags` with the `--repo-slug` on the instance of the campaign (`campaignSlug`). */
const onCampaignInstance = (flags: Flags): Flags => {
  const slug = flags['repo-slug'];
  if (typeof slug !== 'string' || forgeOf(flags) !== 'gitea') return flags;
  const queue = typeof flags.queue === 'string' ? flags.queue : undefined;
  return { ...flags, 'repo-slug': campaignSlug('gitea', slug, { queue, checkout: checkoutOf(flags) }) };
};

const capture = (flags: Flags, fetchRow?: PrRowFetcher, git: GitRunner = realGit): number => {
  const queuePath = requireFlag(flags, 'queue');
  const repoRoot = requireFlag(flags, 'repo-root');
  const childIssue = Number(requireFlag(flags, 'child-issue'));
  const parentIssue = Number(requireFlag(flags, 'parent-issue'));
  const repoSlug = typeof flags['repo-slug'] === 'string' ? flags['repo-slug'] : null;
  const forge = forgeOf(flags);
  const queue = readQueue(queuePath);
  const issues = queue.issues ?? {};
  const childEntry = issues[String(childIssue)];
  const parentEntry = issues[String(parentIssue)];
  const parentBranch = resolveIssueBranch({
    issueId: parentIssue,
    entry: parentEntry,
    explicitBranch: typeof flags['parent-branch'] === 'string' ? flags['parent-branch'] : null,
    recordedParentBranch: childEntry?.stacked_on === parentIssue ? childEntry.parent_branch : null,
    repoSlug: repoSlug ?? undefined,
    forge,
    fetchRow: fetchRow ?? prRowFetcher(repoRoot),
    allowForge: repoSlug !== null,
  });

  const tip = parentBranch.startsWith('-')
    ? null
    : (revParse(repoRoot, parentBranch, git) ?? revParse(repoRoot, `origin/${parentBranch}`, git));
  if (tip === null) {
    console.error(`cannot resolve ${parentBranch} in ${repoRoot} — the parent tip must be captured while its branch still exists`);
    return 1;
  }

  if (repoSlug === null) {
    console.log('no --repo-slug given — skipping the squash-merge warning (merge settings not read)');
  } else {
    const settings = readRepoMergeSettings(forge, repoSlug, repoRoot);
    if (settings === null) console.log(`could not read merge settings for ${repoSlug} — squash-merge warning not evaluated`);
    else {
      const warning = squashMergeWarning(settings);
      console.log(warning ?? `${repoSlug} does not allow squash merges — stacking is lossless here.`);
    }
  }

  console.log(`#${childIssue}: stacked_on = ${parentIssue}, parent_tip_sha = ${tip} (${parentBranch})`);

  if (flags.apply !== true) {
    console.log('Dry run — no write performed. Re-run with --apply to record it in queue.json.');
    return 0;
  }

  if (childEntry === undefined) {
    console.error(`issue #${childIssue} is not in ${queuePath}`);
    return 1;
  }
  recordStackEdge(queue, childIssue, { stacked_on: parentIssue, stacked_on_pr: parentEntry?.pr ?? null, parent_branch: parentBranch, parent_tip_sha: tip });
  const failure = writeQueue(queuePath, queue);
  if (failure !== null) {
    console.error(`state-write-guard refused install: ${failure}`);
    return 1;
  }
  console.log('queue.json updated.');
  return 0;
};

const FORCED_LANDING: Record<string, PrLanding> = {
  open: { state: 'open', mergedAt: null, mergeCommitSha: null },
  merged: { state: 'merged', mergedAt: null, mergeCommitSha: null },
  'closed-unmerged': { state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null },
};

const readLanding = (flags: Flags, repoSlug: string, parentPr: number | null, fetchRow?: PrRowFetcher): PrLanding | null => {
  const forced = flags['parent-state'];
  if (forced !== undefined) {
    if (typeof forced !== 'string' || !Object.hasOwn(FORCED_LANDING, forced)) {
      throw new Error(`invalid --parent-state: expected open|merged|closed-unmerged`);
    }
    return FORCED_LANDING[forced];
  }
  return parentPr === null ? null : readPrLanding(forgeOf(flags), repoSlug, parentPr, fetchRow ?? prRowFetcher(checkoutOf(flags)));
};

const readParentState = (flags: Flags, repoSlug: string, parentPr: number | null, fetchRow?: PrRowFetcher): ForgeParentState | null => {
  const landing = readLanding(flags, repoSlug, parentPr, fetchRow);
  return landing === null ? null : forgeParentState(landing);
};

/** Decides before any PATCH whether Blackhole may change `pr`'s base. */
export type RetargetGuard = (forge: ForgeType, repoSlug: string, pr: number) => GuardVerdict;

/**
 * Refuses to retarget a member of an open native stack, whose bases belong to the stack. Reads the
 * stacks only on GitHub with the stack API recorded `available`; with any other recorded status a
 * PR retargets exactly as before. A failed stack read throws, which `changeBase` reports as a
 * failed retarget: an unread stack list is never "not a member".
 */
export const nativeRetargetGuard =
  (campaignDir: string): RetargetGuard =>
  (forge, repoSlug, pr) => {
    if (forge !== 'github' || readRecordedStackApi(campaignDir) !== 'available') return { allowed: true };
    const stack = listNativeStacks(repoSlug).find((s) => s.members.some((m) => m.number === pr));
    // Retarget is refused at every position, so the member's position is not read.
    return guardNativeMember('retarget', { number: pr, nativeStack: stack ? { number: stack.number, position: 0, size: 0 } : null });
  };

/** PATCH then read back, through the forge adapter's REST channel. A failed call is a failed retarget, never an exception. */
const changeBase = (forge: ForgeType, repoSlug: string, pr: number, base: string, guard: RetargetGuard, checkout: string): PrChangeBaseResult => {
  try {
    const verdict = guard(forge, repoSlug, pr);
    if (!verdict.allowed) return { ok: false, base: null, detail: verdict.reason };
    if (forge === 'github') return changePrBase(repoSlug, pr, base);
    if (forge === 'gitea') return changeGiteaPrBase(repoSlug, pr, base, { repo: repoSlug, checkout });
    return { ok: false, base: null, detail: `no retarget channel for forge "${forge}"` };
  } catch (error) {
    return { ok: false, base: null, detail: (error as Error).message };
  }
};

export const retargetAndVerify = (
  child: StackedChild,
  base: string,
  repoSlug: string,
  forge: ForgeType,
  checkout: string,
  guard: RetargetGuard = nativeRetargetGuard(path.join(checkout, '.blackhole')),
): boolean => {
  const result = changeBase(forge, repoSlug, child.pr as number, base, guard, checkout);
  if (result.base === null) {
    console.error(`#${child.issue}: retarget failed — base not read back: ${result.detail ?? 'unknown error'}`);
    return false;
  }
  const retarget = verifyRetarget(result.base, base);
  console.log(`#${child.issue}: retarget — ${retarget.reason}`);
  return retarget.ok;
};

/**
 * Gitea does not re-run CI when a PR's base changes, and no re-run endpoint is assumed (owner
 * ruling: push-only). A recovery that pushed has already re-triggered CI; one that did not tells
 * the operator to push. GitHub needs no notice.
 */
export const ciRetriggerNotice = (
  forge: ForgeType,
  child: StackedChild,
  base: string,
  action: LandingAction,
  pushedSha: string | null,
): string | null => {
  if (forge !== 'gitea') return null;
  return pushedSha === null
    ? `ci-retrigger: #${child.issue} retargeted to ${base} with no push (${action}) — Gitea does not re-run CI on a base change; ` +
        `push ${child.branch} to re-trigger it (this script calls no re-run endpoint)`
    : `ci-retrigger: #${child.issue} retargeted to ${base} and pushed ${pushedSha} (${action}) — that push re-triggers CI; nothing else to do`;
};

const printCiRetrigger = (forge: ForgeType, child: StackedChild, base: string, action: LandingAction, pushedSha: string | null): void => {
  const notice = ciRetriggerNotice(forge, child, base, action, pushedSha);
  if (notice !== null) console.log(notice);
};

// A branch is spliced into the fetch argv as a positional, so a leading '-' would be parsed by git as
// an option (e.g. `--upload-pack=<cmd>`); parseFlags only blocks `--`-prefixed values, hence any '-'.
const gitFetch = (repoRoot: string, branch: string, git: GitRunner = realGit): boolean => {
  if (branch.startsWith('-')) {
    console.error(`refusing branch starting with '-': ${branch}`);
    return false;
  }
  return git(repoRoot, ['fetch', '--quiet', 'origin', branch]).ok;
};

const applyOneRepair = (
  plan: RepairPlan,
  ctx: { base: string; repoSlug: string; repoRoot: string; queue: QueueJson; parentState: ForgeParentState; acceptPatchIdChange: boolean; forge: ForgeType; git: GitRunner },
): boolean => {
  const { child } = plan;
  const { git } = ctx;
  const { base, repoSlug, repoRoot, queue } = ctx;
  const target = `origin/${base}`;

  if (ctx.parentState.state === 'closed' && !ctx.parentState.merged && ctx.parentState.foldedInto != null) {
    const kind: ParentLanding = classifyParentLanding({ repoRoot, parentTip: '', target, forge: ctx.parentState, git });
    const action = landingAction(kind);
    console.log(`#${child.issue}: parent landing is "${kind}" — action ${action}`);
    console.log(
      `#${child.issue}: parent was folded into #${ctx.parentState.foldedInto} — skipping replay (no commit, no push)`,
    );
    return true;
  }

  if (!gitFetch(repoRoot, base, git)) {
    console.error(`#${child.issue}: git fetch origin ${base} failed`);
    return false;
  }
  const resolved = resolveParentTip(repoRoot, tipInputOf(child, target), {
    git,
    fetchPrHead: (pr) => git(repoRoot, ['fetch', '--quiet', 'origin', `refs/pull/${pr}/head`]).ok,
  });
  if ('refusal' in resolved) {
    console.error(`#${child.issue}: ${resolved.refusal}`);
    return false;
  }
  const parentTip = resolved.tip;
  console.log(`#${child.issue}: ${resolved.source === 'derived' ? 'no recorded parent tip — ' : ''}${resolved.note}`);
  if (!isAncestor(repoRoot, parentTip, child.branch, git)) {
    console.error(
      `#${child.issue}: recorded parent tip ${parentTip} is not an ancestor of ${child.branch} — refusing, ` +
        'the merge base is wrong and the replay would drop or duplicate work',
    );
    return false;
  }

  const kind: ParentLanding = classifyParentLanding({ repoRoot, parentTip, target, forge: ctx.parentState, git });
  const action = landingAction(kind);
  console.log(`#${child.issue}: parent landing is "${kind}" — action ${action}`);
  const expectedFiles = changedFileCount(repoRoot, parentTip, child.branch, false, git);

  if (!retargetAndVerify(child, base, repoSlug, ctx.forge, repoRoot)) return false;

  if (action === 'retarget-only') {
    const observed = changedFileCount(repoRoot, target, child.branch, true, git);
    const counts = verifyChildFileCount(expectedFiles, observed);
    console.log(`#${child.issue}: repair — no commit, no push needed; ${counts.reason}`);
    printCiRetrigger(ctx.forge, child, base, action, null);
    return counts.ok;
  }

  const result = replayMerge({
    repoRoot,
    child: child.branch,
    newBase: target,
    mergeBase: parentTip,
    push: { remote: 'origin', queue },
    acceptPatchIdChange: ctx.acceptPatchIdChange,
    git,
  });
  if (result.status === 'conflict') {
    const note = kind === 'abandoned' ? ` (note: stack-parent-abandoned:#${child.issue}) ` : ' ';
    console.error(`#${child.issue}: replay conflict${note}in: ${result.conflicts.join(', ')} — nothing pushed`);
    return false;
  }
  if (result.status === 'unsupported') {
    console.error(`#${child.issue}: ${result.reason}`);
    return false;
  }
  if (result.status === 'refused') {
    console.error(`#${child.issue}: replay refused (${result.code}): ${result.reason}`);
    return false;
  }
  if (result.status === 'up-to-date') {
    printCiRetrigger(ctx.forge, child, base, action, null);
    return true;
  }

  if (!fastForwardLocal(repoRoot, result.sha, git)) {
    console.error(`#${child.issue}: pushed ${result.sha} but the local fast-forward failed (dirty tree, wrong HEAD or diverged local branch) — local ${child.branch} is stale`);
  }
  const counts = verifyPublishedReplay(repoRoot, target, result.sha, expectedFiles, git);
  console.log(`#${child.issue}: repair — ${counts.reason}; pushed ${result.sha} as a fast-forward`);
  console.log(`#${child.issue}: review_carry: ${result.reviewCarry}`);
  printCiRetrigger(ctx.forge, child, base, action, result.sha);
  return counts.ok;
};

const repair = (flags: Flags, fetchRow?: PrRowFetcher, git: GitRunner = realGit): number => {
  const queuePath = requireFlag(flags, 'queue');
  const repoRoot = requireFlag(flags, 'repo-root');
  const repoSlug = requireFlag(flags, 'repo-slug');
  const base = requireFlag(flags, 'base');
  const parentIssue = Number(requireFlag(flags, 'parent-issue'));

  const only = typeof flags['child-issue'] === 'string' ? Number(flags['child-issue']) : null;

  const queue = readQueue(queuePath);
  const forge = forgeOf(flags);
  const rows = fetchRow ?? prRowFetcher(repoRoot);
  const selected = findStackedChildren(queue.issues ?? {}, parentIssue, {
    repoSlug,
    forge,
    fetchRow: rows,
    allowForge: (flags.apply === true && only !== null) || fetchRow !== undefined,
    onlyIssue: only,
  });
  const children = deriveParentTips(selected, queue.issues ?? {}, parentIssue, forge, repoSlug, rows);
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
  for (const plan of plans) {
    if (plan.refusal !== null) console.log(`#${plan.child.issue}: REFUSED — ${plan.refusal}`);
    else {
      console.log(`#${plan.child.issue}: ${describeTip(tipInputOf(plan.child, `origin/${base}`))}`);
      for (const command of plan.commands) console.log(`#${plan.child.issue}: ${command}`);
    }
  }

  const refused = plans.filter((p) => p.refusal !== null);
  if (flags.apply !== true) {
    console.log(`Dry run — ${plans.length - refused.length} child(ren) repairable, ${refused.length} refused. No command executed.`);
    return refused.length === 0 ? 0 : 1;
  }
  if (refused.length > 0) {
    console.error('Refusing to apply: at least one child cannot be repaired mechanically (see REFUSED above).');
    return 1;
  }

  const parentPr = queue.issues?.[String(parentIssue)]?.pr ?? parentPrOf(queue.issues ?? {}, plans[0].child.issue, parentIssue);
  const parentState = readParentState(flags, repoSlug, parentPr, fetchRow);
  if (parentState === null) {
    console.error(`cannot tell how parent #${parentIssue} landed — pass --parent-state merged|closed-unmerged`);
    return 1;
  }
  if (parentState.state === 'open') {
    console.error(`parent #${parentIssue} is still open — use the restack subcommand, not repair`);
    return 1;
  }
  const acceptPatchIdChange = flags['accept-patch-id-change'] === true;
  for (const plan of plans) {
    if (!applyOneRepair(plan, { base, repoSlug, repoRoot, queue, parentState, acceptPatchIdChange, forge, git })) return 1;
    // A folded parent has not landed: its children stay stacked.
    if (parentState.foldedInto == null) recordStackEdge(queue, plan.child.issue, NO_STACK_EDGE);
  }
  if (parentState.foldedInto == null) {
    const failure = writeQueue(queuePath, queue);
    if (failure !== null) {
      console.error(`state-write-guard refused install: ${failure}`);
      return 1;
    }
  }
  console.log(`Repaired ${plans.length} stacked child(ren) of #${parentIssue}.`);
  return 0;
};

// Late or lazy restack: the child gains overlap with an open parent, or conflicts against it. An
// ordinary merge of the parent head; a parent whose head no longer descends from the recorded tip
// (force-pushed by its author) is replayed with the recorded tip as the merge base instead.
const restack = (flags: Flags, fetchRow?: PrRowFetcher, git: GitRunner = realGit): number => {
  const queuePath = requireFlag(flags, 'queue');
  const repoRoot = requireFlag(flags, 'repo-root');
  const repoSlug = requireFlag(flags, 'repo-slug');
  const childIssue = Number(requireFlag(flags, 'child-issue'));
  const queue = readQueue(queuePath);
  const issues = queue.issues ?? {};
  const entry = issues[String(childIssue)];
  const explicitParentBranch = typeof flags['parent-branch'] === 'string' ? flags['parent-branch'] : null;
  const isRecordedParent = explicitParentBranch !== null && entry?.parent_branch === explicitParentBranch;
  const parentPr = typeof flags['parent-pr'] === 'string' ? Number(flags['parent-pr']) : isRecordedParent ? (entry.stacked_on_pr ?? undefined) : undefined;
  const parentIssue =
    typeof flags['parent-issue'] === 'string'
      ? Number(flags['parent-issue'])
      : (issueOfPr(issues, parentPr) ?? issueOfBranch(issues, explicitParentBranch, parentPr));
  const parentEntry = parentIssue !== undefined ? issues[String(parentIssue)] : undefined;
  const forge = forgeOf(flags);
  const allowForge = flags.apply === true || fetchRow !== undefined;
  const rows = fetchRow ?? prRowFetcher(repoRoot);
  const effectiveParentPr = parentPr ?? parentEntry?.pr ?? null;
  const matchingEdge =
    (parentIssue !== undefined && entry?.stacked_on === parentIssue) ||
    (effectiveParentPr !== null && entry?.stacked_on_pr === effectiveParentPr);

  let parentBranch: string;
  if (explicitParentBranch !== null) {
    parentBranch = explicitParentBranch;
  } else if (parentIssue !== undefined) {
    parentBranch = resolveIssueBranch({
      issueId: parentIssue,
      entry: parentEntry,
      pr: effectiveParentPr,
      recordedParentBranch: matchingEdge ? entry?.parent_branch : null,
      repoSlug,
      forge,
      fetchRow: rows,
      allowForge,
    });
  } else {
    const fromPr =
      allowForge && effectiveParentPr !== null ? readPrHeadRef(forge, repoSlug, effectiveParentPr, rows) : null;
    const fromEdge = fromPr ?? (matchingEdge && isValidBranchRef(entry?.parent_branch) ? entry.parent_branch : null);
    parentBranch = fromEdge ?? requireFlag(flags, 'parent-branch');
  }

  if (entry === undefined) {
    console.error(`issue #${childIssue} is not in ${queuePath}`);
    return 1;
  }
  const child: StackedChild = {
    issue: childIssue,
    pr: entry.pr ?? null,
    branch: resolveIssueBranch({
      issueId: childIssue,
      entry,
      explicitBranch: typeof flags['child-branch'] === 'string' ? flags['child-branch'] : null,
      repoSlug,
      forge,
      fetchRow: rows,
      allowForge,
    }),
    parentTipSha: entry.parent_tip_sha ?? null,
  };
  const plan = planRestack(child, parentBranch, printedSlug(forge, repoSlug, repoRoot), repoRoot, forge);
  if (plan.refusal !== null) {
    console.error(`#${childIssue}: REFUSED — ${plan.refusal}`);
    return 1;
  }
  for (const command of plan.commands) console.log(`#${childIssue}: ${command}`);
  if (flags.apply !== true) {
    console.log('Dry run — no command executed. Re-run with --apply.');
    return 0;
  }

  if (!gitFetch(repoRoot, parentBranch, git)) {
    console.error(`#${childIssue}: git fetch origin ${parentBranch} failed`);
    return 1;
  }
  const parentHead = revParse(repoRoot, `origin/${parentBranch}`, git);
  if (parentHead === null) {
    console.error(`#${childIssue}: cannot resolve origin/${parentBranch}`);
    return 1;
  }
  const childHead = revParse(repoRoot, `origin/${child.branch}`, git) ?? revParse(repoRoot, child.branch, git);
  // Git shows a parent built on the child only until the child gets its next commit; the recorded edges and the parent's
  // base on the forge still show it after that.
  const isBuiltOnChild = childHead !== null && childHead !== parentHead && isAncestor(repoRoot, childHead, parentHead, git);
  const parentBase = effectiveParentPr === null ? null : readPrBaseRef(forge, repoSlug, effectiveParentPr, rows);
  const chain = {
    nodes: () => Object.keys(issues).map(Number),
    has: (n: number) => issues[String(n)] !== undefined,
    parentOf: (n: number) => (issues[String(n)] === undefined ? undefined : effectiveParent(issues, issues[String(n)]!)),
  };
  const isChildBelow = [parentIssue, issueOfBranch(issues, parentBase, undefined)].some((n) => n !== undefined && reachesNode(chain, n, childIssue));
  if (isBuiltOnChild || parentBase === child.branch || isChildBelow) {
    console.error(`#${childIssue}: restack refused (cycle): ${parentBranch} is built on ${child.branch}`);
    return 1;
  }

  // The recorded tip is a merge base only for the parent it was recorded for: replayed onto another
  // parent it would take the first one's work out of the child.
  const sameParent = isValidBranchRef(entry.parent_branch) ? entry.parent_branch === parentBranch : matchingEdge;
  const lastTip = sameParent ? child.parentTipSha : null;
  // A child that took in the rewritten parent by hand needs no replay. A parent cut back to an older commit is in the
  // child too, but the commits it dropped are still there to take out.
  const isMergedByHand =
    lastTip !== null &&
    childHead !== null &&
    revParse(repoRoot, lastTip, git) !== null &&
    isAncestor(repoRoot, parentHead, childHead, git) &&
    !isAncestor(repoRoot, lastTip, parentHead, git) &&
    !isAncestor(repoRoot, parentHead, lastTip, git);
  const stale = isMergedByHand ? staleParentFiles(repoRoot, lastTip, parentHead, childHead, git) : [];
  if (stale.length > 0) {
    console.error(
      `#${childIssue}: restack refused (stale-parent-work): ${child.branch} contains ${parentBranch} but still holds work its rewrite dropped, in ` +
        `${stale.join(', ')}; take that work out, commit, push, then run this command again`,
    );
    return 1;
  }
  const recordedTip = isMergedByHand ? null : lastTip;
  const previousBase = readPrBaseRef(forge, repoSlug, child.pr as number, rows);
  const retarget = (): boolean => retargetAndVerify(child, parentBranch, repoSlug, forge, repoRoot);
  const push = { remote: 'origin', queue, retarget };
  const result =
    recordedTip !== null && !isAncestor(repoRoot, recordedTip, parentHead, git)
      ? replayMerge({ repoRoot, child: child.branch, newBase: parentHead, mergeBase: recordedTip, push, git })
      : restackOnto({ repoRoot, child: child.branch, parentHead, push, git });
  if (result.status === 'conflict') {
    console.error(
      `#${childIssue}: restack conflict in: ${result.conflicts.join(', ')} — nothing pushed; ` +
        `merge origin/${parentBranch} into ${child.branch}, push, then run this command again to record the parent`,
    );
    // The base moves all the same, so the forge reports the PR as conflicting until that merge is pushed.
    retarget();
    return 1;
  }
  if (result.status === 'unsupported') {
    console.error(`#${childIssue}: ${result.reason}`);
    return 1;
  }
  if (result.status === 'refused') {
    console.error(`#${childIssue}: restack refused (${result.code}): ${result.reason}`);
    // On Gitea the push is what starts CI on the new base, so the base moves first and a rejected push has to undo it.
    if (result.code === 'push-rejected' && previousBase !== parentBranch) {
      const isRestored = previousBase !== null && retargetAndVerify(child, previousBase, repoSlug, forge, repoRoot);
      if (!isRestored) {
        console.error(
          previousBase === null
            ? `#${childIssue}: the PR base is now ${parentBranch}, and the one before the run could not be read: check that it is the right one`
            : `#${childIssue}: the PR base was moved to ${parentBranch} and not put back: set it to ${previousBase} by hand`,
        );
      }
    }
    return 1;
  }
  if (result.status === 'merged') {
    fastForwardLocal(repoRoot, result.sha, git);
    console.log(`#${childIssue}: restacked onto ${parentBranch} with ${result.sha} as a fast-forward push`);
    printCiRetrigger(forge, child, parentBranch, 'restack', result.sha);
  } else {
    if (!retarget()) return 1;
    console.log(`#${childIssue}: already contains ${parentBranch}`);
    printCiRetrigger(forge, child, parentBranch, 'restack', null);
  }

  recordStackEdge(queue, childIssue, {
    stacked_on: parentIssue ?? null,
    stacked_on_pr: effectiveParentPr,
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

// Merge method for the parent about to merge (merge-risk.md): a merge commit when it has open
// stacked children and the repo allows one, squash otherwise. Prints the choice as JSON.
const mergeMethod = (flags: Flags): number => {
  const queue = readQueue(requireFlag(flags, 'queue'));
  const issue = Number(requireFlag(flags, 'issue'));
  const children = findStackedChildren(queue.issues ?? {}, issue);
  const settings = readRepoMergeSettings(forgeOf(flags), requireFlag(flags, 'repo-slug'), checkoutOf(flags));
  const openChildren = children.map((c) => c.issue);
  if (settings === null && children.length > 0) {
    // A silent squash would strand the open children; hold the merge until the settings can be read.
    console.log(JSON.stringify({ method: null, flag: null, hold: true, reason: 'merge settings unreadable and the PR has open stacked children: do not merge, retry next turn or ask the owner', openChildren }));
    return 3;
  }
  const choice = parentMergeMethod({ hasOpenChildren: children.length > 0, settings });
  console.log(JSON.stringify({ ...choice, openChildren }));
  return 0;
};

// Has the parent landed? The forge's merged state answers it; git ancestry never can, because a
// squash or rebase landing is not an ancestor of the base (merge-gate.md § 7).
const parentLanded = (flags: Flags, fetchRow?: PrRowFetcher): number => {
  const repoSlug = requireFlag(flags, 'repo-slug');
  let parentPr: number | null = typeof flags['parent-pr'] === 'string' ? Number(flags['parent-pr']) : null;
  if (parentPr === null) {
    const issues = readQueue(requireFlag(flags, 'queue')).issues ?? {};
    const child = issues[requireFlag(flags, 'child-issue')];
    const parentIssue = child === undefined ? undefined : effectiveParent(issues, child);
    parentPr = child?.stacked_on_pr ?? (parentIssue === undefined || parentIssue === null ? null : (issues[String(parentIssue)]?.pr ?? null));
  }
  if (parentPr === null || !Number.isInteger(parentPr)) {
    console.error('no parent PR: pass --parent-pr, or --queue and --child-issue naming a child with a stack edge');
    return 3;
  }
  const { report, exit } = parentLandedReport(parentPr, readLanding(flags, repoSlug, parentPr, fetchRow));
  if (report === null) console.error(`could not read PR #${parentPr} state — unknown, not open; retry next turn`);
  else console.log(JSON.stringify(report));
  return exit;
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
  bun run scripts/stack-repair.ts merge-method --queue <path> --repo-slug <owner/repo> [--repo-root <abs>] [--forge <github|gitea>] --issue <N>   (exit 3: hold)`;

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
