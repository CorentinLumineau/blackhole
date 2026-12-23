/** The values of `merge_mode`. Import-free: the status CLI checks a flag against them before it knows its mode. */
export const MERGE_MODES = ['immediate', 'gated-batch', 'leave-open'] as const;
export type StackMergeMode = (typeof MERGE_MODES)[number];
