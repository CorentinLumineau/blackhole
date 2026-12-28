// Queue `merge_after` DAG edge mapping for stacked PRs (queue-dag.md Step 3b, ADR-078).

export type StackMergeAfterRow = {
  issue: number;
  stacked_on?: number | null;
  merge_after?: number[];
  /** Intermediate issue numbers folded into this top PR/issue; treated as satisfying `merge_after`. */
  folded_issues?: number[];
};

export type MapStackMergeAfterOptions = {
  foldedIssues?: Iterable<number>;
  topPr?: number | null;
  issues?: Record<string, { folded_into?: number | null }>;
};

const collectSatisfiedFolded = (row: StackMergeAfterRow, opts?: MapStackMergeAfterOptions): Set<number> => {
  const satisfied = new Set<number>(row.folded_issues ?? []);
  for (const id of opts?.foldedIssues ?? []) satisfied.add(id);
  if (!opts?.issues || opts.topPr == null) return satisfied;
  for (const [idStr, entry] of Object.entries(opts.issues)) {
    if (entry?.folded_into !== opts.topPr) continue;
    const id = Number(idStr);
    if (Number.isInteger(id)) satisfied.add(id);
  }
  return satisfied;
};

/**
 * `queue-dag.md` Step 3b: union declared `merge_after` with `stacked_on`. Native create/extend and
 * manual base-branch stacking share the same merge-time edge; a `manual` native verdict only means
 * transport and GitHub topology stay on the base-branch stack.
 * Intermediate issues whose queue `folded_into` (a PR number) equals the top PR's number (or listed in `folded_issues`) satisfy
 * `merge_after` for the top PR and are removed from its blocking list.
 */
export const mapStackMergeAfter = (row: StackMergeAfterRow, opts?: MapStackMergeAfterOptions): number[] => {
  const satisfied = collectSatisfiedFolded(row, opts);
  const out = [...(row.merge_after ?? [])];
  const parent = row.stacked_on;
  if (parent != null && parent !== row.issue && !out.includes(parent)) out.push(parent);
  return out.filter((id) => !satisfied.has(id)).sort((a, b) => a - b);
};

export const mergeAfterFromStackNative = (
  row: StackMergeAfterRow,
  nativeResult: 'created' | 'extended' | 'manual',
  opts?: MapStackMergeAfterOptions,
): { merge_after: number[]; native_applied: boolean } => ({
  merge_after: mapStackMergeAfter(row, opts),
  native_applied: nativeResult !== 'manual',
});
