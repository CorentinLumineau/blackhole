import {
  CADENCE_THRESHOLD,
  decideCut,
  evaluateFreshness,
  nextCutVersion,
  pendingCommitsForCut,
  pendingToMergedPr,
  type PendingCommit,
} from '../release-policy.ts';
import {
  buildDeterministicNotes,
  releasePrepareSubject,
  shouldSkipCadenceForParisSunday,
  type MergedPr,
} from '../release-cadence.ts';
import {
  abortCadence,
  type CadenceAnchor,
  type CadenceEvaluateDeps,
  type CadenceEvaluation,
  type CadenceJsonStatus,
  type CadenceLogDeps,
  type CadencePrepareDeps,
  type CadencePreparedCheckDeps,
  type CadenceQueryDeps,
  type CadenceReleaseStateDeps,
  type CadencePrepareWriteDeps,
  type CliArgs,
} from './deps.ts';

export function versionFromTag(tag: string | null, pkgVersion: string): string {
  if (!tag) return pkgVersion;
  return tag.startsWith('v') ? tag.slice(1) : tag;
}

export function resolveTargetRelease(anchor: CadenceAnchor, commits: PendingCommit[], pkgVersion: string) {
  const { bump, version } = nextCutVersion(anchor.baseVersion, pkgVersion, commits);
  return { bump, version, tag: `v${version}` };
}

