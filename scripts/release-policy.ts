// Prints the deterministic release decision (ADR-063 M4) for the current checkout: offline, git only,
// no model call. `--json` is the machine-readable form; the default is one human line.
// `--verified-sha <sha>` is the newest green main run, asserted green by the caller (not checked here).
import { execFileSync } from 'child_process';
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { parseLatestVTagList } from './release-cadence.ts';
import {
  FIRST_PARENT_LOG_FORMAT,
  decideCut,
  evaluateFreshness,
  nextCutVersion,
  parseFirstParentLog,
  type CutDecision,
} from './lib/release-policy.ts';
import { readJsonFile } from './lib/fs.ts';
import { isAncestor } from './lib/stack-merge.ts';

const root = path.resolve(import.meta.dirname, '..');

const KNOWN_FLAGS = ['force', 'json', 'verified-sha'];
const USAGE = 'Usage: bun run scripts/release-policy.ts [--force] [--json] [--verified-sha <sha>]';

export type ReleasePolicyCliOptions = {
  force: boolean;
  json: boolean;
  verifiedSha: string | null;
};

function failUsage(message: string): never {
  console.error(`release-policy: ${message}\n${USAGE}`);
  process.exit(2);
}

export function parseCliArgs(
  argv: string[],
  onError: (message: string) => never = failUsage,
): ReleasePolicyCliOptions {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) {
    onError(`unknown flag(s): ${unknown.map((key) => `--${key}`).join(', ')}`);
  }

  const force = booleanFlag(flags, 'force', onError);
  const json = booleanFlag(flags, 'json', onError);

  const rawVerifiedSha = flags['verified-sha'];
  let verifiedSha: string | null = null;
  if (rawVerifiedSha !== undefined) {
    if (typeof rawVerifiedSha !== 'string' || rawVerifiedSha.trim() === '') {
      onError('--verified-sha requires a non-empty value');
    }
    const trimmed = rawVerifiedSha.trim();
    if (trimmed.startsWith('-')) {
      onError('--verified-sha must be a commit SHA (cannot start with "-")');
    }
    verifiedSha = trimmed;
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--' || !arg.startsWith('--')) {
      onError(`unexpected argument: ${arg}`);
    }
    if (arg === '--verified-sha') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--') || next.trim() === '') {
        onError('--verified-sha requires a non-empty value');
      }
      if (next.trim().startsWith('-')) {
        onError('--verified-sha must be a commit SHA (cannot start with "-")');
      }
      i += 1;
    }
  }

  return { force, json, verifiedSha };
}

export type GitRunner = (args: string[]) => string;

const defaultGit: GitRunner = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf-8' }).trim();

export type PolicyReport = CutDecision & { tag: string | null; nextVersion: string | null };

// Adapts this script's throwing runner to the shared one `isAncestor` takes.
const ancestorTest =
  (git: GitRunner) =>
  (sha: string, of: string): boolean =>
    isAncestor(root, sha, of, (_repoRoot, args) => {
      try {
        return { ok: true, code: 0, stdout: git(args), stderr: '' };
      } catch (error) {
        return { ok: false, code: 1, stdout: '', stderr: String(error) };
      }
    });

/**
 * Offline release decision for the checkout: reads tags and first-parent history through `git`
 * and decides with `decideCut`. It does not list verify runs: the caller passes the SHA of the
 * newest green main run as `verifiedSha` (asserted green by the caller, never checked here: the
 * synthetic success run is built from it), and without it the M2 freshness check fails closed
 * (only `force` cuts). An immediate commit is verified when it is an ancestor of that SHA.
 */
export function reportPolicy(
  git: GitRunner,
  manifestVersion: string,
  now: Date,
  force = false,
  verifiedSha: string | null = null,
): PolicyReport {
  const tag = parseLatestVTagList(git(['tag', '-l', 'v*', '--sort=-version:refname']));
  const range = tag ? [`${tag}..HEAD`] : [];
  const commits = parseFirstParentLog(
    git(['log', '--first-parent', '--name-only', `--format=${FIRST_PARENT_LOG_FORMAT}`, ...range]),
  );
  const tagDate = tag ? git(['log', '-1', '--format=%cI', tag]) : '';
  const reaches = ancestorTest(git);
  const freshness = verifiedSha
    ? evaluateFreshness([{ status: 'completed', conclusion: 'success', headSha: verifiedSha }], (sha) => reaches(sha, 'HEAD'))
    : { ok: false, sha: null, reason: 'no verified main run supplied (pass --verified-sha)' };
  const isVerified = (sha: string): boolean =>
    verifiedSha !== null && reaches(sha, verifiedSha);
  const decision = decideCut({
    commits,
    now,
    lastTagAt: tagDate ? new Date(tagDate) : null,
    force,
    freshness,
    isVerified,
  });
  const nextVersion = decision.cut && tag ? nextCutVersion(tag.slice(1), manifestVersion, commits).version : null;
  return { ...decision, tag, nextVersion };
}

export function main(argv: string[] = process.argv.slice(2)): void {
  const { force, json, verifiedSha } = parseCliArgs(argv);
  const pkg = readJsonFile(path.join(root, 'package.json'), 'package.json') as { version: string };
  const report = reportPolicy(defaultGit, pkg.version, new Date(), force, verifiedSha);
  console.log(
    json
      ? JSON.stringify(report, null, 2)
      : `${report.class}: ${report.reason} (${report.cut ? 'cut' : 'no cut'})`,
  );
}

if (import.meta.main) main();
