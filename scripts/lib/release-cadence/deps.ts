import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import { parseFlags, unknownFlagKeys } from '../argv-flags.ts';
import { runGh } from '../forge-adapter/cli.ts';
import { readJsonFile } from '../fs.ts';
import { gitExecGuard } from '../git-network.ts';
import {
  CADENCE_THRESHOLD,
  evaluateFreshness,
  FIRST_PARENT_LOG_FORMAT,
  parseFirstParentLog,
  type CutClass,
  type CutDecision,
  type PendingCommit,
  type VerifyRun,
} from '../release-policy.ts';
import type { MergedPr } from '../release-cadence.ts';
import {
  bumpVersionAndBuild as bumpPackageVersionAndBuild,
  MANIFEST_PATHS,
  pushRelease,
  remoteTagExists,
  tagRelease,
  validateRelease,
  type ReleaseDeps,
} from '../../release.ts';
import { isAncestor } from '../stack-merge.ts';
import { defaultCommitVerified, listVerifyRuns } from './freshness.ts';

const DEFAULT_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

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

export type CadenceLogDeps = {
  log: (msg: string) => void;
  error: (msg: string) => void;
};

export type CadenceClockEnvDeps = {
  env: NodeJS.ProcessEnv;
  now?: () => Date;
};

export type CadenceQueryDeps = {
  pendingCommits: (latestTag: string | null) => PendingCommit[];
  listVerifyRuns: () => VerifyRun[];
  latestVTag: () => string | null;
  tagDateIso: (tag: string) => string | null;
  isVerified: (sha: string) => boolean;
  isAncestor: (ancestor: string, descendant: string) => boolean;
  headSha: () => string;
};

/** The tag reads throw when git fails: `null` and `false` only ever mean absent, so the cut never runs on a guess. */
export type CadenceReleaseStateDeps = {
  /** When the tag itself was made. `tagDateIso` gives its commit's date, which is older for a tag set later. */
  tagCreatedIso: (tag: string) => string | null;
  tagExists: (tag: string) => boolean;
  remoteTagExists: (tag: string) => boolean;
  releaseState: (tag: string) => ReleaseState;
  /** Hands a tag to the workflow's `publish` job. */
  reportUnpublished: (tag: string) => void;
  readPkgVersion: () => string;
};

export type CadencePrepareWriteDeps = {
  notesExist: (tag: string) => boolean;
  writeNotes: (tag: string, markdown: string) => void;
  bumpVersionAndBuild: (version: string) => void;
};

export type CadenceGitPublishDeps = {
  git: (cmd: string) => string;
  configureGitIdentity: () => void;
  validateRelease: (tag: string) => void;
  tagRelease: (tag: string, rev?: string) => void;
  /** False when main moved during the cut and nothing was pushed. */
  pushRelease: (tag: string) => boolean;
};

export type CadenceEvaluateDeps = CadenceQueryDeps &
  Pick<CadenceReleaseStateDeps, 'readPkgVersion'> &
  Pick<CadenceClockEnvDeps, 'now'>;

export type CadencePreparedCheckDeps = Pick<CadenceQueryDeps, 'pendingCommits'> &
  Pick<CadenceReleaseStateDeps, 'tagExists' | 'remoteTagExists' | 'readPkgVersion'> &
  Pick<CadencePrepareWriteDeps, 'notesExist'>;

export type CadencePrepareDeps = CadenceEvaluateDeps &
  CadenceLogDeps &
  Pick<CadenceReleaseStateDeps, 'tagExists' | 'remoteTagExists'> &
  CadencePrepareWriteDeps;

export type CadenceTagPushDeps = CadenceLogDeps &
  Pick<CadenceClockEnvDeps, 'env'> &
  Pick<CadenceGitPublishDeps, 'git' | 'validateRelease' | 'tagRelease' | 'pushRelease'>;

export type CadenceCutStateDeps = CadenceTagPushDeps &
  Pick<CadenceReleaseStateDeps, 'tagExists' | 'remoteTagExists' | 'releaseState' | 'readPkgVersion'> &
  Pick<CadencePrepareWriteDeps, 'notesExist'>;

export type CadenceHandoverDeps = Pick<CadenceLogDeps, 'log'> &
  Pick<CadenceClockEnvDeps, 'now'> &
  Pick<CadenceReleaseStateDeps, 'remoteTagExists' | 'releaseState' | 'tagCreatedIso' | 'reportUnpublished'>;

/** Full composed dependency bag for top-level release-cadence orchestration. */
export type ReleaseCadenceDeps = CadenceLogDeps &
  CadenceClockEnvDeps &
  CadenceQueryDeps &
  CadenceReleaseStateDeps &
  CadencePrepareWriteDeps &
  CadenceGitPublishDeps;

export type CadenceEvaluation = {
  anchor: CadenceAnchor;
  decision: CutDecision;
  freshness: ReturnType<typeof evaluateFreshness>;
  proposedTag: string | null;
  proposedBump: string | null;
};

