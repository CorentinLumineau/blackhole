import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { runGh, runGhApi } from './lib/forge-adapter/cli.ts';
import { readJsonFile } from './lib/fs.ts';
import { gitExecGuard } from './lib/git-network.ts';
import {
  CADENCE_THRESHOLD,
  decideCut,
  detectCutState,
  evaluateFreshness,
  FIRST_PARENT_LOG_FORMAT,
  nextCutVersion,
  parseFirstParentLog,
  pendingCommitsForCut,
  pendingToMergedPr,
  TAG_PUBLISH_GRACE_MS,
  type CutClass,
  type CutDecision,
  type PendingCommit,
  type VerifyRun,
} from './lib/release-policy.ts';
import {
  buildDeterministicNotes,
  cadenceEnvAllowsCut,
  headHasSkipRelease,
  orphanReleaseTag,
  releasePrepareSubject,
  shouldSkipCadenceForParisSunday,
  TRACKING_ISSUE_TITLE,
  type MergedPr,
} from './lib/release-cadence.ts';
import { isAncestor } from './lib/stack-merge.ts';
import {
  bumpVersionAndBuild as bumpPackageVersionAndBuild,
  MANIFEST_PATHS,
  pushRelease,
  remoteTagExists,
  tagRelease,
  validateRelease,
  type ReleaseDeps,
} from './release.ts';

export { CADENCE_THRESHOLD };

/**
 * ADR-063 M2: the newest completed Verify run on `main` is green and an ancestor of the tip.
 */
