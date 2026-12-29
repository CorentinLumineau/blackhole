import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import {
  cancelledClearsOnLaterSkipFromConfig,
  ignoredChecksFromConfig,
  ignoredPathsFromConfig,
  targetHealthPolicyFromConfig,
  targetRequiredChecksFromConfig,
  type CiVerdict,
  type TargetHealthPolicy,
} from './lib/merge-gate/ci-verdict.ts';
import { ownerGateConfig } from './lib/campaign-status/owner-gate.ts';
import { leaveOpenRefusal } from './lib/merge-modes.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { acquireLock, processAlive } from './lib/file-lock.ts';
import { readJsonFile } from './lib/fs.ts';
import { listCheckRunsSnapshot, listWorkflowRunsForSha, updatePrBranch, viewBranchHeadSha, viewCommitSummary } from './lib/forge-adapter/github-rest.ts';
import { readPrLanding, type PrLanding } from './lib/forge-adapter/pr-landing.ts';
import { FORGE_CLI_MAX_BUFFER } from './lib/forge-adapter/spawn.ts';
import type { PrUpdateBranchResult } from './lib/forge-adapter/types.ts';
import {
  applyMergeExit,
  applyUnconfirmedAttempt,
  classifyPr,
  evaluateTargetHealth,
  GATE_TIMEOUT_EXIT_CODE,
  markMerged,
  nextReady,
  MERGE_COMMAND_TIMEOUT_MS,
  MERGE_TRAIN_LOCK_LEASE_MS,
  parseQueue,
  releaseExpiredBlock,
  releaseForNewHead,
  substituteMergeArgv,
  targetHealthBlock,
  type TargetBlock,
  withClassification,
  type MergeAttempt,
  type StepAction,
  type TrainPr,
  type TrainQueue,
} from './lib/merge-gate/merge-train.ts';
import { githubReadinessReader, prReadiness, type PrReadiness, type ReadinessGate } from './lib/merge-gate/pr-readiness.ts';
import { installStateFile } from './lib/state-write-guard.ts';
import { refreshHeartbeatForCampaign } from './peer-campaigns.ts';

// One merge-train step per call, backed by a queue file. The classification and state transitions
// are `lib/merge-gate/merge-train.ts`; this file takes the lock, reads the forge, runs the merge
// command and persists. Blocked, stuck and locked verdicts are data (exit 0); exit 1 is a refused
// state write or an invalid queue file; exit 2 is usage.

const USAGE = 'Usage: bun run scripts/merge-train.ts step --queue <file> [--json] [--config <path>]\n' +
  '  step: classify the queued PRs in order up to the one it will merge, merge at most one ready PR while the target branch checks are green, persist the queue file\n' +
  '  --queue: queue file (version, repo, merge_command, prs[]), see merge-gate.md "File-backed merge train"\n' +
  '  --json: print one result object {action, pr, classes[], refreshed_at, target?}\n' +
  '  --config: campaign config (default .blackhole/config.json); decisions.owner_gate must carry gate_workflow';

export type StepDeps = {
  now: () => Date;
  /** The check verdict of the target branch tip; throws when it cannot be read. */
  targetHealth: (repo: string, branch: string) => CiVerdict;
  /** Target health policy (`strict` default, or `red_only` for trust mode). */
  targetHealthPolicy?: TargetHealthPolicy;
  readiness: (repo: string, pr: number) => PrReadiness;
  landing: (repo: string, pr: number) => PrLanding | null;
  runMerge: (argv: string[]) => MergeAttempt;
  updateBranch: (repo: string, pr: number, expectedHeadSha: string) => PrUpdateBranchResult;
  pendingLabel: string;
  pidAlive: (pid: number) => boolean;
  /** Optional in-process peer heartbeat refresh; called once at the start of every step so a long turn keeps its lease. */
  refreshHeartbeat?: () => void;
};

export type StepResult = {
  action: StepAction | 'locked';
  pr: number | null;
  classes: { pr: number; class: string; reason: string }[];
  refreshed_at: string;
  /** Set when a ready PR was held back because the target branch is not green. */
  target?: TargetBlock & { branch: string };
};

export type StepRun = { exitCode: 0; result: StepResult } | { exitCode: 1; error: string };

/**
 * The merge command spawned from an argv array, never through a shell. A command killed by the timeout
 * reports the gate-timeout exit, so it is charged to its PR; a command that cannot be spawned throws.
 */
