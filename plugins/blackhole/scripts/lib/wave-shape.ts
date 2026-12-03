// The closed vocabulary of drain steps and the one definition of which are light and which heavy.
// A worker step is spawned for an own open PR; an action is a script the orchestrator runs itself.

export type DrainWorkerStep = 'review' | 'fix-round' | 'ci-fix' | 'rebase' | 'promote-artifact';
export type DrainAction = 'merge-gate' | 'fix-metadata';

/** Light steps are cheap to run beside others; heavy steps rewrite the branch or rerun CI. */
export const STEP_WEIGHT: Record<DrainWorkerStep | DrainAction, 'light' | 'heavy'> = {
  review: 'light',
  'promote-artifact': 'light',
  'merge-gate': 'light',
  'fix-metadata': 'light',
  'fix-round': 'heavy',
  'ci-fix': 'heavy',
  rebase: 'heavy',
};
