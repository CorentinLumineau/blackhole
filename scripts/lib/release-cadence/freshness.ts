import * as path from 'path';
import { runGhApi } from '../forge-adapter/cli.ts';
import { evaluateFreshness, type VerifyRun } from '../release-policy.ts';
import { isAncestor } from '../stack-merge.ts';

const DEFAULT_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

type GhVerifyRun = { status?: string; conclusion?: string | null; head_sha?: string };

function repoSlug(env: NodeJS.ProcessEnv, git: (cmd: string) => string): string {
  if (env.GITHUB_REPOSITORY) return env.GITHUB_REPOSITORY;
  const remote = git('git remote get-url origin');
  const match = /github\.com[:/](.+?)(?:\.git)?$/.exec(remote);
  if (!match) throw new Error(`Cannot parse GitHub repo from remote: ${remote}`);
  return match[1]!;
}

function toVerifyRun(run: GhVerifyRun): VerifyRun {
  return {
    status: run.status ?? '',
    conclusion: run.conclusion ?? null,
    headSha: run.head_sha ?? '',
  };
}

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

export function listVerifyRuns(git: (cmd: string) => string, env: NodeJS.ProcessEnv): VerifyRun[] {
  const repo = repoSlug(env, git);
  const endpoint = `repos/${repo}/actions/workflows/verify.yml/runs?branch=main&event=push&status=completed&per_page=30`;
  const result = runGhApi('GET', endpoint);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `gh api ${endpoint} failed (exit ${result.status})`);
  }
  const parsed = JSON.parse(result.stdout) as { workflow_runs?: GhVerifyRun[] };
  return (parsed.workflow_runs ?? []).map(toVerifyRun);
}

export function defaultCommitVerified(
  sha: string,
  git: (cmd: string) => string,
  env: NodeJS.ProcessEnv,
  repoRoot = DEFAULT_ROOT,
): boolean {
  return commitVerified(
    () => listVerifyRuns(git, env),
    (commitSha, greenSha) => isAncestor(repoRoot, commitSha, greenSha),
    sha,
    () => undefined,
  );
}
