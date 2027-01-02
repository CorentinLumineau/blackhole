// Target-branch check health evaluation and ignored-path walkback for the file-backed merge train.

import type { CommitSummary } from '../forge-adapter/github-rest.ts';
import { REQUIRED_CHECKS_KEY, TARGET_REQUIRED_CHECKS_KEY, ciVerdict, readHeadChecks, type CiVerdict, type HeadChecksReader, type TargetHealthPolicy } from './ci-verdict.ts';
import { MAX_TARGET_WALKBACK_COMMITS } from './merge-train-schema.ts';

export type TargetBlock = { state: 'red' | 'pending' | 'unreadable'; reason: string };

/**
 * Why no PR may merge into `branch` right now, or null. Under `strict` (default) only a green tip
 * passes; under `red_only` a pending verdict is allowed while red and failed reads still block, and so
 * does a pending that comes from `missing_config` (a required check that never ran: mistyped or never
 * registered), which no amount of waiting turns green.
 */
export const targetHealthBlock = (branch: string, health: CiVerdict | Error, policy: TargetHealthPolicy = 'strict'): TargetBlock | null => {
  if (health instanceof Error) return { state: 'unreadable', reason: `${branch} checks unreadable: ${health.message}` };
  if (health.verdict === 'green') return null;
  if (policy === 'red_only' && health.verdict === 'pending' && !health.missing_config) return null;
  const names = health.verdict === 'red' ? health.failing : health.pending;
  const unmet = health.missing_config === TARGET_REQUIRED_CHECKS_KEY ? 'not every check it names ran on the tip' : 'no required check ran on the tip';
  const config = health.missing_config ? ` (missing_config ${health.missing_config}: ${unmet})` : '';
  return { state: health.verdict, reason: `${branch} checks ${health.verdict}${names.length ? `: ${names.join(', ')}` : ''}${config}` };
};

/** True when `files` is non-empty and every file matches at least one glob in `ignoredPaths`. */
export const allPathsIgnored = (files: readonly string[], ignoredPaths: readonly string[]): boolean => {
  if (files.length === 0 || ignoredPaths.length === 0) return false;
  const globs = ignoredPaths.map((p) => new Bun.Glob(p));
  return files.every((f) => globs.some((g) => g.match(f)));
};

export type TargetHealthReader = HeadChecksReader & {
  viewBranchHeadSha: (repo: string, branch: string) => string;
  viewCommitSummary: (repo: string, sha: string) => CommitSummary;
};

type TargetHealthQuery = {
  repo: string;
  branch: string;
  required: readonly string[];
  /** `required` is the target's own list (`targetRequiredChecksFromConfig`): each of its names must be on the tip. */
  targetOnly?: boolean;
  ignored: readonly string[];
  ignoredPaths?: readonly string[];
  gateWorkflows?: readonly string[];
  clearsOnLaterSkip?: readonly string[];
};

const judgeTargetSha = (
  sha: string,
  query: Pick<TargetHealthQuery, 'repo' | 'required' | 'targetOnly' | 'ignored' | 'gateWorkflows' | 'clearsOnLaterSkip'>,
  reader: HeadChecksReader,
): { verdict: CiVerdict; hasRequired: boolean } => {
  const { repo, required, targetOnly = false, ignored, gateWorkflows = [], clearsOnLaterSkip } = query;
  const checks = readHeadChecks(repo, sha, reader, { requiredChecks: required, gateWorkflows, ignoredChecks: ignored, clearsOnLaterSkip });
  const presentOnTip = required.filter((name) => checks.some((c) => c.name === name));
  const executedOnTip = required.filter((name) =>
    checks.some((c) => c.name === name && !(c.status === 'COMPLETED' && c.conclusion === 'SKIPPED')),
  );
  if (required.length === 0 || executedOnTip.length === required.length || (executedOnTip.length > 0 && !targetOnly)) {
    return { verdict: ciVerdict(checks, { requiredChecks: presentOnTip, ignoredChecks: [...ignored] }), hasRequired: true };
  }
  const verdict = ciVerdict(checks, { requiredChecks: [...required], ignoredChecks: [...ignored] });
  return {
    verdict: verdict.verdict === 'red' ? verdict : { ...verdict, verdict: 'pending', missing_config: targetOnly ? TARGET_REQUIRED_CHECKS_KEY : REQUIRED_CHECKS_KEY },
    hasRequired: executedOnTip.length > 0,
  };
};

/**
 * Evaluates target-branch check health. When `required` is non-empty and absent or skipped on the
 * tip, walks back through recent commits that touched only `ignoredPaths` (bounded at
 * `MAX_TARGET_WALKBACK_COMMITS`). Fails closed on red checks, unreadable responses, truncated
 * commit file lists, or non-ignored commits.
 */
export const evaluateTargetHealth = (query: TargetHealthQuery, reader: TargetHealthReader): CiVerdict => {
  const ignoredPaths = query.ignoredPaths ?? [];
  let sha = reader.viewBranchHeadSha(query.repo, query.branch);
  let current = judgeTargetSha(sha, query, reader);
  if (current.hasRequired || current.verdict.verdict === 'red' || ignoredPaths.length === 0) return current.verdict;

  for (let depth = 0; depth < MAX_TARGET_WALKBACK_COMMITS; depth++) {
    const commit = reader.viewCommitSummary(query.repo, sha);
    if (commit.filesTruncated || !allPathsIgnored(commit.files, ignoredPaths) || commit.parentShas.length === 0) {
      return current.verdict;
    }
    sha = commit.parentShas[0];
    current = judgeTargetSha(sha, query, reader);
    if (current.hasRequired || current.verdict.verdict === 'red') return current.verdict;
  }
  return current.verdict;
};
