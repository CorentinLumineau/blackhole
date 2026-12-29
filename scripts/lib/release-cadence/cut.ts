import {
  CADENCE_THRESHOLD,
  detectCutState,
  nextCutVersion,
  pendingCommitsForCut,
  TAG_PUBLISH_GRACE_MS,
} from '../release-policy.ts';
import {
  cadenceEnvAllowsCut,
  headHasSkipRelease,
  orphanReleaseTag,
  releasePrepareSubject,
  shouldSkipCadenceForParisSunday,
} from '../release-cadence.ts';
import {
  abortCadence,
  releaseCommitPaths,
  type CadenceClockEnvDeps,
  type CadenceEvaluateDeps,
  type CadenceEvaluation,
  type CadenceGitPublishDeps,
  type CadenceHandoverDeps,
  type CadenceLogDeps,
  type CadencePrepareDeps,
  type CadencePreparedCheckDeps,
  type CadenceTagPushDeps,
  type CliArgs,
  type ReleaseCadenceDeps,
} from './deps.ts';
import {
  evaluateCadence,
  isAlreadyPreparedCadenceRelease,
  prepareCadenceRelease,
  resolveTargetRelease,
  versionFromTag,
} from './prepare.ts';
import {
  dispatchM8State,
  resumeHeadOrphan,
  tagAndPush,
  type CutContext,
} from './cut-state.ts';

