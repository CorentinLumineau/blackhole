import { describe, expect, test } from 'bun:test';
import { CADENCE_THRESHOLD, parseFirstParentLog, type PendingCommit } from '../release-policy.ts';
import { CadenceAbortError, type CadencePrepareDeps, type CliArgs } from './deps.ts';
import {
  dryRunStatus,
  evaluateCadence,
  isAlreadyPreparedCadenceRelease,
  prepareCadenceRelease,
  resolveTargetRelease,
  versionFromTag,
} from './prepare.ts';

const HEAD_SHA = 'a'.repeat(40);

function makeCommits(subjects: string[]): PendingCommit[] {
  const raw = subjects
    .map((subject, i) => `\x1e${String(i).padStart(40, '0')}\x1f2026-12-01T10:00:00Z\x1f${subject}\x1f\x1f\nskills/blackhole/SKILL.md\n`)
    .join('');
  return parseFirstParentLog(raw);
}

function makeDeps(overrides: Partial<CadencePrepareDeps> = {}) {
  const logs: string[] = [];
  const errors: string[] = [];
  const written = new Map<string, string>();
  const bumped: string[] = [];
  const fullBatch = Array.from({ length: CADENCE_THRESHOLD }, (_, i) =>
    i === 0 ? 'feat: first (#1)' : `fix: item ${i + 1} (#${i + 1})`,
  );

  const deps: CadencePrepareDeps = {
    log: (m) => logs.push(m),
    error: (m) => errors.push(m),
    pendingCommits: () => makeCommits(fullBatch),
    listVerifyRuns: () => [{ status: 'completed', conclusion: 'success', headSha: HEAD_SHA }],
    latestVTag: () => 'v1.0.0',
    tagDateIso: () => '2020-01-01T00:00:00Z',
    tagExists: () => false,
    remoteTagExists: () => false,
    isVerified: () => true,
    isAncestor: (ancestor, descendant) => ancestor === descendant,
    headSha: () => HEAD_SHA,
    readPkgVersion: () => '1.0.0',
    writeNotes: (tag, md) => {
      written.set(tag, md);
    },
    notesExist: (tag) => written.has(tag),
    bumpVersionAndBuild: (v) => bumped.push(v),
    now: () => new Date('2026-12-03T12:00:00Z'),
    ...overrides,
  };
  return { deps, logs, errors, written, bumped };
}

describe('versionFromTag & resolveTargetRelease', () => {
  test('versionFromTag strips leading v or falls back to pkgVersion', () => {
    expect(versionFromTag('v1.2.3', '0.0.1')).toBe('1.2.3');
    expect(versionFromTag('1.2.3', '0.0.1')).toBe('1.2.3');
    expect(versionFromTag(null, '0.9.0')).toBe('0.9.0');
  });

  test('resolveTargetRelease returns bump, version, and v-prefixed tag', () => {
    const commits = makeCommits(['feat: add feature (#1)']);
    expect(resolveTargetRelease({ count: 1, latestTag: 'v1.0.0', prs: [], baseVersion: '1.0.0' }, commits, '1.0.0')).toEqual({
      bump: 'minor',
      version: '1.1.0',
      tag: 'v1.1.0',
    });
  });
});

describe('evaluateCadence & dryRunStatus', () => {
  test('captures listVerifyRuns error as non-fresh instead of throwing', () => {
    const { deps } = makeDeps({
      listVerifyRuns: () => {
        throw new Error('gh api timeout');
      },
    });
    const evald = evaluateCadence(deps, false);
    expect(evald.freshness).toEqual({ ok: false, sha: null, reason: 'gh api timeout' });
    expect(evald.decision.cut).toBe(false);
    expect(evald.proposedTag).toBeNull();
  });

  test('delegates freshness ancestry check to injected deps.isAncestor for distinct SHAs', () => {
    const runSha = 'b'.repeat(40);
    const tipSha = 'c'.repeat(40);
    const seen: Array<[string, string]> = [];
    const okState = makeDeps({
      listVerifyRuns: () => [{ status: 'completed', conclusion: 'success', headSha: runSha }],
      headSha: () => tipSha,
      isAncestor: (a, b) => {
        seen.push([a, b]);
        return a === runSha && b === tipSha;
      },
    });
    const okEval = evaluateCadence(okState.deps, false);
    expect(seen).toEqual([[runSha, tipSha]]);
    expect(okEval.freshness.ok).toBe(true);
    expect(okEval.decision.cut).toBe(true);

    const staleState = makeDeps({
      listVerifyRuns: () => [{ status: 'completed', conclusion: 'success', headSha: runSha }],
      headSha: () => tipSha,
      isAncestor: () => false,
    });
    const staleEval = evaluateCadence(staleState.deps, false);
    expect(staleEval.freshness.ok).toBe(false);
    expect(staleEval.decision.cut).toBe(false);
  });

  test('dryRunStatus prints JSON or human summary and suppresses cut on Paris Sunday', async () => {
    const baseArgs: CliArgs = { prepare: false, cut: false, force: false, json: false };
    const textState = makeDeps();
    const textStatus = await dryRunStatus(baseArgs, textState.deps);
    expect(textStatus.cut).toBe(true);
    expect(textStatus.proposedTag).toBe('v1.1.0');
    expect(textState.logs).toContain('  Would cut release: yes');
    expect(textState.logs).toContain('  Proposed tag: v1.1.0 (minor)');

    const sundayState = makeDeps({ now: () => new Date('2026-12-06T12:00:00Z') });
    const sundayStatus = await dryRunStatus({ ...baseArgs, json: true }, sundayState.deps);
    expect(sundayStatus.cut).toBe(false);
    expect(sundayStatus.proposedTag).toBeNull();
    expect(JSON.parse(sundayState.logs[0]!)).toEqual(sundayStatus);
  });

  test('dryRunStatus gates --force on Verify freshness', async () => {
    const oneCommit = makeCommits(['feat: single change (#1)']);
    const failedVerify = () => [{ status: 'completed', conclusion: 'failure', headSha: HEAD_SHA }];

    const unverifiedJson = makeDeps({ pendingCommits: () => oneCommit, listVerifyRuns: failedVerify });
    const jsonStatus = await dryRunStatus({ prepare: false, cut: false, force: true, json: true }, unverifiedJson.deps);
    expect(jsonStatus).toMatchObject({
      class: 'force',
      cut: false,
      proposedTag: null,
      proposedBump: null,
      freshness: { ok: false },
    });

    const unverifiedText = makeDeps({ pendingCommits: () => oneCommit, listVerifyRuns: failedVerify });
    const textStatus = await dryRunStatus({ prepare: false, cut: false, force: true, json: false }, unverifiedText.deps);
    expect(textStatus.cut).toBe(false);
    expect(unverifiedText.logs).toContain('  Would cut release: no');
    expect(unverifiedText.logs).toContain(`  Verify freshness not satisfied: ${textStatus.freshness.reason}`);
    expect(unverifiedText.logs.some((l) => l.includes('Proposed tag:'))).toBe(false);

    const verifiedText = makeDeps({ pendingCommits: () => oneCommit });
    const verifiedStatus = await dryRunStatus({ prepare: false, cut: false, force: true, json: false }, verifiedText.deps);
    expect(verifiedStatus).toMatchObject({
      class: 'force',
      cut: true,
      proposedTag: 'v1.1.0',
      proposedBump: 'minor',
      freshness: { ok: true },
    });
    expect(verifiedText.logs).toContain('  Would cut release: yes');
    expect(verifiedText.logs.some((l) => l.includes('Verify freshness not satisfied'))).toBe(false);
  });
});

