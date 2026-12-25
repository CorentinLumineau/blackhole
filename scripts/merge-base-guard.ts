#!/usr/bin/env bun
import { spawnSync } from 'child_process';
import * as path from 'path';
import {
  assertPreMergeBase,
  landedOnBranch,
  verifyPostMergeLanding,
} from './lib/merge-gate/merge-base.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { gitSpawnGuard } from './lib/git-network.ts';
import { checkPlanBaseAncestry, isSafeGitRef } from './lib/plan-base.ts';

function usage(): never {
  console.error(
    'Usage: bun run --cwd <abs repo-root> scripts/merge-base-guard.ts --mode pre-merge --base-ref <name> --target-branch <name> [--stacked-into <name>]\n' +
      '       bun run --cwd <abs repo-root> scripts/merge-base-guard.ts --mode post-merge --pr <N> --target-branch <name> --repo-root <abs repo-root> [--attempts <N>] [--interval-ms <N>]\n' +
      '       bun run --cwd <abs repo-root> scripts/merge-base-guard.ts --mode plan-base --base-commit <sha> --target-branch <name> --repo-root <abs repo-root>',
  );
  process.exit(2);
}

// Exit 3, distinct from 1: nothing was learned about the landing at all. A git call that fails
// says where the merge went no more than it says where it did not, so collapsing it into either
// verdict manufactures evidence — `merge-gate.md` § 8 promotes both of those to proof.
class VerificationUnavailable extends Error {}

function unavailable(reason: string): never {
  throw new VerificationUnavailable(reason);
}

// spawnSync reports a signal kill or an unspawnable binary as a null status, which is not 0 and
// so is refused here alongside an ordinary non-zero exit.
function requireOk(result: { status: number | null; error?: Error | null }, what: string): void {
  if (result.status !== 0) unavailable(`${what} failed (exit ${result.status ?? 'signal'})${result.error ? `: ${result.error.message}` : ''}`);
}

// Every flag this file recognizes (--mode/--base-ref/--target-branch/--stacked-into/--pr/
// --repo-root/--attempts/--interval-ms) expects a string value — none is boolean-only — so a
// flag that parsed as boolean `true` (no string value, or its would-be value was itself another
// flag) is dropped here rather than passed downstream; every caller below already treats an
// absent key as "usage()" via its own `!args[key]` check.
//
// KNOWN_KEYS is the union across both --mode values (pre-merge and post-merge each use a
// subset) since parseArgs runs before the mode dispatch in main() below. The original
// `for (i = 2; i += 2)` loop structurally rejected any token outside a clean --key/value
// alternation, including an unrecognized flag; restored explicitly here since parseFlags has no
// such structural check on its own.
const KNOWN_KEYS = ['mode', 'base-ref', 'base-commit', 'target-branch', 'stacked-into', 'pr', 'repo-root', 'attempts', 'interval-ms'];

function parseArgs(argv: string[]): Record<string, string> {
  const flags = parseFlags(argv.slice(2));
  if (unknownFlagKeys(flags, KNOWN_KEYS).length > 0) usage();
  const args: Record<string, string> = {};
  for (const [key, value] of Object.entries(flags)) {
    if (typeof value === 'string') args[key] = value;
  }
  return args;
}

export type GitResult = { status: number | null; stdout?: string | null; error?: Error | null };
export type GitRunner = (repoRoot: string, args: string[]) => GitResult;

/** Recent commits checked near tip before considering any deep-history fallback. */
export const RECENT_COMMIT_WINDOW = 200;

const git: GitRunner = (repoRoot, args) =>
  spawnSync('git', ['-C', repoRoot, ...args], {
    encoding: 'utf-8',
    maxBuffer: 16 * 1024 * 1024,
    ...gitSpawnGuard(args),
  });

function extractGitLabLanding(rawLog: string, prNumber: number): string {
  const pattern = new RegExp(`^See merge request \\S*!${prNumber}\\r?$`, 'm');
  const parts = rawLog.split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const sha = parts[i] ?? '';
    const body = parts[i + 1] ?? '';
    if (sha && pattern.test(body)) {
      return `${sha} See merge request !${prNumber}\n`;
    }
  }
  return '';
}

