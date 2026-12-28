#!/usr/bin/env bun
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { ownerGateConfig } from './lib/campaign-status/owner-gate.ts';
import { listCheckRunsSnapshot, listIssueComments, listWorkflowRunsForSha } from './lib/forge-adapter/github-rest.ts';
import type { IssueComment } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { cancelledClearsOnLaterSkipFromConfig, ciVerdict, ignoredChecksFromConfig, readHeadChecks, requiredChecksFromConfig, type HeadChecksReader } from './lib/merge-gate/ci-verdict.ts';
import { checkMerge, type MergeCheckDeps } from './lib/merge-gate/merge-check.ts';
import { latestReviewMark } from './lib/merge-gate/review-comment.ts';
import { makeDeps as makeTrainDeps } from './merge-train.ts';

// Read-only: says whether one pull request can merge now, and why not (`checkMerge`).
// Exit codes: 0 mergeable, 1 not mergeable (both print the object), 2 usage or config.

const USAGE = 'Usage: bun run scripts/merge-check.ts --pr <N> [--config <path>]\n' +
  '  prints one JSON object: whether that PR can merge now, why not, and what is not checked\n' +
  '  --config: campaign config (default .blackhole/config.json); decisions.owner_gate must carry gate_workflow, and merge_mode leave-open is refused';

export type MainIo = {
  makeDeps: (configPath: string) => MergeCheckDeps;
  write: (line: string) => void;
  error: (line: string) => void;
};

export type HeadReader = HeadChecksReader & { listIssueComments: (repo: string, pr: number) => IssueComment[] };

/** The merge train's readers plus the two this check adds; throws when the config is unusable. */
export const makeDeps = (configPath: string, reader: HeadReader = { listCheckRunsSnapshot, listWorkflowRunsForSha, listIssueComments }): MergeCheckDeps => {
  const { now, readiness, targetHealth, targetHealthPolicy, pendingLabel } = makeTrainDeps(configPath);
  const config = readJsonFile(configPath, configPath) as Record<string, unknown>;
  const owner = ownerGateConfig(config);
  const gateWorkflows = owner === null || 'invalid' in owner ? [] : [...(owner.gate_workflow ? [owner.gate_workflow] : []), ...(owner.gate_workflows ?? [])];
  const requiredChecks = requiredChecksFromConfig(config);
  const ignoredChecks = ignoredChecksFromConfig(config);
  const clearsOnLaterSkip = cancelledClearsOnLaterSkipFromConfig(config);
  return {
    now, readiness, targetHealth, targetHealthPolicy, pendingLabel,
    headChecks: (repo, sha) => ciVerdict(readHeadChecks(repo, sha, reader, { requiredChecks, gateWorkflows, ignoredChecks, clearsOnLaterSkip }), { requiredChecks, ignoredChecks }),
    review: (repo, pr) => latestReviewMark(reader.listIssueComments(repo, pr)),
  };
};

const realIo: MainIo = {
  makeDeps,
  write: (l) => console.log(l),
  error: (l) => console.error(l),
};

export const main = (argv: string[], io: MainIo = realIo): number => {
  const flags = parseFlags(argv);
  const { pr, config } = flags;
  if (unknownFlagKeys(flags, ['pr', 'config']).length || typeof pr !== 'string' || !/^[1-9]\d*$/.test(pr) ||
    (config !== undefined && typeof config !== 'string')) {
    io.error(USAGE);
    return 2;
  }
  const configPath = config ?? '.blackhole/config.json';
  try {
    const deps = io.makeDeps(configPath);
    const { repo, target_branch: target } = readJsonFile(configPath, configPath) as { repo?: unknown; target_branch?: unknown };
    if (typeof repo !== 'string' || !repo.includes('/')) throw new Error('config.repo <owner/name> is required');
    const result = checkMerge({ repo, pr: Number(pr), targetBranch: typeof target === 'string' && target !== '' ? target : 'main' }, deps);
    io.write(JSON.stringify(result));
    return result.mergeable ? 0 : 1;
  } catch (error) {
    io.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
};

if (import.meta.main) process.exit(main(process.argv.slice(2)));