export const spawnMerge = (argv: string[], timeoutMs: number = MERGE_COMMAND_TIMEOUT_MS): MergeAttempt => {
  // Output past `maxBuffer` kills the command in the middle of a merge, so the stream nobody reads is not collected.
  const run = spawnSync(argv[0], argv.slice(1), {
    encoding: 'utf-8',
    stdio: ['ignore', 'ignore', 'pipe'],
    maxBuffer: FORGE_CLI_MAX_BUFFER,
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
  });
  if ((run.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
    return { status: GATE_TIMEOUT_EXIT_CODE, stderr: `merge command killed after ${timeoutMs} ms` };
  }
  if (run.error) throw run.error;
  return { status: run.status ?? 1, stderr: run.stderr ?? '' };
};

const reconcile = (entry: TrainPr, repo: string, deps: StepDeps, nowIso: string): TrainPr => {
  if (entry.status === 'merged' || entry.status === 'dropped') return entry;
  const landing = deps.landing(repo, entry.pr);
  if (landing === null) return entry;
  if (landing.state === 'merged') return markMerged(entry, landing.mergedAt ?? nowIso);
  if (landing.state === 'closed-unmerged') return { ...entry, status: 'dropped', merging_head: null, last_reason: 'closed without merge' };
  if (landing.state === 'folded-into') {
    return {
      ...entry,
      status: 'dropped',
      merging_head: null,
      last_reason: landing.foldedIntoPr ? `folded into #${landing.foldedIntoPr}` : 'folded into another PR',
    };
  }
  return entry.status === 'merging' ? applyUnconfirmedAttempt(entry, nowIso) : entry;
};

const step = (queuePath: string, deps: StepDeps): StepResult => {
  const archiveDir = path.join(path.dirname(queuePath), 'archive');
  let queue: TrainQueue = parseQueue(readJsonFile(queuePath, queuePath), deps.now().toISOString());
  const persist = (): void => {
    queue = { ...queue, refreshed_at: deps.now().toISOString() };
    const written = installStateFile({ livePath: queuePath, archiveDir, content: `${JSON.stringify(queue, null, 2)}\n`, entityKey: 'prs' });
    if (!written.ok) throw new Error(`state write refused: ${written.reason}`);
  };
  const setEntry = (entry: TrainPr): void => {
    queue = { ...queue, prs: queue.prs.map((p) => (p.pr === entry.pr ? entry : p)) };
  };

  const nowIso = deps.now().toISOString();
  const SHA = /^[0-9a-f]{40}$/;
  const classes: StepResult['classes'] = [];
  const readyReads = new Map<number, PrReadiness>();
  // The target branch's verdict, read at most once per step and only once a PR is ready.
  let hold: TargetBlock | null | undefined;
  const targetHold = (): TargetBlock | null => {
    if (hold === undefined) {
      let health: CiVerdict | Error;
      try {
        health = deps.targetHealth(queue.repo, queue.target_branch);
      } catch (error) {
        health = error instanceof Error ? error : new Error(String(error));
      }
      hold = targetHealthBlock(queue.target_branch, health, deps.targetHealthPolicy ?? 'strict');
    }
    return hold;
  };
  // A ready PR that is not the retry of an expired block is the one nextReady picks: nothing later in the
  // queue can come before it. When the target lets it merge, the PRs after it are not read this step (no
  // landing, no readiness): a step merges at most one PR and each read costs several forge calls.
  // A held target merges nothing, so the whole queue is read.
  let chosen: number | null = null;
  for (const queued of queue.prs) {
    if (chosen !== null) {
      if (queued.status === 'merged' || queued.status === 'dropped') continue;
      const stored = queued.status === 'blocked' || queued.last_class === 'blocked' ? 'blocked' : queued.last_class === 'stuck' ? 'stuck' : null;
      // Its checks can pass and start again unseen, so the stuck timer starts over at the next read. One already stuck keeps it.
      if (stored !== 'stuck') setEntry({ ...queued, gate_absent_since: null });
      classes.push(stored ? { pr: queued.pr, class: stored, reason: queued.last_reason ?? stored } : { pr: queued.pr, class: 'waiting', reason: `not read: #${chosen} merges first` });
      continue;
    }
    const entry = reconcile(queued, queue.repo, deps, nowIso);
    setEntry(entry);
    if (entry.status === 'merged' || entry.status === 'dropped') continue;
    let activeEntry = entry;
    let readiness: PrReadiness | null = null;
    if (entry.status === 'blocked') {
      if (entry.merging_head !== null) {
        try {
          const probe = deps.readiness(queue.repo, entry.pr);
          if (SHA.test(probe.head_sha) && probe.head_sha !== entry.merging_head) {
            readiness = probe;
            activeEntry = releaseForNewHead(entry);
          }
        } catch {
          // Keep blocked when readiness cannot be read (fail closed).
        }
      }
      if (activeEntry.status === 'blocked') activeEntry = releaseExpiredBlock(activeEntry, deps.now(), queue.stuck_after_minutes);
      if (activeEntry.status === 'blocked') {
        classes.push({ pr: entry.pr, class: 'blocked', reason: entry.last_reason ?? 'blocked' });
        continue;
      }
    }
    if (activeEntry.status === 'merging') {
      classes.push({ pr: activeEntry.pr, class: 'waiting', reason: 'merge in progress, landing not yet readable' });
      continue;
    }
    if (readiness === null) {
      try {
        readiness = deps.readiness(queue.repo, activeEntry.pr);
      } catch (error) {
        classes.push({ pr: activeEntry.pr, class: 'waiting', reason: `readiness read failed: ${(error as Error).message}` });
        continue;
      }
    }
    if (activeEntry.merging_head !== null && SHA.test(readiness.head_sha) && readiness.head_sha !== activeEntry.merging_head) {
      activeEntry = releaseForNewHead(activeEntry);
    }
    const verdict = classifyPr(readiness, activeEntry, { gated: readiness.labels.includes(deps.pendingLabel), now: deps.now(), stuckAfterMinutes: queue.stuck_after_minutes, targetBranch: queue.target_branch });
    setEntry(withClassification(activeEntry, verdict));
    classes.push({ pr: activeEntry.pr, class: verdict.class, reason: verdict.reason });
    if (verdict.class === 'ready') {
      readyReads.set(activeEntry.pr, readiness);
      if (activeEntry.expiring_block_since === null && targetHold() === null) chosen = activeEntry.pr;
    }
  }

  const next = nextReady([...readyReads.keys()], queue.prs);
  if (next === undefined) {
    persist();
    return { action: 'none', pr: null, classes, refreshed_at: queue.refreshed_at };
  }

  const held = targetHold();
  if (held !== null) {
    persist();
    return { action: 'none', pr: null, classes, refreshed_at: queue.refreshed_at, target: { branch: queue.target_branch, ...held } };
  }

  const readiness = readyReads.get(next) as PrReadiness;
  const argv = substituteMergeArgv(queue.merge_command, next, readiness.head_sha);
  const current = queue.prs.find((p) => p.pr === next) as TrainPr;
  // Write-ahead: the attempt is on disk before the command runs, so a crash is reconciled by landing.
  setEntry({ ...current, status: 'merging', merging_head: readiness.head_sha });
  persist();

  const attempt = deps.runMerge(argv);
  const merging = queue.prs.find((p) => p.pr === next) as TrainPr;
  let action: StepAction = 'none';
  if (attempt.status === 0) {
    const landing = deps.landing(queue.repo, next);
    if (landing?.state === 'merged') {
      setEntry(markMerged(merging, landing.mergedAt ?? deps.now().toISOString()));
      action = 'merged';
    } else {
      setEntry({ ...merging, last_reason: 'merge command exited 0, landing not confirmed' });
    }
  } else {
    const outcome = applyMergeExit(merging, attempt, {
      driftExitCode: queue.drift_exit_code,
      transientExitCode: queue.transient_exit_code,
      gated: readiness.labels.includes(deps.pendingLabel),
      nowIso: deps.now().toISOString(),
      rebase: (head) => {
        const result = deps.updateBranch(queue.repo, next, head);
        return { ok: result.verdict === 'UPDATED', detail: result.detail ?? result.verdict };
      },
    });
    setEntry(outcome.entry);
    action = outcome.action;
  }
  persist();
  return { action, pr: next, classes, refreshed_at: queue.refreshed_at };
};

/** One locked step. The lock covers load to persist and is released on every path, a throwing merge command included. */
export const runStep = (queuePath: string, deps: StepDeps): StepRun => {
  deps.refreshHeartbeat?.();
  const lock = acquireLock(`${queuePath}.lock`, { now: () => deps.now().getTime(), pidAlive: deps.pidAlive, leaseMs: MERGE_TRAIN_LOCK_LEASE_MS });
  if (lock === null) {
    return { exitCode: 0, result: { action: 'locked', pr: null, classes: [], refreshed_at: deps.now().toISOString() } };
  }
  try {
    return { exitCode: 0, result: step(queuePath, deps) };
  } catch (error) {
    return { exitCode: 1, error: (error as Error).message };
  } finally {
    lock.release();
  }
};

/** Real forge, clock and process wiring; throws a usage-level reason when the config is unusable. */
export const makeDeps = (configPath: string): StepDeps => {
  const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {};
  const refusal = leaveOpenRefusal(config);
  if (refusal !== null) throw new Error(refusal);
  const owner = ownerGateConfig(config);
  const primaryWorkflow = owner && !('invalid' in owner) ? (owner.gate_workflow ?? owner.gate_workflows?.[0]) : undefined;
  if (owner === null || 'invalid' in owner || !primaryWorkflow) {
    throw new Error(owner && 'invalid' in owner ? owner.invalid : 'config decisions.owner_gate with gate_workflow is required');
  }
  const { names: required, targetOnly } = targetRequiredChecksFromConfig(config);
  const ignored = ignoredChecksFromConfig(config);
  const clearsOnLaterSkip = cancelledClearsOnLaterSkipFromConfig(config);
  const ignoredPaths = ignoredPathsFromConfig(config);
  const targetHealthPolicy = targetHealthPolicyFromConfig(config);
  const gate: ReadinessGate = { ...owner, gate_workflow: primaryWorkflow, ignored_checks: ignored, cancelled_clears_on_later_skip: clearsOnLaterSkip };
  const campaignDir = path.dirname(path.resolve(configPath));
  return {
    now: () => new Date(),
    targetHealth: (repo, branch) =>
      evaluateTargetHealth(
        { repo, branch, required, targetOnly, ignored, clearsOnLaterSkip, ignoredPaths, gateWorkflows: [primaryWorkflow, ...(owner.gate_workflows ?? [])] },
        { viewBranchHeadSha, listCheckRunsSnapshot, listWorkflowRunsForSha, viewCommitSummary },
      ),
    targetHealthPolicy,
    readiness: (repo, pr) => prReadiness({ repo, pr, gate }, githubReadinessReader),
    landing: (repo, pr) => readPrLanding('github', repo, pr),
    runMerge: (argv) => spawnMerge(argv),
    updateBranch: updatePrBranch,
    pendingLabel: gate.pending_label,
    pidAlive: processAlive,
    refreshHeartbeat: () => {
      refreshHeartbeatForCampaign(campaignDir);
    },
  };
};

export type MainIo = {
  runStep: (queuePath: string, deps: StepDeps) => StepRun;
  makeDeps: (configPath: string) => StepDeps;
  write: (line: string) => void;
  error: (line: string) => void;
};

const realIo: MainIo = { runStep, makeDeps, write: (l) => console.log(l), error: (l) => console.error(l) };

export const main = (argv: string[], io: MainIo = realIo): number => {
  const flags = parseFlags(argv.slice(1));
  if (argv[0] !== 'step' || unknownFlagKeys(flags, ['queue', 'json', 'config']).length || typeof flags.queue !== 'string' ||
    (flags.json !== undefined && flags.json !== true) || (flags.config !== undefined && typeof flags.config !== 'string')) {
    io.error(USAGE);
    return 2;
  }
  let deps: StepDeps;
  try {
    deps = io.makeDeps(typeof flags.config === 'string' ? flags.config : '.blackhole/config.json');
  } catch (error) {
    io.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const run = io.runStep(flags.queue, deps);
  if (run.exitCode === 1) {
    io.error(run.error);
    return 1;
  }
  if (flags.json === true) io.write(JSON.stringify(run.result));
  else io.write([`${run.result.action}${run.result.pr === null ? '' : ` #${run.result.pr}`}`, ...run.result.classes.map((c) => `  #${c.pr} ${c.class}: ${c.reason}`), ...(run.result.target ? [`  target held: ${run.result.target.reason}`] : [])].join('\n'));
  return 0;
};

if (import.meta.main) process.exit(main(process.argv.slice(2)));