function quotedGitPaths(paths: string[]): string {
  return paths.map((p) => `'${p.replace(/'/g, `'\\''`)}'`).join(' ');
}

function resolveUnpublishedHandoverTime(tag: string, deps: CadenceHandoverDeps): Date | null {
  if (!deps.remoteTagExists(tag)) return null;
  const state = deps.releaseState(tag);
  if (state === 'published') return null;
  if (state === 'draft') {
    deps.log(`The GitHub Release of ${tag} is a draft — left alone.`);
    return null;
  }
  const now = deps.now ? deps.now() : new Date();
  const age = now.getTime() - Date.parse(deps.tagCreatedIso(tag) ?? '');
  if (!(age > TAG_PUBLISH_GRACE_MS)) {
    deps.log(`Tag ${tag} has no GitHub Release yet and is not known to be older than 30 minutes — it may still be publishing.`);
    return null;
  }
  return now;
}

/**
 * ADR-063 M8: a pushed tag whose publish failed goes to the `publish` job of this run. A new cut goes first, since a tag
 * that can never publish must not block later releases, so `cut` only names the version it leaves behind.
 */
export function handOverUnpublished(tag: string, cut: string | null, args: CliArgs, deps: CadenceHandoverDeps): void {
  const now = resolveUnpublishedHandoverTime(tag, deps);
  if (!now) return;
  if (cut) {
    deps.log(`Tag ${tag} is left without a GitHub Release: ${cut} was cut instead.`);
    return;
  }
  if (shouldSkipCadenceForParisSunday(now, args.force)) {
    deps.log(`Tag ${tag} has no GitHub Release — Europe/Paris is Sunday, so a later run publishes it.`);
    return;
  }
  deps.log(`Tag ${tag} has no GitHub Release — handing it to the publish job.`);
  deps.reportUnpublished(tag);
}

function shouldSkipBeforeEvaluation(
  args: CliArgs,
  headSubject: string,
  pendingShipped: number,
  deps: Pick<CadenceLogDeps, 'log'> & Pick<CadenceClockEnvDeps, 'now'>,
): boolean {
  const now = deps.now ? deps.now() : new Date();
  if (shouldSkipCadenceForParisSunday(now, args.force)) {
    deps.log('Europe/Paris is Sunday — skipping cadence cut (no Sunday work).');
    return true;
  }
  if (headHasSkipRelease(headSubject) && pendingShipped < CADENCE_THRESHOLD) {
    deps.log(
      `HEAD contains [skip release] and only ${pendingShipped} shipped PR(s) are pending (threshold ${CADENCE_THRESHOLD}) — skipping cadence cut.`,
    );
    return true;
  }
  return false;
}

function hasResumablePreparedCommit(
  commits: CutContext['commits'],
  latestTag: string | null,
  pkgVersion: string,
  deps: CadencePreparedCheckDeps,
): boolean {
  return commits.some((c) => {
    const preparedTag = orphanReleaseTag(c.subject);
    if (preparedTag === null || !isAlreadyPreparedCadenceRelease(preparedTag, preparedTag.slice(1), latestTag, deps)) {
      return false;
    }
    // Only when a fresh cut would produce this same tag: a later PR that raises the bump must not
    // turn the resume into an unintended new release, so the normal interval gate decides instead.
    const recomputed = nextCutVersion(versionFromTag(latestTag, pkgVersion), pkgVersion, commits).version;
    return `v${recomputed}` === preparedTag;
  });
}

function evaluateCutGates(deps: CadenceEvaluateDeps & CadenceLogDeps, gateForce: boolean): CadenceEvaluation | null {
  const first = evaluateCadence(deps, gateForce);
  if (!first.decision.cut) {
    deps.log(`No cut (${first.decision.class}): ${first.decision.reason}`);
    return null;
  }
  if (!first.anchor.latestTag) {
    abortCadence(deps, 'No v* tag found — refusing to cut. Create a baseline release first.');
  }
  if (!first.freshness.ok) {
    deps.log(`Verify freshness not satisfied: ${first.freshness.reason} — skipping cadence cut.`);
    return null;
  }
  const second = evaluateCadence(deps, gateForce);
  if (!second.decision.cut) {
    deps.log(
      `Post-lock re-check: ${second.decision.class} — ${second.decision.reason}; another run may have released.`,
    );
    return null;
  }
  if (!second.freshness.ok) {
    deps.log(
      `Post-lock re-check: Verify freshness not satisfied: ${second.freshness.reason} — skipping cadence cut.`,
    );
    return null;
  }
  return second;
}

async function prepareAndCommitArtifacts(
  tag: string,
  args: CliArgs,
  deps: CadencePrepareDeps & Pick<CadenceGitPublishDeps, 'git'>,
): Promise<boolean> {
  if (deps.notesExist(tag)) {
    abortCadence(deps, `Release notes already exist: .github/releases/${tag}.md`);
  }
  const prepared = await prepareCadenceRelease(args, deps, { skipPolicyCheck: true });
  if (!prepared) return false;

  try {
    deps.git(`git add ${quotedGitPaths(releaseCommitPaths(prepared))}`);
    deps.git(`git commit -m "${releasePrepareSubject(prepared)}"`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    abortCadence(deps, `Failed to commit release artifacts: ${message}`);
  }
  return true;
}

async function executeReleaseCut(
  second: CadenceEvaluation,
  args: CliArgs,
  deps: CadencePrepareDeps & CadenceTagPushDeps,
): Promise<string | null> {
  const allCommits = deps.pendingCommits(second.anchor.latestTag);
  const { version, tag } = resolveTargetRelease(second.anchor, allCommits, deps.readPkgVersion());
  let tagRev: string | undefined;
  if (isAlreadyPreparedCadenceRelease(tag, version, second.anchor.latestTag, deps)) {
    tagRev = allCommits.find((c) => c.subject === releasePrepareSubject(tag))?.sha;
    deps.log(`Resuming already-prepared release ${tag} — skipping prepare and commit.`);
  } else if (!(await prepareAndCommitArtifacts(tag, args, deps))) {
    return null;
  }

  if (!tagAndPush(tag, deps, tagRev)) return null;

  deps.log('');
  deps.log(`✓ Release ${tag} cut — existing release.yml will publish the GitHub Release`);
  deps.log(`  Policy: ${second.decision.class} — ${second.decision.reason} (threshold ${CADENCE_THRESHOLD})`);
  return tag;
}

/** The tag this run pushed, or null when it cut nothing. */
async function attemptCut(
  args: CliArgs,
  deps: ReleaseCadenceDeps,
  headSubject: string,
  latestTag: string | null,
): Promise<string | null> {
  const commits = deps.pendingCommits(latestTag);
  const pendingShipped = pendingCommitsForCut(commits).length;
  const pkgVersion = deps.readPkgVersion();
  const tagVersion = latestTag ? versionFromTag(latestTag, pkgVersion) : null;
  const ctx: CutContext = { commits, pendingShipped, pkgVersion, headSubject, latestTag, deps };

  const m8 = detectCutState({
    latestTag,
    latestTagVersion: tagVersion,
    manifestVersion: pkgVersion,
    headSubject,
    localTagExists: (t) => deps.tagExists(t),
    remoteTagExists: (t) => deps.remoteTagExists(t),
    releaseExists: (t) => deps.releaseState(t) === 'published',
    notesExist: (t) => deps.notesExist(t),
    openPendingCount: pendingShipped,
  });

  deps.log(`M8 cut state: ${m8}`);
  const m8Result = await dispatchM8State(m8, ctx);
  if (m8Result.handled) return m8Result.tag;

  const headOrphan = resumeHeadOrphan(headSubject, deps);
  if (headOrphan.handled) return headOrphan.tag;

  if (shouldSkipBeforeEvaluation(args, headSubject, pendingShipped, deps)) return null;

  // An untagged prepared release always resumes: its notes and version bump are already on main,
  // so the interval gate (which a forced below-threshold cut never met) must not strand it.
  const gateForce = args.force || hasResumablePreparedCommit(commits, latestTag, pkgVersion, deps);
  const second = evaluateCutGates(deps, gateForce);
  if (!second) return null;

  return executeReleaseCut(second, args, deps);
}

export async function cutRelease(args: CliArgs, deps: ReleaseCadenceDeps): Promise<void> {
  if (!cadenceEnvAllowsCut(deps.env)) {
    deps.log("RELEASE_CADENCE_ENABLED is 'false' (kill switch) — skipping cadence cut.");
    return;
  }

  deps.configureGitIdentity();

  const headSubject = deps.git('git log -1 --format=%s');
  const latestTag = deps.latestVTag();
  const prepared = orphanReleaseTag(headSubject);
  const earlierTag = prepared && deps.remoteTagExists(prepared) ? prepared : latestTag;

  const cut = await attemptCut(args, deps, headSubject, latestTag);
  if (!earlierTag) return;
  try {
    handOverUnpublished(earlierTag, cut, args, deps);
  } catch (error) {
    // The new tag is on origin: failing here would keep it from being published too.
    if (!cut) throw error;
    deps.log(`Could not tell whether ${earlierTag} has a GitHub Release: ${error instanceof Error ? error.message : String(error)}`);
  }
}