export class CadenceAbortError extends Error {
  readonly exitCode: number;
  readonly alreadyLogged: boolean;
  readonly usageText?: string;

  constructor(
    message: string,
    opts: { exitCode?: number; alreadyLogged?: boolean; usageText?: string } = {},
  ) {
    super(message);
    this.name = 'CadenceAbortError';
    this.exitCode = opts.exitCode ?? 1;
    this.alreadyLogged = opts.alreadyLogged ?? false;
    this.usageText = opts.usageText;
  }
}

export function abortCadence(deps: Pick<CadenceLogDeps, 'error'>, message: string, exitCode = 1): never {
  deps.error(message);
  throw new CadenceAbortError(message, { exitCode, alreadyLogged: true });
}

export function formatCadenceUsage(): string {
  return `Usage:
  bun run release-cadence                          Dry-run status (default)
  bun run release-cadence --json                   Machine-readable dry-run
  bun run release-cadence --prepare                Write pending notes + bump + build
  bun run release-cadence --cut                    CI: gate → notes → commit → tag → push
  bun run release-cadence --cut --force            Cut when pending < ${CADENCE_THRESHOLD} (maintainer emergency)

Threshold is CADENCE_THRESHOLD = ${CADENCE_THRESHOLD}; decideCut (interval only) cuts on batch or force. Existing .github/workflows/release.yml
publishes the GitHub Release from the annotated tag — this command never creates one itself.`;
}

export function parseCadenceArgs(argv: string[]): CliArgs {
  if (argv.includes('-h') || argv.includes('--help')) {
    const usageText = formatCadenceUsage();
    throw new CadenceAbortError(usageText, { exitCode: 1, alreadyLogged: true, usageText });
  }
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['cut', 'force', 'json', 'prepare', 'help']);
  if (unknown.length > 0) {
    throw new CadenceAbortError(`Unknown argument: --${unknown[0]}`, {
      exitCode: 1,
      alreadyLogged: false,
      usageText: formatCadenceUsage(),
    });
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

function defaultGit(repoRoot: string, cmd: string): string {
  return execSync(cmd, { cwd: repoRoot, encoding: 'utf-8', ...gitExecGuard(cmd) }).trim();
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

function defaultRunGh(repoRoot: string, cmd: string): string {
  const tokens = cmd.trim().split(/\s+/);
  if (tokens[0] !== 'gh' || tokens.length < 2) {
    throw new Error(`defaultRunGh expects a gh command, got: ${cmd}`);
  }
  const args = tokens.slice(1);
  const result = runGh(args, { cwd: repoRoot });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const message = result.stderr.trim() || result.stdout.trim() || `gh ${args.join(' ')} failed (exit ${result.status})`;
    throw Object.assign(new Error(message), { stderr: result.stderr, stdout: result.stdout, status: result.status });
  }
  return result.stdout;
}

function writeNotesFile(repoRoot: string, tag: string, markdown: string): void {
  const dest = notesPath(repoRoot, tag);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, markdown.endsWith('\n') ? markdown : `${markdown}\n`, 'utf-8');
}

function reportUnpublishedOutput(tag: string): void {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `unpublished=${tag}\n`);
}

function configureCiGitIdentity(repoRoot: string): void {
  if (process.env.CI !== 'true') return;
  execSync('git config user.name "github-actions[bot]"', { cwd: repoRoot });
  execSync('git config user.email "github-actions[bot]@users.noreply.github.com"', { cwd: repoRoot });
}

export function createDefaultReleaseCadenceDeps(
  repoRoot = DEFAULT_ROOT,
  runGhCmd: (cmd: string) => string = (cmd) => defaultRunGh(repoRoot, cmd),
  git: (cmd: string) => string = (cmd) => defaultGit(repoRoot, cmd),
): ReleaseCadenceDeps {
  const releaseDeps: ReleaseDeps = { execGit: git };
  return {
    env: process.env,
    git,
    log: (msg) => console.log(msg),
    error: (msg) => console.error(msg),
    pendingCommits: (latestTag) => defaultPendingCommits(git, latestTag),
    listVerifyRuns: () => listVerifyRuns(git, process.env),
    latestVTag: () => parseLatestVTagList(git("git tag -l 'v*' --sort=-version:refname")),
    tagDateIso: (tag) => git(`git log -1 --format=%cI ${tag}`) || null,
    tagCreatedIso: (tag) => git(`git for-each-ref --format='%(creatordate:iso-strict)' refs/tags/${tag}`) || null,
    tagExists: (tag) => git(`git tag -l ${tag}`).trim().length > 0,
    remoteTagExists: (tag) => remoteTagExists(git, tag),
    releaseState: (tag) => releaseStateVia(runGhCmd, tag),
    reportUnpublished: reportUnpublishedOutput,
    isVerified: (sha) => defaultCommitVerified(sha, git, process.env, repoRoot),
    isAncestor: (ancestor, descendant) => isAncestor(repoRoot, ancestor, descendant),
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
    configureGitIdentity: () => configureCiGitIdentity(repoRoot),
    now: () => new Date(),
  };
}
