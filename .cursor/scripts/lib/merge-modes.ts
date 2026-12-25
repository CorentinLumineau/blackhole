/** The values of `merge_mode`. Import-free: the status CLI checks a flag against them before it knows its mode. */
export const MERGE_MODES = ['immediate', 'gated-batch', 'leave-open'] as const;
export type StackMergeMode = (typeof MERGE_MODES)[number];

/** Why a script that can merge must not run under this campaign config, or `null`: in `leave-open` only a person merges. */
export const leaveOpenRefusal = (config: unknown): string | null =>
  (config as { merge_mode?: unknown } | null)?.merge_mode === 'leave-open'
    ? 'merge_mode is "leave-open": the campaign never merges, a person merges on the forge'
    : null;
