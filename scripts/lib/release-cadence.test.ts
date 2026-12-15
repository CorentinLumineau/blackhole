import { describe, expect, test } from 'bun:test';
import {
  CADENCE_THRESHOLD,
  NOTES_FOOTER,
  buildDeterministicNotes,
  cadenceEnvAllowsCut,
  classifyBatch,
  earlyCutVersion,
  higherCutVersion,
  headHasSkipRelease,
  isEuropeParisSunday,
  shouldSkipCadenceForParisSunday,
  orphanReleaseTag,
  preparedReleaseTagRev,
  releasePrepareSubject,
  selectBatch,
  type MergedPr,
} from './release-cadence.ts';
import { CADENCE_THRESHOLD as POLICY_THRESHOLD, type PendingCommit } from './release-policy.ts';

function pr(number: number, title: string, body = '', mergedAt = '2026-11-01T00:00:00Z'): MergedPr {
  return { number, title, body, mergedAt };
}

function batchOf(count: number, title = 'chore: n'): MergedPr[] {
  return Array.from({ length: count }, (_, i) =>
    pr(i + 1, `${title} ${i + 1}`, '', `2026-11-01T00:${String(i).padStart(2, '0')}:00Z`),
  );
}

describe('CADENCE_THRESHOLD', () => {
  test('is defined once in release-policy and re-exported', () => {
    expect(CADENCE_THRESHOLD).toBe(10);
    expect(POLICY_THRESHOLD).toBe(10);
  });
});

describe('earlyCutVersion', () => {
  test('returns the package version when strictly above the tag version', () => {
    expect(earlyCutVersion('0.31.0', '0.30.1')).toBe('0.31.0');
    expect(earlyCutVersion('0.30.2', '0.30.1')).toBe('0.30.2');
    expect(earlyCutVersion('1.0.0', '0.99.99')).toBe('1.0.0');
  });

  test('returns null for equal, lower or unparsable input', () => {
    expect(earlyCutVersion('0.30.1', '0.30.1')).toBeNull();
    expect(earlyCutVersion('0.30.0', '0.30.1')).toBeNull();
    expect(earlyCutVersion('garbage', '0.30.1')).toBeNull();
    expect(earlyCutVersion('0.31.0', 'v0.30.1')).toBeNull();
    expect(earlyCutVersion('0.31.0-beta.1', '0.30.1')).toBeNull();
  });
});

describe('isEuropeParisSunday', () => {
  test('Saturday 22:17 UTC in CEST is Sunday in Paris', () => {
    expect(isEuropeParisSunday(new Date('2026-06-06T22:17:00Z'))).toBe(true);
    expect(shouldSkipCadenceForParisSunday(new Date('2026-06-06T22:17:00Z'), false)).toBe(true);
    expect(shouldSkipCadenceForParisSunday(new Date('2026-06-06T22:17:00Z'), true)).toBe(false);
  });

  test('Saturday 22:17 UTC in CET is still Saturday in Paris', () => {
    expect(isEuropeParisSunday(new Date('2026-12-05T22:17:00Z'))).toBe(false);
    expect(shouldSkipCadenceForParisSunday(new Date('2026-12-05T22:17:00Z'), false)).toBe(false);
  });

  test('Sunday UTC morning is Sunday in Paris', () => {
    expect(isEuropeParisSunday(new Date('2026-12-06T00:17:00Z'))).toBe(true);
  });

  test('Monday UTC is not Sunday in Paris', () => {
    expect(isEuropeParisSunday(new Date('2026-12-07T00:17:00Z'))).toBe(false);
  });
});

describe('cadenceEnvAllowsCut', () => {
  test('local (non-CI) cuts are allowed without the repo variable', () => {
    expect(cadenceEnvAllowsCut({})).toBe(true);
  });

  test('CI with the kill switch set to false is a no-op', () => {
    expect(cadenceEnvAllowsCut({ CI: 'true', RELEASE_CADENCE_ENABLED: 'false' })).toBe(false);
  });

  test('CI with the variable unset or empty cuts (on by default)', () => {
    expect(cadenceEnvAllowsCut({ CI: 'true' })).toBe(true);
    expect(cadenceEnvAllowsCut({ CI: 'true', RELEASE_CADENCE_ENABLED: '' })).toBe(true);
  });

  test('CI with RELEASE_CADENCE_ENABLED=true is allowed', () => {
    expect(cadenceEnvAllowsCut({ CI: 'true', RELEASE_CADENCE_ENABLED: 'true' })).toBe(true);
  });
});

describe('headHasSkipRelease', () => {
  test('detects the marker in a conventional release subject', () => {
    expect(headHasSkipRelease('chore(release): prepare v1.2.3 [skip release]')).toBe(true);
    expect(headHasSkipRelease('feat: something else')).toBe(false);
  });
});

describe('selectBatch', () => {
  test('selectBatch caps at CADENCE_THRESHOLD even when N > CADENCE_THRESHOLD', () => {
    const selected = selectBatch(batchOf(45), CADENCE_THRESHOLD);
    expect(selected).toHaveLength(CADENCE_THRESHOLD);
    expect(selected[0]?.number).toBe(1);
    expect(selected[CADENCE_THRESHOLD - 1]?.number).toBe(CADENCE_THRESHOLD);
  });
});