/**
 * Reads enough of `ref`'s log to prove whether `prNumber` landed there, keeping the hot path
 * bounded to `recentWindow` commits and skipping the GitLab body scan whenever the subject scan
 * already proves landing. Only when history extends past `recentWindow` AND `allowDeepFallback`
 * is set (the final retry attempt) does it fall back to full-history `--grep` scans.
 */
export function readPostMergeLog(opts: {
  repoRoot: string;
  ref: string;
  prNumber: number;
  allowDeepFallback?: boolean;
  recentWindow?: number;
  runGit?: GitRunner;
}): string {
  const {
    repoRoot,
    ref,
    prNumber,
    allowDeepFallback = true,
    recentWindow = RECENT_COMMIT_WINDOW,
    runGit = git,
  } = opts;

  // Bounded recent-commit subject scan: resolves GitHub/Gitea landings near tip in O(1) commits
  // and avoids `--max-count=1` substring/mention shadowing (e.g. a newer `#10` or `PR #1` commit
  // cannot hide an older `(#1)` landing within the window).
  const recentSubjects = runGit(repoRoot, ['log', ref, '-n', String(recentWindow), '--format=%H %s']);
  requireOk(recentSubjects, `git log ${ref} in ${repoRoot}`);
  const recentStdout = recentSubjects.stdout ?? '';
  if (landedOnBranch(recentStdout, prNumber)) {
    return recentStdout;
  }

  // Bounded recent-commit GitLab body scan: skipped when the subject scan already matched.
  const recentBodies = runGit(repoRoot, ['log', ref, '-z', '-n', String(recentWindow), '--format=%H%x00%B']);
  requireOk(recentBodies, `git log ${ref} in ${repoRoot}`);
  const recentGitlab = extractGitLabLanding(recentBodies.stdout ?? '', prNumber);
  if (recentGitlab) {
    return recentGitlab;
  }

  const recentCount = recentStdout.trim() === '' ? 0 : recentStdout.trimEnd().split('\n').length;
  if (!allowDeepFallback || recentCount < recentWindow) {
    return '';
  }

  const deepLog = runGit(repoRoot, ['log', ref, '-F', `--grep=#${prNumber}`, '--format=%H %s']);
  requireOk(deepLog, `git log ${ref} in ${repoRoot}`);
  const deepStdout = deepLog.stdout ?? '';
  if (landedOnBranch(deepStdout, prNumber)) {
    return deepStdout;
  }

  const deepGitlab = runGit(repoRoot, [
    'log',
    ref,
    '--max-count=1',
    '-E',
    `--grep=^See merge request [^ ]*!${prNumber}$`,
    `--format=%H See merge request !${prNumber}`,
  ]);
  requireOk(deepGitlab, `git log ${ref} in ${repoRoot}`);
  return deepGitlab.stdout ?? '';
}

// Prefers the remote-tracking ref so a verification run reflects what the forge actually holds,
// and falls back to the local branch for repos with no configured remote. A branch that resolves
// neither way is reported, never treated as an empty log (which would read as a clean miss).
function resolveBranchRef(repoRoot: string, branch: string): string | null {
  for (const ref of [`origin/${branch}`, branch]) {
    if (git(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).status === 0) return ref;
  }
  return null;
}

function runPreMerge(args: Record<string, string>): void {
  if (!args['base-ref'] || !args['target-branch']) usage();
  const result = assertPreMergeBase({
    baseRefName: args['base-ref'],
    targetBranch: args['target-branch'],
    stackedInto: args['stacked-into'],
  });
  if (!result.ok) {
    console.error(`merge-base-guard: ${result.reason}`);
    process.exit(1);
  }
  console.log(`merge-base-guard: ok — base ${args['base-ref']}`);
}

function positiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) usage();
  return value;
}

// Separates "the merge landed somewhere else" (exit 1) from "the check never ran" (exit 3);
// `verifyPostMergeLanding` deliberately knows nothing about subprocesses, so the classification
// happens here, at the only layer that spawns git.
function runVerification(
  opts: Parameters<typeof verifyPostMergeLanding>[0],
): ReturnType<typeof verifyPostMergeLanding> {
  try {
    return verifyPostMergeLanding(opts);
  } catch (error) {
    if (error instanceof VerificationUnavailable) {
      console.error(`merge-base-guard: verification could not run — ${error.message}`);
      process.exit(3);
    }
    throw error;
  }
}