export function verifyFreshness(
  listRuns: () => VerifyRun[],
  reachesTip: (runSha: string) => boolean,
  log: (msg: string) => void,
): boolean {
  try {
    const freshness = evaluateFreshness(listRuns(), reachesTip);
    if (!freshness.ok) log(`Verify freshness not met: ${freshness.reason}`);
    return freshness.ok;
  } catch (err) {
    log(`Verify freshness could not be determined: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** ADR-063 M2: a commit is verified when it is an ancestor of the newest green Verify run. */
export function commitVerified(
  listRuns: () => VerifyRun[],
  isAncestorOf: (commitSha: string, greenSha: string) => boolean,
  sha: string,
  log: (msg: string) => void,
): boolean {
  try {
    const green = evaluateFreshness(listRuns(), () => true);
    if (!green.ok || green.sha === null) {
      log(`Commit ${sha} not verified: ${green.reason}`);
      return false;
    }
    const covered = isAncestorOf(sha, green.sha);
    if (!covered) log(`Commit ${sha} not verified: not an ancestor of green run ${green.sha}`);
    return covered;
  } catch (err) {
    log(`Commit ${sha} verification could not be determined: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

const root = path.resolve(import.meta.dirname, '..');

export type CliArgs = {
  prepare: boolean;
  cut: boolean;
  force: boolean;
  json: boolean;
};

export type CadenceAnchor = {
  count: number;
  latestTag: string | null;
  prs: MergedPr[];
  baseVersion: string;
};

export type CadenceJsonStatus = {
  class: CutClass;
  cut: boolean;
  reason: string;
  pending: number;
  freshness: { ok: boolean; sha: string | null; reason: string };
  latestTag: string | null;
  proposedTag: string | null;
  proposedBump: string | null;
  threshold: number;
};

/** `draft` is a release someone may be holding, so it is neither published nor missing. */
export type ReleaseState = 'published' | 'draft' | 'none';

/** The tag reads throw when git fails: `null` and `false` only ever mean absent, so the cut never runs on a guess. */
export type ReleaseCadenceDeps = {
  env: NodeJS.ProcessEnv;
  git: (cmd: string) => string;
  exec: (cmd: string) => string;
  log: (msg: string) => void;
  error: (msg: string) => void;
  pendingCommits: (latestTag: string | null) => PendingCommit[];
  listVerifyRuns: () => VerifyRun[];
  latestVTag: () => string | null;
  tagDateIso: (tag: string) => string | null;
  /** When the tag itself was made. `tagDateIso` gives its commit's date, which is older for a tag set later. */
  tagCreatedIso: (tag: string) => string | null;
  tagExists: (tag: string) => boolean;
  remoteTagExists: (tag: string) => boolean;
  releaseState: (tag: string) => ReleaseState;
  /** Hands a tag to the workflow's `publish` job. */
  reportUnpublished: (tag: string) => void;
  isVerified: (sha: string) => boolean;
  headSha: () => string;
  readPkgVersion: () => string;
  writeNotes: (tag: string, markdown: string) => void;
  notesExist: (tag: string) => boolean;
  bumpVersionAndBuild: (version: string) => void;
  validateRelease: (tag: string) => void;
  tagRelease: (tag: string, rev?: string) => void;
  /** False when main moved during the cut and nothing was pushed. */
  pushRelease: (tag: string) => boolean;
  configureGitIdentity: () => void;
  now?: () => Date;
};

function usage(): never {
  console.log(`Usage:
  bun run release-cadence                          Dry-run status (default)
  bun run release-cadence --json                   Machine-readable dry-run
  bun run release-cadence --prepare                Write pending notes + bump + build
  bun run release-cadence --cut                    CI: gate → notes → commit → tag → push
  bun run release-cadence --cut --force            Cut when pending < ${CADENCE_THRESHOLD} (maintainer emergency)

Threshold is CADENCE_THRESHOLD = ${CADENCE_THRESHOLD}; decideCut (interval only) cuts on batch or force. Existing .github/workflows/release.yml
publishes the GitHub Release from the annotated tag — this command never creates one itself.`);
  process.exit(1);
}

export function parseCadenceArgs(argv: string[]): CliArgs {
  if (argv.includes('-h') || argv.includes('--help')) usage();
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['cut', 'force', 'json', 'prepare', 'help']);
  if (unknown.length > 0) {
    console.error(`Unknown argument: --${unknown[0]}`);
    usage();
  }
  return {
    prepare: flags.prepare === true,
    cut: flags.cut === true,
    force: flags.force === true,
    json: flags.json === true,
  };
}

export function releaseCommitPaths(tag: string): string[] {
  return [`.github/releases/${tag}.md`, 'package.json', ...MANIFEST_PATHS.map((m) => m.path)];
}

function notesPath(repoRoot: string, tag: string): string {
  return path.join(repoRoot, '.github', 'releases', `${tag}.md`);
}

function defaultGit(cmd: string): string {
  return execSync(cmd, { cwd: root, encoding: 'utf-8', ...gitExecGuard(cmd) }).trim();
}

function repoSlug(env: NodeJS.ProcessEnv, git: (cmd: string) => string): string {
  if (env.GITHUB_REPOSITORY) return env.GITHUB_REPOSITORY;
  const remote = git('git remote get-url origin');
  const match = /github\.com[:/](.+?)(?:\.git)?$/.exec(remote);
  if (!match) throw new Error(`Cannot parse GitHub repo from remote: ${remote}`);
  return match[1];
}

export function parseLatestVTagList(tagList: string): string | null {
  const tags = tagList
    .split('\n')
    .map((line) => line.trim())
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  return tags[0] ?? null;
}

function defaultPendingCommits(git: (cmd: string) => string, latestTag: string | null): PendingCommit[] {
  const range = latestTag ? ` ${latestTag}..HEAD` : '';
  return parseFirstParentLog(
    git(`git log --first-parent --name-only --format=${FIRST_PARENT_LOG_FORMAT}${range}`),
  );
}

function ghErrorText(err: unknown): string {
  const e = err as { message?: unknown; stderr?: unknown };
  return `${String(e?.message ?? '')} ${String(e?.stderr ?? '')}`;
}

/** Any gh failure other than not-found rethrows so the cut fails closed. */
export function releaseStateVia(run: (cmd: string) => string, tag: string): ReleaseState {
  try {
    return run(`gh release view ${tag} --json isDraft --jq .isDraft`).trim() === 'false' ? 'published' : 'draft';
  } catch (err) {
    if (/release not found/i.test(ghErrorText(err))) return 'none';
    throw err;
  }
}

function defaultRunGh(cmd: string): string {
  const tokens = cmd.trim().split(/\s+/);
  if (tokens[0] !== 'gh' || tokens.length < 2) {
    throw new Error(`defaultRunGh expects a gh command, got: ${cmd}`);
  }
  const args = tokens.slice(1);
  const result = runGh(args, { cwd: root });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const message = result.stderr.trim() || result.stdout.trim() || `gh ${args.join(' ')} failed (exit ${result.status})`;
    throw Object.assign(new Error(message), { stderr: result.stderr, stdout: result.stdout, status: result.status });
  }
  return result.stdout;
}

type GhVerifyRun = { status?: string; conclusion?: string | null; head_sha?: string };

function listVerifyRuns(git: (cmd: string) => string, env: NodeJS.ProcessEnv): VerifyRun[] {
  const repo = repoSlug(env, git);
  const endpoint = `repos/${repo}/actions/workflows/verify.yml/runs?branch=main&event=push&status=completed&per_page=30`;
  const result = runGhApi('GET', endpoint);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `gh api ${endpoint} failed (exit ${result.status})`);
  }
  const parsed = JSON.parse(result.stdout) as { workflow_runs?: GhVerifyRun[] };
  return (parsed.workflow_runs ?? []).map((r) => ({
    status: r.status ?? '',
    conclusion: r.conclusion ?? null,
    headSha: r.head_sha ?? '',
  }));
}

