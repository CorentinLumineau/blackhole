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

  test('walks back over an ignored-path tip whose required check concluded SKIPPED, and fails closed on non-ignored paths', () => {
    const skipped = { name: 'verify main', status: 'completed', conclusion: 'skipped' };
    const mkReader = (tipRows: Parameters<typeof snap>[0], parentRows: Parameters<typeof snap>[0], files: string[]) => {
      let summaryCalls = 0;
      const reader: TargetHealthReader = {
        viewBranchHeadSha: () => sha(1),
        listWorkflowRunsForSha: () => [],
        listCheckRunsSnapshot: (_repo, commitSha) => snap(commitSha === sha(1) ? tipRows : parentRows),
        viewCommitSummary: () => {
          summaryCalls++;
          return { sha: sha(1), files, parentShas: [sha(2)], filesTruncated: false };
        },
      };
      return { reader, calls: () => summaryCalls };
    };
    const query = { repo: 'o/n', branch: 'main', required: ['verify main'], ignored: [], ignoredPaths: ['memory/**'] };
    const parentPass = [{ name: 'verify main', status: 'completed', conclusion: 'success' }];
    const parentFail = [{ name: 'verify main', status: 'completed', conclusion: 'failure' }];

    expect(evaluateTargetHealth(query, mkReader([skipped], parentPass, ['memory/AGENTS.md']).reader).verdict).toBe('green');
    expect(evaluateTargetHealth({ ...query, targetOnly: true }, mkReader([skipped], parentPass, ['memory/AGENTS.md']).reader).verdict).toBe('green');
    expect(evaluateTargetHealth(query, mkReader([skipped], parentFail, ['memory/AGENTS.md']).reader)).toMatchObject({
      verdict: 'red',
      failing: ['verify main'],
    });

    const nonIgnoredSkipped = evaluateTargetHealth(query, mkReader([skipped], parentPass, ['src/app.ts']).reader);
    expect(nonIgnoredSkipped).toMatchObject({
      verdict: 'pending',
      pending: ['verify main'],
      missing_config: 'merge_ready.required_checks',
    });
    expect(targetHealthBlock('main', nonIgnoredSkipped, 'red_only')).toEqual({
      state: 'pending',
      reason: 'main checks pending: verify main (missing_config merge_ready.required_checks: no required check ran on the tip)',
    });
    expect(evaluateTargetHealth({ ...query, targetOnly: true }, mkReader([skipped], parentPass, ['src/app.ts']).reader)).toMatchObject({
      verdict: 'pending',
      pending: ['verify main'],
      missing_config: 'merge_ready.target_required_checks',
    });

    const skippedAndFail = mkReader([skipped, { name: 'verify main', status: 'completed', conclusion: 'failure' }], parentPass, ['memory/AGENTS.md']);
    expect(evaluateTargetHealth(query, skippedAndFail.reader)).toMatchObject({ verdict: 'red', failing: ['verify main'] });
    expect(skippedAndFail.calls()).toBe(0);

    const skippedAndPass = mkReader([skipped, { name: 'verify main', status: 'completed', conclusion: 'success' }], parentFail, ['memory/AGENTS.md']);
    expect(evaluateTargetHealth(query, skippedAndPass.reader).verdict).toBe('green');
    expect(skippedAndPass.calls()).toBe(0);

    const skippedAndRunning = mkReader([skipped, { name: 'verify main', status: 'in_progress', conclusion: null }], parentPass, ['memory/AGENTS.md']);
    const runningVerdict = evaluateTargetHealth(query, skippedAndRunning.reader);
    expect(runningVerdict).toMatchObject({ verdict: 'pending', pending: ['verify main'] });
    expect(runningVerdict.missing_config).toBeUndefined();
    expect(skippedAndRunning.calls()).toBe(0);

    const partialQuery = { ...query, required: ['verify main', 'e2e main'] };
    const partialTip = [
      { name: 'verify main', status: 'completed', conclusion: 'success' },
      { name: 'e2e main', status: 'completed', conclusion: 'skipped' },
    ];
    const parentBothPass = [
      { name: 'verify main', status: 'completed', conclusion: 'success' },
      { name: 'e2e main', status: 'completed', conclusion: 'success' },
    ];
    const parentE2eFail = [
      { name: 'verify main', status: 'completed', conclusion: 'success' },
      { name: 'e2e main', status: 'completed', conclusion: 'failure' },
    ];

    const partialIgnored = mkReader(partialTip, parentE2eFail, ['memory/AGENTS.md']);
    expect(evaluateTargetHealth({ ...partialQuery, targetOnly: true }, partialIgnored.reader)).toMatchObject({
      verdict: 'pending',
      pending: ['e2e main'],
      missing_config: 'merge_ready.target_required_checks',
    });
    const partialSharedIgnored = evaluateTargetHealth(partialQuery, partialIgnored.reader);
    expect(partialSharedIgnored).toMatchObject({ verdict: 'pending', pending: ['e2e main'] });
    expect(partialSharedIgnored.missing_config).toBeUndefined();
    expect(partialIgnored.calls()).toBe(0);

    const partialNonIgnored = mkReader(partialTip, parentBothPass, ['src/app.ts']);
    const partialSharedNonIgnored = evaluateTargetHealth(partialQuery, partialNonIgnored.reader);
    expect(partialSharedNonIgnored).toMatchObject({ verdict: 'pending', pending: ['e2e main'] });
    expect(partialSharedNonIgnored.missing_config).toBeUndefined();
    expect(partialNonIgnored.calls()).toBe(0);

    const bothSkipped = [
      { name: 'verify main', status: 'completed', conclusion: 'skipped' },
      { name: 'e2e main', status: 'completed', conclusion: 'skipped' },
    ];
    expect(evaluateTargetHealth(partialQuery, mkReader(bothSkipped, parentBothPass, ['memory/AGENTS.md']).reader).verdict).toBe('green');
    expect(evaluateTargetHealth({ ...partialQuery, targetOnly: true }, mkReader(bothSkipped, parentBothPass, ['memory/AGENTS.md']).reader).verdict).toBe('green');
    expect(evaluateTargetHealth(partialQuery, mkReader(bothSkipped, parentE2eFail, ['memory/AGENTS.md']).reader)).toMatchObject({
      verdict: 'red',
      failing: ['e2e main'],
    });
  });
});