describe('isAlreadyPreparedCadenceRelease & prepareCadenceRelease', () => {
  test('isAlreadyPreparedCadenceRelease requires all five legs', () => {
    const preparedCommits = makeCommits(['chore(release): prepare v1.1.0 [skip release]']);
    const ready = makeDeps({
      pendingCommits: () => preparedCommits,
      notesExist: () => true,
      readPkgVersion: () => '1.1.0',
    });
    expect(isAlreadyPreparedCadenceRelease('v1.1.0', '1.1.0', 'v1.0.0', ready.deps)).toBe(true);
    expect(isAlreadyPreparedCadenceRelease('v1.1.0', '1.1.0', 'v1.0.0', { ...ready.deps, tagExists: () => true })).toBe(false);
    expect(isAlreadyPreparedCadenceRelease('v1.1.0', '1.1.0', 'v1.0.0', { ...ready.deps, remoteTagExists: () => true })).toBe(false);
    expect(isAlreadyPreparedCadenceRelease('v1.1.0', '1.1.0', 'v1.0.0', { ...ready.deps, notesExist: () => false })).toBe(false);
    expect(isAlreadyPreparedCadenceRelease('v1.1.0', '1.1.0', 'v1.0.0', { ...ready.deps, readPkgVersion: () => '1.0.0' })).toBe(false);
  });

  test('prepareCadenceRelease writes notes and bumps version on cut, or returns null when skipped', async () => {
    const args: CliArgs = { prepare: true, cut: false, force: false, json: false };
    const ready = makeDeps();
    expect(await prepareCadenceRelease(args, ready.deps)).toBe('v1.1.0');
    expect(ready.written.has('v1.1.0')).toBe(true);
    expect(ready.bumped).toEqual(['1.1.0']);

    const empty = makeDeps({ pendingCommits: () => [] });
    expect(await prepareCadenceRelease(args, empty.deps)).toBeNull();
    expect(empty.logs).toContain('Nothing to release.');

    const forceUnverified = makeDeps({
      pendingCommits: () => makeCommits(['feat: single change (#1)']),
      listVerifyRuns: () => [{ status: 'completed', conclusion: 'failure', headSha: HEAD_SHA }],
    });
    expect(await prepareCadenceRelease({ ...args, force: true }, forceUnverified.deps)).toBeNull();
    expect(forceUnverified.written.size).toBe(0);
    expect(forceUnverified.bumped).toEqual([]);
    expect(forceUnverified.logs.some((l) => l.startsWith('Verify freshness not satisfied:'))).toBe(true);
  });

  test('prepareCadenceRelease throws CadenceAbortError when baseline tag is missing or tag/notes already exist', async () => {
    const args: CliArgs = { prepare: true, cut: false, force: false, json: false };
    const cases: Array<[string, Partial<CadencePrepareDeps>, string]> = [
      ['no baseline tag', { latestVTag: () => null }, 'No v* tag found'],
      ['existing tag', { tagExists: () => true }, 'Tag v1.1.0 already exists'],
      ['existing notes', { notesExist: () => true }, 'Release notes already exist'],
    ];
    for (const [, overrides, expectedError] of cases) {
      const state = makeDeps(overrides);
      await expect(prepareCadenceRelease(args, state.deps, { skipPolicyCheck: true })).rejects.toThrow(CadenceAbortError);
      expect(state.errors.join('\n')).toContain(expectedError);
    }
  });
});
