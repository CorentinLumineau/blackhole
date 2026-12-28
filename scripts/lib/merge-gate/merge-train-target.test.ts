import { describe, expect, test } from 'bun:test';
import { MAX_TARGET_WALKBACK_COMMITS } from './merge-train-schema.ts';
import { allPathsIgnored, evaluateTargetHealth, targetHealthBlock, type TargetHealthReader } from './merge-train-target.ts';

const sha = (n: number): string => String(n).padStart(40, '0');
const snap = (rows: { name: string; status: string; conclusion: string | null }[]) => ({ check_runs: rows, check_runs_total_count: rows.length });

describe('merge-train-target', () => {
  test('targetHealthBlock formats reasons cleanly when check name arrays are empty', () => {
    expect(targetHealthBlock('main', { verdict: 'red', failing: [], pending: [], ignored: [] })).toEqual({
      state: 'red',
      reason: 'main checks red',
    });
    expect(targetHealthBlock('main', { verdict: 'pending', failing: [], pending: [], ignored: [] })).toEqual({
      state: 'pending',
      reason: 'main checks pending',
    });
  });

  test('allPathsIgnored supports multiple globs', () => {
    expect(allPathsIgnored(['docs/a.md', 'memory/b.md'], ['docs/**', 'memory/**'])).toBe(true);
    expect(allPathsIgnored(['docs/a.md', 'src/b.ts'], ['docs/**', 'memory/**'])).toBe(false);
  });

  test('evaluateTargetHealth does not call viewCommitSummary when ignoredPaths is empty', () => {
    let summaryCalls = 0;
    const reader: TargetHealthReader = {
      viewBranchHeadSha: () => sha(1),
      listWorkflowRunsForSha: () => [],
      listCheckRunsSnapshot: () => snap([]),
      viewCommitSummary: () => {
        summaryCalls++;
        return { sha: sha(1), files: ['memory/a.md'], parentShas: [sha(2)], filesTruncated: false };
      },
    };
    const verdict = evaluateTargetHealth({ repo: 'o/n', branch: 'main', required: ['verify'], ignored: [] }, reader);
    expect(verdict).toMatchObject({ verdict: 'pending', missing_config: 'merge_ready.required_checks' });
    expect(summaryCalls).toBe(0);
  });

  test('evaluateTargetHealth stops at root commits and bounds walkback at MAX_TARGET_WALKBACK_COMMITS', () => {
    const rootReader: TargetHealthReader = {
      viewBranchHeadSha: () => sha(1),
      listWorkflowRunsForSha: () => [],
      listCheckRunsSnapshot: () => snap([]),
      viewCommitSummary: () => ({ sha: sha(1), files: ['memory/a.md'], parentShas: [], filesTruncated: false }),
    };
    expect(
      evaluateTargetHealth({ repo: 'o/n', branch: 'main', required: ['verify'], ignored: [], ignoredPaths: ['memory/**'] }, rootReader),
    ).toMatchObject({ verdict: 'pending', missing_config: 'merge_ready.required_checks' });

    let walked = 0;
    const deepGreenAt = MAX_TARGET_WALKBACK_COMMITS + 2;
    const deepReader: TargetHealthReader = {
      viewBranchHeadSha: () => sha(1),
      listWorkflowRunsForSha: () => [],
      listCheckRunsSnapshot: (_repo, commitSha) =>
        commitSha === sha(deepGreenAt) ? snap([{ name: 'verify', status: 'completed', conclusion: 'success' }]) : snap([]),
      viewCommitSummary: (_repo, commitSha) => {
        walked++;
        const next = Number(commitSha) + 1;
        return { sha: commitSha, files: ['memory/a.md'], parentShas: [sha(next)], filesTruncated: false };
      },
    };
    const capped = evaluateTargetHealth({ repo: 'o/n', branch: 'main', required: ['verify'], ignored: [], ignoredPaths: ['memory/**'] }, deepReader);
    expect(walked).toBe(MAX_TARGET_WALKBACK_COMMITS);
    expect(capped).toMatchObject({ verdict: 'pending', missing_config: 'merge_ready.required_checks' });
  });
});