function evaluateFreshnessSafe(
  deps: Pick<CadenceQueryDeps, 'listVerifyRuns' | 'isAncestor'>,
  tip: string,
): ReturnType<typeof evaluateFreshness> {
  try {
    return evaluateFreshness(deps.listVerifyRuns(), (runSha) => deps.isAncestor(runSha, tip));
  } catch (err) {
    return {
      ok: false,
      sha: null,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export function evaluateCadence(deps: CadenceEvaluateDeps, force: boolean): CadenceEvaluation {
  const latestTag = deps.latestVTag();
  const commits = deps.pendingCommits(latestTag);
  const pkgVersion = deps.readPkgVersion();
  const baseVersion = versionFromTag(latestTag, pkgVersion);
  const batch = pendingCommitsForCut(commits);
  const anchor: CadenceAnchor = {
    count: batch.length,
    latestTag,
    prs: batch.map(pendingToMergedPr),
    baseVersion,
  };

  const since = latestTag ? deps.tagDateIso(latestTag) : null;
  const lastTagAt = since ? new Date(since) : null;
  const freshness = evaluateFreshnessSafe(deps, deps.headSha());
  const decision = decideCut({
    commits,
    now: deps.now ? deps.now() : new Date(),
    lastTagAt,
    force,
    freshness,
    isVerified: deps.isVerified,
    intervalOnly: true,
  });

  let proposedTag: string | null = null;
  let proposedBump: string | null = null;
  if (decision.cut && latestTag) {
    const { bump, version } = nextCutVersion(baseVersion, pkgVersion, commits);
    proposedTag = `v${version}`;
    proposedBump = bump;
  }

  return { anchor, decision, freshness, proposedTag, proposedBump };
}

function logDryRunText(status: CadenceJsonStatus, parisSunday: boolean, log: (msg: string) => void): void {
  log('Release cadence status (dry-run):');
  log(`  Class: ${status.class} (${status.reason})`);
  log(`  Pending shipped PRs since ${status.latestTag ?? 'beginning'}: ${status.pending}`);
  log(`  Threshold: ${CADENCE_THRESHOLD}`);
  log(`  Would cut release: ${status.cut ? 'yes' : 'no'}`);
  if (!status.freshness.ok) log(`  Verify freshness not satisfied: ${status.freshness.reason}`);
  if (parisSunday) log('  Europe/Paris is Sunday — automatic cut skipped (no Sunday work).');
  if (status.proposedTag) log(`  Proposed tag: ${status.proposedTag} (${status.proposedBump})`);
  if (status.pending === 0) log('  Nothing to release.');
}

export async function dryRunStatus(
  args: CliArgs,
  deps: CadenceEvaluateDeps & Pick<CadenceLogDeps, 'log'>,
): Promise<CadenceJsonStatus> {
  const evald = evaluateCadence(deps, args.force);
  const now = deps.now ? deps.now() : new Date();
  const parisSunday = shouldSkipCadenceForParisSunday(now, args.force);
  const wouldCut = evald.decision.cut && evald.freshness.ok && !parisSunday;

  const status: CadenceJsonStatus = {
    class: evald.decision.class,
    cut: wouldCut,
    reason: evald.decision.reason,
    pending: evald.decision.pending,
    freshness: evald.freshness,
    latestTag: evald.anchor.latestTag,
    proposedTag: wouldCut ? evald.proposedTag : null,
    proposedBump: wouldCut ? evald.proposedBump : null,
    threshold: CADENCE_THRESHOLD,
  };

  if (args.json) {
    deps.log(JSON.stringify(status, null, 2));
  } else {
    logDryRunText(status, parisSunday, deps.log);
  }
  return status;
}

function notesForBatch(tag: string, prs: MergedPr[], deps: Pick<CadenceLogDeps, 'log'>): string {
  const notes = buildDeterministicNotes(tag, prs);
  deps.log(`Deterministic release notes for ${tag}`);
  return notes;
}

/** True when a prior cadence run already committed notes and bumped package.json on main without pushing the tag. */
export function isAlreadyPreparedCadenceRelease(
  tag: string,
  version: string,
  latestTag: string | null,
  deps: CadencePreparedCheckDeps,
): boolean {
  return (
    !deps.tagExists(tag) &&
    !deps.remoteTagExists(tag) &&
    deps.notesExist(tag) &&
    deps.readPkgVersion() === version &&
    deps.pendingCommits(latestTag).some((c) => c.subject === releasePrepareSubject(tag))
  );
}

function assertReleaseNotYetPrepared(
  tag: string,
  deps: Pick<CadenceLogDeps, 'error'> &
    Pick<CadenceReleaseStateDeps, 'tagExists' | 'remoteTagExists'> &
    Pick<CadencePrepareWriteDeps, 'notesExist'>,
): void {
  if (deps.tagExists(tag) || deps.remoteTagExists(tag)) {
    abortCadence(deps, `Tag ${tag} already exists. Refusing to retag.`);
  }
  if (deps.notesExist(tag)) {
    abortCadence(deps, `Release notes already exist: .github/releases/${tag}.md`);
  }
}

export async function prepareCadenceRelease(
  args: CliArgs,
  deps: CadencePrepareDeps,
  opts: { skipPolicyCheck?: boolean } = {},
): Promise<string | null> {
  const evald = evaluateCadence(deps, args.force);
  if (evald.anchor.prs.length === 0 && evald.decision.class === 'none') {
    deps.log('Nothing to release.');
    return null;
  }
  if (!opts.skipPolicyCheck && !evald.decision.cut) {
    deps.log(`No cut: ${evald.decision.class} — ${evald.decision.reason}`);
    return null;
  }
  if (!opts.skipPolicyCheck && !evald.freshness.ok) {
    deps.log(`Verify freshness not satisfied: ${evald.freshness.reason} — skipping prepare.`);
    return null;
  }
  if (!evald.anchor.latestTag) {
    abortCadence(deps, 'No v* tag found — refusing to prepare. Create a baseline release first.');
  }

  const commits = deps.pendingCommits(evald.anchor.latestTag);
  const pkgVersion = deps.readPkgVersion();
  const { bump, version, tag } = resolveTargetRelease(evald.anchor, commits, pkgVersion);

  assertReleaseNotYetPrepared(tag, deps);

  const notes = notesForBatch(tag, evald.anchor.prs, deps);
  deps.writeNotes(tag, notes);
  deps.bumpVersionAndBuild(version);
  deps.log(`Prepared release ${tag} (${bump})`);
  deps.log(`  Pending PRs covered by the notes: ${evald.anchor.count}`);
  return tag;
}
