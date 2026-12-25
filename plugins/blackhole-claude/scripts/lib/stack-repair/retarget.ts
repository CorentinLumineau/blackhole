import * as path from 'path';
import { changeGiteaPrBase } from '../forge-adapter/gitea.ts';
import { changePrBase } from '../forge-adapter/github-rest.ts';
import { listNativeStacks } from '../forge-adapter/github.ts';
import type { ForgeType, PrChangeBaseResult, RepoMergeSettings } from '../forge-adapter/types.ts';
import { guardNativeMember, readRecordedStackApi, type GuardVerdict } from '../native-stack.ts';
import { changedFileCount, realGit, type GitRunner, type LandingAction } from '../stack-merge.ts';
import type { StackedChild } from './plan.ts';

// Forge PR-base retargeting, native-stack guard, replay/retarget verification, merge-settings
// warnings, and Gitea CI re-trigger notices.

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

export const printCiRetrigger = (forge: ForgeType, child: StackedChild, base: string, action: LandingAction, pushedSha: string | null): void => {
  const notice = ciRetriggerNotice(forge, child, base, action, pushedSha);
  if (notice !== null) console.log(notice);
};
