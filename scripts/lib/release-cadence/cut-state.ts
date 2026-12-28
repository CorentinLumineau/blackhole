import { CADENCE_THRESHOLD, type CutState, type PendingCommit } from '../release-policy.ts';
import {
  headHasSkipRelease,
  orphanReleaseTag,
  releasePrepareSubject,
  TRACKING_ISSUE_TITLE,
} from '../release-cadence.ts';
import {
  abortCadence,
  CadenceAbortError,
  type CadenceCutStateDeps,
  type CadenceGitPublishDeps,
  type CadenceLogDeps,
  type CadencePrepareWriteDeps,
  type CadenceReleaseStateDeps,
  type CadenceTagPushDeps,
} from './deps.ts';
import { versionFromTag } from './prepare.ts';

export type CutContext = {
  commits: PendingCommit[];
  pendingShipped: number;
  pkgVersion: string;
  headSubject: string;
  latestTag: string | null;
  deps: CadenceCutStateDeps;
};

export type M8DispatchResult = { handled: true; tag: string | null } | { handled: false };

function deleteLocalTagBestEffort(tag: string, deps: Pick<CadenceGitPublishDeps, 'git'> & Pick<CadenceLogDeps, 'error'>): void {
  try {
    deps.git(`git tag -d ${tag}`);
    deps.error(`Deleted local tag ${tag} — no manual cleanup needed.`);
  } catch {
    // Tag may already be gone.
  }
}

/** The tag once it is on origin, or null when main moved during the cut. */
export function tagAndPush(tag: string, deps: CadenceTagPushDeps, rev?: string): string | null {
  deps.validateRelease(tag);

  try {
    deps.tagRelease(tag, rev);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    abortCadence(deps, `Failed to create tag ${tag}: ${message}`);
  }

  try {
    if (deps.pushRelease(tag)) return tag;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const errorMessage = `git push failed for tag ${tag}: ${message}`;
    deps.error(errorMessage);
    deleteLocalTagBestEffort(tag, deps);
    throw new CadenceAbortError(errorMessage, { alreadyLogged: true });
  }
  // Must not fail unnoticed: the workflow publishes any tag that is new in this checkout.
  deps.git(`git tag -d ${tag}`);
  // An annotation in CI: the run ends green, and a forced cut below the threshold is not made up for by a later run.
  const annotation = deps.env.CI === 'true' ? '::warning title=Release cut superseded::' : '';
  deps.log(`${annotation}main moved while ${tag} was being cut, so nothing was pushed. A later run cuts from the new tip once a cut is due. If you forced this cut, start it again.`);
  return null;
}

export async function tagReleaseOnceOrFail(tag: string, deps: CadenceTagPushDeps, rev?: string): Promise<string | null> {
  try {
    return tagAndPush(tag, deps, rev);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    abortCadence(deps, `Tagging refused for ${tag}: ${message} — tracking issue: ${TRACKING_ISSUE_TITLE}`);
  }
}

function isPreparedTagReady(
  tag: string,
  pkgVersion: string,
  deps: Pick<CadencePrepareWriteDeps, 'notesExist'> & Pick<CadenceReleaseStateDeps, 'readPkgVersion'>,
): boolean {
  const ver = versionFromTag(tag, pkgVersion);
  return Boolean(ver && deps.notesExist(tag) && deps.readPkgVersion() === ver);
}

function handleTaggedPrepareDone(donePrepare: string, ctx: CutContext): null {
  const { deps, headSubject, pkgVersion, pendingShipped } = ctx;
  if (deps.releaseState(donePrepare) === 'published') {
    deps.log(`Release ${donePrepare} is already released (tag and GitHub Release exist) — nothing to cut.`);
    return null;
  }
  if (deps.remoteTagExists(donePrepare)) return null;
  if (isPreparedTagReady(donePrepare, pkgVersion, deps)) {
    abortCadence(deps, 'Tag already exists. Refusing to retag.');
  }
  if (headHasSkipRelease(headSubject) && pendingShipped < CADENCE_THRESHOLD) {
    deps.log(
      `HEAD contains [skip release] and only ${pendingShipped} shipped PR(s) are pending (threshold ${CADENCE_THRESHOLD}) — skipping cadence cut.`,
    );
    return null;
  }
  abortCadence(deps, 'Tag already exists. Refusing to retag.');
}

function handleDoneState(ctx: CutContext): null {
  const donePrepare = orphanReleaseTag(ctx.headSubject);
  const tagPresent = donePrepare !== null && (ctx.deps.tagExists(donePrepare) || ctx.deps.remoteTagExists(donePrepare));
  if (tagPresent) return handleTaggedPrepareDone(donePrepare, ctx);
  abortCadence(ctx.deps, 'Tag already exists. Refusing to retag.');
}

async function handleOrphanPrepareCommit(ctx: CutContext): Promise<M8DispatchResult> {
  const orphan = orphanReleaseTag(ctx.headSubject);
  if (!orphan) return { handled: false };
  ctx.deps.log(`M8: tagging orphaned prepare commit as ${orphan}`);
  const rev = ctx.commits.find((c) => c.subject === releasePrepareSubject(orphan))?.sha;
  if (!(await tagReleaseOnceOrFail(orphan, ctx.deps, rev))) return { handled: true, tag: null };
  ctx.deps.log('');
  ctx.deps.log(`✓ Release ${orphan} cut — existing release.yml will publish the GitHub Release`);
  return { handled: true, tag: orphan };
}

export async function dispatchM8State(m8: CutState, ctx: CutContext): Promise<M8DispatchResult> {
  switch (m8) {
    case 'tag-without-release':
      return { handled: true, tag: null };
    case 'conflict':
      abortCadence(ctx.deps, 'Manifest version disagrees with release tags — refusing to cut. Fix the repo state manually.');
    case 'done':
      return { handled: true, tag: handleDoneState(ctx) };
    case 'release-commit-without-tag':
      return handleOrphanPrepareCommit(ctx);
    case 'nothing-pending':
      return { handled: false };
    default: {
      const exhaustive: never = m8;
      throw new Error(`Unhandled cut state: ${exhaustive}`);
    }
  }
}

export function resumeHeadOrphan(
  headSubject: string,
  deps: CadenceTagPushDeps & Pick<CadenceReleaseStateDeps, 'tagExists' | 'remoteTagExists'>,
): M8DispatchResult {
  const orphan = orphanReleaseTag(headSubject);
  if (!orphan || deps.tagExists(orphan) || deps.remoteTagExists(orphan)) {
    return { handled: false };
  }
  deps.log(`Resuming orphaned release ${orphan}: release commit at HEAD has no tag.`);
  if (!tagAndPush(orphan, deps)) return { handled: true, tag: null };
  deps.log('');
  deps.log(`✓ Release ${orphan} cut — existing release.yml will publish the GitHub Release`);
  return { handled: true, tag: orphan };
}
