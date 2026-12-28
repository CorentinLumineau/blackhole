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

  test('a check of the target list that is not on the tip holds it, and no older commit is read', () => {
    let summaryCalls = 0;
    const reader = (rows: Parameters<typeof snap>[0]): TargetHealthReader => ({
      viewBranchHeadSha: () => sha(1),
      listWorkflowRunsForSha: () => [],
      listCheckRunsSnapshot: () => snap(rows),
      viewCommitSummary: () => {
        summaryCalls++;
        return { sha: sha(1), files: ['memory/a.md'], parentShas: [sha(2)], filesTruncated: false };
      },
    });
    const query = { repo: 'o/n', branch: 'main', required: ['verify main', 'e2e main'], ignored: [], ignoredPaths: ['memory/**'] };
    const running = reader([{ name: 'verify main', status: 'in_progress', conclusion: null }]);
    const held = evaluateTargetHealth({ ...query, targetOnly: true }, running);
    expect(held).toMatchObject({ verdict: 'pending', pending: ['verify main', 'e2e main'], missing_config: 'merge_ready.target_required_checks' });
    expect(targetHealthBlock('main', held, 'red_only')).toEqual({
      state: 'pending',
      reason: 'main checks pending: verify main, e2e main (missing_config merge_ready.target_required_checks: not every check it names ran on the tip)',
    });

    const passed = reader([{ name: 'verify main', status: 'completed', conclusion: 'success' }]);
    expect(evaluateTargetHealth({ ...query, targetOnly: true }, passed)).toMatchObject({ verdict: 'pending', pending: ['e2e main'] });
    expect(evaluateTargetHealth(query, passed).verdict).toBe('green');
    expect(summaryCalls).toBe(0);
  });

  test('the target list walks back over a tip of ignored paths that ran none of its checks', () => {
    const reader: TargetHealthReader = {
      viewBranchHeadSha: () => sha(1),
      listWorkflowRunsForSha: () => [],
      listCheckRunsSnapshot: (_repo, commitSha) => (commitSha === sha(2) ? snap([{ name: 'verify main', status: 'completed', conclusion: 'success' }]) : snap([])),
      viewCommitSummary: (_repo, commitSha) => ({ sha: commitSha, files: ['memory/a.md'], parentShas: [sha(Number(commitSha) + 1)], filesTruncated: false }),
    };
    const query = { repo: 'o/n', branch: 'main', required: ['verify main'], targetOnly: true, ignored: [] };
    expect(evaluateTargetHealth({ ...query, ignoredPaths: ['memory/**'] }, reader).verdict).toBe('green');
    expect(evaluateTargetHealth(query, reader)).toMatchObject({ verdict: 'pending', missing_config: 'merge_ready.target_required_checks' });
  });
});