function runPostMerge(args: Record<string, string>): void {
  const branch = args['target-branch'];
  const repoRoot = args['repo-root'];
  if (!args.pr || !branch || !repoRoot) usage();
  const prNumber = Number(args.pr);
  if (!Number.isInteger(prNumber) || prNumber < 1) usage();
  if (!path.isAbsolute(repoRoot)) usage();
  if (branch.startsWith('-')) {
    console.error(`merge-base-guard: refusing branch starting with '-': ${branch}`);
    usage();
  }
  const maxAttempts = positiveInt(args.attempts, 3);
  const intervalMs = positiveInt(args['interval-ms'], 20_000);

  const result = runVerification({
    prNumber,
    targetBranch: branch,
    maxAttempts,
    intervalMs,
    readLog: (attempt) => {
      // Re-fetched every attempt: replication delay is the only reason a retry could change the
      // answer, so a run that never re-reads the remote would make the retry budget meaningless.
      // A fetch that fails ends the run here rather than spending the rest of the budget
      // re-reading a local ref nothing refreshed.
      requireOk(git(repoRoot, ['fetch', 'origin', branch]), `git fetch origin ${branch} in ${repoRoot}`);
      const ref = resolveBranchRef(repoRoot, branch);
      if (ref === null) unavailable(`branch ${branch} does not resolve in ${repoRoot}`);
      return readPostMergeLog({
        repoRoot,
        ref,
        prNumber,
        allowDeepFallback: attempt >= maxAttempts,
      });
    },
    wait: (ms) => Bun.sleepSync(ms),
  });

  if (!result.ok) {
    console.error(`merge-base-guard: ${result.reason}`);
    process.exit(1);
  }
  console.log(`merge-base-guard: ok — PR #${prNumber} landed on ${branch} (attempt ${result.attempts})`);
}

function runPlanBase(args: Record<string, string>): void {
  const baseCommit = args['base-commit'];
  const branch = args['target-branch'];
  const repoRoot = args['repo-root'];
  if (!baseCommit || !branch || !repoRoot) usage();
  if (!path.isAbsolute(repoRoot)) usage();
  if (!isSafeGitRef(baseCommit)) {
    console.error(`merge-base-guard: refusing invalid --base-commit: ${baseCommit}`);
    usage();
  }
  if (!isSafeGitRef(branch)) {
    console.error(`merge-base-guard: refusing invalid --target-branch: ${branch}`);
    usage();
  }
  if (git(repoRoot, ['rev-parse', '--git-dir']).status !== 0) {
    console.error(`merge-base-guard: verification could not run — not a git repository: ${repoRoot}`);
    process.exit(3);
  }
  if (git(repoRoot, ['remote', 'get-url', 'origin']).status === 0) {
    const fetched = git(repoRoot, ['fetch', 'origin', branch]);
    if (fetched.status !== 0) {
      console.error(`merge-base-guard: verification could not run — git fetch origin ${branch} failed (exit ${fetched.status ?? 'signal'})${fetched.error ? `: ${fetched.error.message}` : ''}`);
      process.exit(3);
    }
  }
  const ref = resolveBranchRef(repoRoot, branch);
  if (ref === null) {
    console.error(`merge-base-guard: verification could not run — branch ${branch} does not resolve in ${repoRoot}`);
    process.exit(3);
  }
  const result = checkPlanBaseAncestry({ repoRoot, baseCommit, targetBranch: branch });
  if (!result.ok) {
    console.error(`merge-base-guard: ${result.reason}`);
    process.exit(1);
  }
  console.log(`merge-base-guard: ok — plan_base_commit ${baseCommit} is an ancestor of ${result.ref ?? ref}`);
}

function main(): void {
  const args = parseArgs(process.argv);
  if (args.mode === 'pre-merge') return runPreMerge(args);
  if (args.mode === 'post-merge') return runPostMerge(args);
  if (args.mode === 'plan-base') return runPlanBase(args);
  usage();
}

if (import.meta.main) {
  main();
}
