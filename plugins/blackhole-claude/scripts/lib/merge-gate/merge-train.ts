// The pure half of the file-backed merge train (`scripts/merge-train.ts` wires it): the queue-file
// shape and validation, target-branch check health, per-PR classification, and post-merge transitions.
// Every function takes the clock and the forge reads as arguments, so none of it touches I/O.

export {
  DEFAULT_DRIFT_EXIT_CODE,
  DEFAULT_STUCK_AFTER_MINUTES,
  DEFAULT_TARGET_BRANCH,
  GATE_TIMEOUT_EXIT_CODE,
  MAX_GATE_TIMEOUT_RERUNS,
  MAX_REBASES,
  MAX_TARGET_WALKBACK_COMMITS,
  MAX_TRANSIENT_RERUNS,
  MAX_UNCONFIRMED_RERUNS,
  MERGE_COMMAND_TIMEOUT_MS,
  MERGE_TRAIN_LOCK_LEASE_MS,
  parseQueue,
  QUEUE_STATUSES,
  type TrainClass,
  type TrainPr,
  type TrainQueue,
  type TrainStatus,
} from './merge-train-schema.ts';

export {
  allPathsIgnored,
  evaluateTargetHealth,
  targetHealthBlock,
  type TargetBlock,
  type TargetHealthReader,
} from './merge-train-target.ts';

export {
  applyMergeExit,
  applyUnconfirmedAttempt,
  classifyPr,
  markMerged,
  nextReady,
  releaseExpiredBlock,
  releaseForNewHead,
  substituteMergeArgv,
  withClassification,
  type Classification,
  type MergeAttempt,
  type Outcome,
  type StepAction,
} from './merge-train-transitions.ts';