describe('classifyBatch', () => {
  test('feat titles bump minor; otherwise patch', () => {
    expect(classifyBatch([pr(1, 'fix: crash')], '0.30.1')).toEqual({ bump: 'patch', nextVersion: '0.30.2' });
    expect(classifyBatch([pr(1, 'chore: ci'), pr(2, 'feat: new mode')], '0.30.1')).toEqual({
      bump: 'minor',
      nextVersion: '0.31.0',
    });
  });

  test('BREAKING CHANGE footer or type! is major, never a major: prefix', () => {
    expect(classifyBatch([pr(1, 'fix: x', 'BREAKING CHANGE: new config shape')], '0.30.1')).toEqual({
      bump: 'major',
      nextVersion: '1.0.0',
    });
    expect(classifyBatch([pr(1, 'feat!: drop the old flag')], '0.30.1')).toEqual({
      bump: 'major',
      nextVersion: '1.0.0',
    });
    expect(classifyBatch([pr(1, 'major: not a conventional type')], '0.30.1')).toEqual({
      bump: 'patch',
      nextVersion: '0.30.2',
    });
  });

  test('prose mentioning breaking changes does not bump major', () => {
    expect(classifyBatch([pr(1, 'docs: note there are no breaking changes')], '1.2.3')).toEqual({
      bump: 'patch',
      nextVersion: '1.2.4',
    });
  });
});

describe('buildDeterministicNotes', () => {
  test('writes grouped, TEMPLATE-shaped notes with no PR links, long enough to validate', () => {
    const notes = buildDeterministicNotes('v0.31.0', [
      pr(10, 'feat(release): add cadence'),
      pr(11, 'fix(launch-gate): skip red Verify'),
      pr(12, 'chore: docs'),
    ]);
    expect(notes.startsWith('## Release — backlog-campaign v0.31.0')).toBe(true);
    expect(notes).toContain("### ✨ What's new in v0.31.0");
    expect(notes).toContain('#### Launch gate');
    expect(notes).toContain('- Skip red Verify');
    expect(notes).toContain('#### Releases');
    expect(notes).toContain('- Add cadence');
    expect(notes).not.toContain('chore: docs');
    expect(notes).not.toMatch(/#\d/);
    expect(notes).not.toContain('/pull/');
    expect(notes).toContain(NOTES_FOOTER);
    expect(notes.trim().length).toBeGreaterThanOrEqual(100);
  });

  test('empty batch still produces a valid-length fallback paragraph', () => {
    const notes = buildDeterministicNotes('v0.31.1', []);
    expect(notes).toContain('maintenance and internal work');
    expect(notes.trim().length).toBeGreaterThanOrEqual(100);
  });
});

describe('higherCutVersion', () => {
  test('keeps the bumped version when the classification is not above it', () => {
    expect(higherCutVersion('0.30.2', '0.30.2')).toBe('0.30.2');
    expect(higherCutVersion('0.31.0', '0.30.2')).toBe('0.31.0');
  });

  test('takes the classified version when it is above the bumped one', () => {
    expect(higherCutVersion('0.30.2', '0.31.0')).toBe('0.31.0');
    expect(higherCutVersion('0.34.1', '1.0.0')).toBe('1.0.0');
  });
});

describe('orphanReleaseTag', () => {
  test('extracts the tag from a cadence prepare subject', () => {
    expect(orphanReleaseTag('chore(release): prepare v1.2.0 [skip release]')).toBe('v1.2.0');
  });

  test('returns null for unrelated, unmarked and prerelease subjects', () => {
    expect(orphanReleaseTag('fix(x): y (#1)')).toBeNull();
    expect(orphanReleaseTag('chore(release): prepare v1.2.0')).toBeNull();
    expect(orphanReleaseTag('chore(release): prepare v1.2.0-rc.1 [skip release]')).toBeNull();
  });

  test('round-trips with releasePrepareSubject', () => {
    expect(orphanReleaseTag(releasePrepareSubject('v3.14.15'))).toBe('v3.14.15');
  });
});

describe('preparedReleaseTagRev', () => {
  const commit = (sha: string, subject: string, paths: string[]): PendingCommit => ({
    sha, committedAt: '2026-12-15T00:00:00Z', subject, body: '', paths, prNumber: null, isReleaseCommit: false,
  });
  const prepare = commit('p', releasePrepareSubject('v1.2.0'), ['package.json', '.github/releases/v1.2.0.md']);
  const attest = (sha: string) => commit(sha, 'chore(e2e): attest v1.2.0', ['e2e/attestation.json']);

  test('tags the prepare commit when it is the newest', () => {
    expect(preparedReleaseTagRev([prepare], 'v1.2.0')).toBe('p');
  });

  test('tags the newest of several attestation-only commits on top', () => {
    expect(preparedReleaseTagRev([attest('a2'), attest('a1'), prepare], 'v1.2.0')).toBe('a2');
  });

  test('falls back to the prepare commit when a commit on top lists no path', () => {
    expect(preparedReleaseTagRev([commit('m', 'Merge branch', []), prepare], 'v1.2.0')).toBe('p');
  });

  test('falls back to the prepare commit when a commit on top changes the attestation and anything else', () => {
    expect(preparedReleaseTagRev([commit('x', 'chore: mixed', ['e2e/attestation.json', 'README.md']), prepare], 'v1.2.0')).toBe('p');
  });

  test('is undefined when no pending commit prepares the tag', () => {
    expect(preparedReleaseTagRev([attest('a1')], 'v1.2.0')).toBeUndefined();
  });
});