function defaultCommitVerified(sha: string, git: (cmd: string) => string, env: NodeJS.ProcessEnv): boolean {
  return commitVerified(
    () => listVerifyRuns(git, env),
    (commitSha, greenSha) => isAncestor(root, commitSha, greenSha),
    sha,
    () => undefined,
  );
}

function versionFromTag(tag: string | null, pkgVersion: string): string {
  if (!tag) return pkgVersion;
  return tag.startsWith('v') ? tag.slice(1) : tag;
}

export type CadenceEvaluation = {
  anchor: CadenceAnchor;
  decision: CutDecision;
  freshness: ReturnType<typeof evaluateFreshness>;
  proposedTag: string | null;
  proposedBump: string | null;
};

function evaluateCadence(deps: ReleaseCadenceDeps, force: boolean): CadenceEvaluation {
  const latestTag = deps.latestVTag();
  const commits = deps.pendingCommits(latestTag);
  const pkgVersion = deps.readPkgVersion();
  const baseVersion = versionFromTag(latestTag, pkgVersion);
  const batch = pendingCommitsForCut(commits);
  const prs = batch.map(pendingToMergedPr);
  const anchor: CadenceAnchor = {
    count: batch.length,
    latestTag,
    prs,
    baseVersion,
  };

  const since = latestTag ? deps.tagDateIso(latestTag) : null;
  const lastTagAt = since ? new Date(since) : null;
  const tip = deps.headSha();
  let freshness: ReturnType<typeof evaluateFreshness>;
  try {
    freshness = evaluateFreshness(deps.listVerifyRuns(), (runSha) => isAncestor(root, runSha, tip));
  } catch (err) {
    freshness = {
      ok: false,
      sha: null,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
  const decision = decideCut({
    commits,
    now: deps.now?.() ?? new Date(),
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

function writeNotesFile(repoRoot: string, tag: string, markdown: string): void {
  const dest = notesPath(repoRoot, tag);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, markdown.endsWith('\n') ? markdown : `${markdown}\n`, 'utf-8');
}

export function createDefaultReleaseCadenceDeps(
  repoRoot = root,
  runGh: (cmd: string) => string = defaultRunGh,
  git: (cmd: string) => string = defaultGit,
): ReleaseCadenceDeps {
  const releaseDeps: ReleaseDeps = { execGit: git };
  return {
    env: process.env,
    git,
    exec: git,
    log: (msg) => console.log(msg),
    error: (msg) => console.error(msg),
    pendingCommits: (latestTag) => defaultPendingCommits(git, latestTag),
    listVerifyRuns: () => listVerifyRuns(git, process.env),
    latestVTag: () => parseLatestVTagList(git("git tag -l 'v*' --sort=-version:refname")),
    tagDateIso: (tag) => git(`git log -1 --format=%cI ${tag}`) || null,
    tagCreatedIso: (tag) => git(`git for-each-ref --format='%(creatordate:iso-strict)' refs/tags/${tag}`) || null,
    tagExists: (tag) => git(`git tag -l ${tag}`).trim().length > 0,
    remoteTagExists: (tag) => remoteTagExists(git, tag),
    releaseState: (tag) => releaseStateVia(runGh, tag),
    reportUnpublished: (tag) => {
      if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `unpublished=${tag}\n`);
    },
    isVerified: (sha) => defaultCommitVerified(sha, git, process.env),
    headSha: () => git('git rev-parse HEAD'),
    readPkgVersion: () => {
      const pkg = readJsonFile(path.join(repoRoot, 'package.json'), 'package.json') as { version: string };
      return pkg.version;
    },
    writeNotes: (tag, markdown) => writeNotesFile(repoRoot, tag, markdown),
    notesExist: (tag) => fs.existsSync(notesPath(repoRoot, tag)),
    bumpVersionAndBuild: (version) => bumpPackageVersionAndBuild(repoRoot, version),
    validateRelease: (tag) => validateRelease(repoRoot, tag, { allowDirty: true, deps: releaseDeps }),
    tagRelease: (tag, rev) => tagRelease(repoRoot, tag, releaseDeps, rev),
    pushRelease: (tag) => pushRelease(repoRoot, tag, releaseDeps),
    configureGitIdentity: () => {
      if (process.env.CI === 'true') {
        execSync('git config user.name "github-actions[bot]"', { cwd: repoRoot });
        execSync('git config user.email "github-actions[bot]@users.noreply.github.com"', { cwd: repoRoot });
      }
    },
    now: () => new Date(),
  };
}

function quotedGitPaths(paths: string[]): string {
  return paths.map((p) => `'${p.replace(/'/g, `'\\''`)}'`).join(' ');
}

export async function dryRunStatus(args: CliArgs, deps: ReleaseCadenceDeps): Promise<CadenceJsonStatus> {
  const evald = evaluateCadence(deps, args.force);
  const now = deps.now?.() ?? new Date();
  const parisSunday = shouldSkipCadenceForParisSunday(now, args.force);
  const wouldCut = evald.decision.cut && !parisSunday;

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
    deps.log('Release cadence status (dry-run):');
    deps.log(`  Class: ${status.class} (${status.reason})`);
    deps.log(`  Pending shipped PRs since ${evald.anchor.latestTag ?? 'beginning'}: ${status.pending}`);
    deps.log(`  Threshold: ${CADENCE_THRESHOLD}`);
    deps.log(`  Would cut release: ${wouldCut ? 'yes' : 'no'}`);
    if (parisSunday) deps.log('  Europe/Paris is Sunday — automatic cut skipped (no Sunday work).');
    if (status.proposedTag) {
      deps.log(`  Proposed tag: ${status.proposedTag} (${status.proposedBump})`);
    }
    if (status.pending === 0) deps.log('  Nothing to release.');
  }
  return status;
}

function notesForBatch(tag: string, prs: MergedPr[], deps: ReleaseCadenceDeps): string {
  const notes = buildDeterministicNotes(tag, prs);
  deps.log(`Deterministic release notes for ${tag}`);
  return notes;
}

function resolveTargetRelease(anchor: CadenceAnchor, commits: PendingCommit[], pkgVersion: string) {
  const { bump, version } = nextCutVersion(anchor.baseVersion, pkgVersion, commits);
  return { bump, version, tag: `v${version}` };
}

/** True when a prior cadence run already committed notes and bumped package.json on main without pushing the tag. */
export function isAlreadyPreparedCadenceRelease(
  tag: string,
  version: string,
  latestTag: string | null,
  deps: ReleaseCadenceDeps,
): boolean {
  return (
    !deps.tagExists(tag) &&
    !deps.remoteTagExists(tag) &&
    deps.notesExist(tag) &&
    deps.readPkgVersion() === version &&
    deps.pendingCommits(latestTag).some((c) => c.subject === releasePrepareSubject(tag))
  );
}

export async function prepareCadenceRelease(
  args: CliArgs,
  deps: ReleaseCadenceDeps,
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
  if (!evald.anchor.latestTag) {
    deps.error('No v* tag found — refusing to prepare. Create a baseline release first.');
    process.exit(1);
  }

  const commits = deps.pendingCommits(evald.anchor.latestTag);
  const pkgVersion = deps.readPkgVersion();
  const { bump, version, tag } = resolveTargetRelease(evald.anchor, commits, pkgVersion);

  if (deps.tagExists(tag) || deps.remoteTagExists(tag)) {
    deps.error(`Tag ${tag} already exists. Refusing to retag.`);
    process.exit(1);
  }

  if (deps.notesExist(tag)) {
    deps.error(`Release notes already exist: .github/releases/${tag}.md`);
    process.exit(1);
  }

  const notes = notesForBatch(tag, evald.anchor.prs, deps);
  deps.writeNotes(tag, notes);
  deps.bumpVersionAndBuild(version);
  deps.log(`Prepared release ${tag} (${bump})`);
  deps.log(`  Pending PRs covered by the notes: ${evald.anchor.count}`);
  return tag;
}

/** The tag once it is on origin, or null when main moved during the cut. */
function tagAndPush(tag: string, deps: ReleaseCadenceDeps, rev?: string): string | null {
  deps.validateRelease(tag);

  try {
    deps.tagRelease(tag, rev);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.error(`Failed to create tag ${tag}: ${message}`);
    process.exit(1);
  }

  try {
    if (deps.pushRelease(tag)) return tag;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.error(`git push failed for tag ${tag}: ${message}`);
    try {
      deps.git(`git tag -d ${tag}`);
      deps.error(`Deleted local tag ${tag} — no manual cleanup needed.`);
    } catch {
      // Tag may already be gone.
    }
    process.exit(1);
  }
  // Must not fail unnoticed: the workflow publishes any tag that is new in this checkout.
  deps.git(`git tag -d ${tag}`);
  // An annotation in CI: the run ends green, and a forced cut below the threshold is not made up for by a later run.
  const annotation = deps.env.CI === 'true' ? '::warning title=Release cut superseded::' : '';
  deps.log(`${annotation}main moved while ${tag} was being cut, so nothing was pushed. A later run cuts from the new tip once a cut is due. If you forced this cut, start it again.`);
  return null;
}

async function tagReleaseOnceOrFail(tag: string, deps: ReleaseCadenceDeps, rev?: string): Promise<string | null> {
  try {
    return tagAndPush(tag, deps, rev);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.error(`Tagging refused for ${tag}: ${message} — tracking issue: ${TRACKING_ISSUE_TITLE}`);
    process.exit(1);
  }
}

/**
 * ADR-063 M8: a pushed tag whose publish failed goes to the `publish` job of this run. A new cut goes first, since a tag
 * that can never publish must not block later releases, so `cut` only names the version it leaves behind.
 */
function handOverUnpublished(tag: string, cut: string | null, args: CliArgs, deps: ReleaseCadenceDeps): void {
  if (!deps.remoteTagExists(tag)) return;
  const state = deps.releaseState(tag);
  if (state === 'published') return;
  if (state === 'draft') {
    deps.log(`The GitHub Release of ${tag} is a draft — left alone.`);
    return;
  }
  const now = deps.now?.() ?? new Date();
  const age = now.getTime() - Date.parse(deps.tagCreatedIso(tag) ?? '');
  if (!(age > TAG_PUBLISH_GRACE_MS)) {
    deps.log(`Tag ${tag} has no GitHub Release yet and is not known to be older than 30 minutes — it may still be publishing.`);
    return;
  }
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

/** The tag this run pushed, or null when it cut nothing. */
async function attemptCut(args: CliArgs, deps: ReleaseCadenceDeps, headSubject: string, latestTag: string | null): Promise<string | null> {
  const commits = deps.pendingCommits(latestTag);
  const pendingShipped = pendingCommitsForCut(commits).length;
  const pkgVersion = deps.readPkgVersion();
  const tagVersion = latestTag ? versionFromTag(latestTag, pkgVersion) : null;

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

  switch (m8) {
    case 'tag-without-release':
      return null;
    case 'conflict':
      deps.error('Manifest version disagrees with release tags — refusing to cut. Fix the repo state manually.');
      process.exit(1);
      break;
    case 'done': {
      const donePrepare = orphanReleaseTag(headSubject);
      if (
        donePrepare &&
        (deps.tagExists(donePrepare) || deps.remoteTagExists(donePrepare))
      ) {
        if (deps.releaseState(donePrepare) === 'published') {
          deps.log(`Release ${donePrepare} is already released (tag and GitHub Release exist) — nothing to cut.`);
          return null;
        }
        if (deps.remoteTagExists(donePrepare)) return null;
        const doneVer = versionFromTag(donePrepare, pkgVersion);
        if (doneVer && deps.notesExist(donePrepare) && deps.readPkgVersion() === doneVer) {
          deps.error('Tag already exists. Refusing to retag.');
          process.exit(1);
        }
        if (headHasSkipRelease(headSubject) && pendingShipped < CADENCE_THRESHOLD) {
          deps.log(
            `HEAD contains [skip release] and only ${pendingShipped} shipped PR(s) are pending (threshold ${CADENCE_THRESHOLD}) — skipping cadence cut.`,
          );
          return null;
        }
      }
      deps.error('Tag already exists. Refusing to retag.');
      process.exit(1);
      break;
    }
    case 'release-commit-without-tag': {
      const orphan = orphanReleaseTag(headSubject);
      if (orphan) {
        deps.log(`M8: tagging orphaned prepare commit as ${orphan}`);
        const rev = commits.find((c) => c.subject === releasePrepareSubject(orphan))?.sha;
        if (!(await tagReleaseOnceOrFail(orphan, deps, rev))) return null;
        deps.log('');
        deps.log(`✓ Release ${orphan} cut — existing release.yml will publish the GitHub Release`);
        return orphan;
      }
      break;
    }
    case 'nothing-pending':
      break;
    default: {
      const exhaustive: never = m8;
      throw new Error(`Unhandled cut state: ${exhaustive}`);
    }
  }

  const orphan = orphanReleaseTag(headSubject);
  if (orphan && !deps.tagExists(orphan) && !deps.remoteTagExists(orphan)) {
    deps.log(`Resuming orphaned release ${orphan}: release commit at HEAD has no tag.`);
    if (!tagAndPush(orphan, deps)) return null;
    deps.log('');
    deps.log(`✓ Release ${orphan} cut — existing release.yml will publish the GitHub Release`);
    return orphan;
  }

  const now = deps.now?.() ?? new Date();
  if (shouldSkipCadenceForParisSunday(now, args.force)) {
    deps.log('Europe/Paris is Sunday — skipping cadence cut (no Sunday work).');
    return null;
  }

  if (headHasSkipRelease(headSubject) && pendingShipped < CADENCE_THRESHOLD) {
    deps.log(
      `HEAD contains [skip release] and only ${pendingShipped} shipped PR(s) are pending (threshold ${CADENCE_THRESHOLD}) — skipping cadence cut.`,
    );
    return null;
  }

  // An untagged prepared release always resumes: its notes and version bump are already on main,
  // so the interval gate (which a forced below-threshold cut never met) must not strand it.
  const resumePrepared = commits.some((c) => {
    const preparedTag = orphanReleaseTag(c.subject);
    if (preparedTag === null || !isAlreadyPreparedCadenceRelease(preparedTag, preparedTag.slice(1), latestTag, deps)) {
      return false;
    }
    // Only when a fresh cut would produce this same tag: a later PR that raises the bump must not
    // turn the resume into an unintended new release, so the normal interval gate decides instead.
    const recomputed = nextCutVersion(versionFromTag(latestTag, pkgVersion), pkgVersion, commits).version;
    return `v${recomputed}` === preparedTag;
  });
  const gateForce = args.force || resumePrepared;

  const first = evaluateCadence(deps, gateForce);
  if (!first.decision.cut) {
    deps.log(`No cut (${first.decision.class}): ${first.decision.reason}`);
    return null;
  }
  if (!first.anchor.latestTag) {
    deps.error('No v* tag found — refusing to cut. Create a baseline release first.');
    process.exit(1);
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

  const allCommits = deps.pendingCommits(second.anchor.latestTag);
  const { version, tag } = resolveTargetRelease(second.anchor, allCommits, deps.readPkgVersion());
  let tagRev: string | undefined;
  if (isAlreadyPreparedCadenceRelease(tag, version, second.anchor.latestTag, deps)) {
    tagRev = allCommits.find((c) => c.subject === releasePrepareSubject(tag))?.sha;
    deps.log(`Resuming already-prepared release ${tag} — skipping prepare and commit.`);
  } else {
    if (deps.notesExist(tag)) {
      deps.error(`Release notes already exist: .github/releases/${tag}.md`);
      process.exit(1);
    }
    const prepared = await prepareCadenceRelease(args, deps, { skipPolicyCheck: true });
    if (!prepared) return null;

    try {
      deps.git(`git add ${quotedGitPaths(releaseCommitPaths(prepared))}`);
      deps.git(`git commit -m "${releasePrepareSubject(prepared)}"`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.error(`Failed to commit release artifacts: ${message}`);
      process.exit(1);
    }
  }

  if (!tagAndPush(tag, deps, tagRev)) return null;

  deps.log('');
  deps.log(`✓ Release ${tag} cut — existing release.yml will publish the GitHub Release`);
  deps.log(`  Policy: ${second.decision.class} — ${second.decision.reason} (threshold ${CADENCE_THRESHOLD})`);
  return tag;
}

async function main(): Promise<void> {
  const args = parseCadenceArgs(process.argv.slice(2));
  const deps = createDefaultReleaseCadenceDeps();

  if (args.cut) {
    await cutRelease(args, deps);
    return;
  }
  if (args.prepare) {
    const tag = await prepareCadenceRelease(args, deps);
    if (!tag) process.exit(0);
    return;
  }
  await dryRunStatus(args, deps);
}

if (import.meta.main) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
  });
}