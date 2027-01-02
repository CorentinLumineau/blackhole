import { describe, expect, test } from 'bun:test';
import { CADENCE_THRESHOLD, parseFirstParentLog, type PendingCommit } from '../release-policy.ts';
import type { CadenceHandoverDeps, CliArgs, ReleaseCadenceDeps } from './deps.ts';
import { cutRelease, handOverUnpublished } from './cut.ts';

const HEAD_SHA = 'a'.repeat(40);
const CUT_ARGS: CliArgs = { prepare: false, cut: true, force: false, json: false };

function makeCommits(subjects: string[]): PendingCommit[] {
  const raw = subjects
    .map((subject, i) => `\x1e${String(i).padStart(40, '0')}\x1f2026-12-01T10:00:00Z\x1f${subject}\x1f\x1f\nskills/blackhole/SKILL.md\n`)
    .join('');
  return parseFirstParentLog(raw);
}

function makeDeps(overrides: Partial<ReleaseCadenceDeps> = {}) {
  const logs: string[] = [];
  const errors: string[] = [];
  const handedOver: string[] = [];
  const tagged: string[] = [];
  const pushed: string[] = [];
  const gitCalls: string[] = [];
  const notes = new Map<string, string>();

  const fullBatch = Array.from({ length: CADENCE_THRESHOLD }, (_, i) =>
    i === 0 ? 'feat: cadence (#1)' : `fix: change ${i + 1} (#${i + 1})`,
  );

  const deps: ReleaseCadenceDeps = {
    env: { CI: 'true', RELEASE_CADENCE_ENABLED: 'true' },
    git: (cmd) => {
      gitCalls.push(cmd);
      if (cmd === 'git log -1 --format=%s') return 'feat: cadence (#1)';
      if (cmd === 'git rev-parse HEAD') return HEAD_SHA;
      return '';
    },
    log: (m) => logs.push(m),
    error: (m) => errors.push(m),
    pendingCommits: () => makeCommits(fullBatch),
    listVerifyRuns: () => [{ status: 'completed', conclusion: 'success', headSha: HEAD_SHA }],
    latestVTag: () => 'v1.0.0',
    tagDateIso: () => '2020-01-01T00:00:00Z',
    tagCreatedIso: () => '2026-12-03T11:00:00Z',
    tagExists: () => false,
    remoteTagExists: () => false,
    releaseState: () => 'none',
    reportUnpublished: (tag) => handedOver.push(tag),
    isVerified: () => true,
    isAncestor: (ancestor, descendant) => ancestor === descendant,
    headSha: () => HEAD_SHA,
    readPkgVersion: () => '1.0.0',
    writeNotes: (tag, md) => {
      notes.set(tag, md);
    },
    notesExist: (tag) => notes.has(tag),
    bumpVersionAndBuild: () => undefined,
    validateRelease: () => undefined,
    tagRelease: (tag) => {
      tagged.push(tag);
    },
    pushRelease: (tag) => {
      pushed.push(tag);
      return true;
    },
    configureGitIdentity: () => undefined,
    now: () => new Date('2026-12-03T12:00:00Z'),
    ...overrides,
  };
  return { deps, logs, errors, handedOver, tagged, pushed, gitCalls, notes };
}

describe('handOverUnpublished', () => {
  test('reports an unpublished remote tag older than 30 minutes using only CadenceHandoverDeps', () => {
    const logs: string[] = [];
    const handedOver: string[] = [];
    const handoverDeps: CadenceHandoverDeps = {
      log: (m) => logs.push(m),
      remoteTagExists: () => true,
      releaseState: () => 'none',
      tagCreatedIso: () => '2026-12-03T11:00:00Z',
      reportUnpublished: (tag) => handedOver.push(tag),
      now: () => new Date('2026-12-03T12:00:00Z'),
    };
    handOverUnpublished('v1.0.0', null, CUT_ARGS, handoverDeps);
    expect(handedOver).toEqual(['v1.0.0']);
  });

  test('skips handover for draft, within grace period, superseded by cut, or Paris Sunday', () => {
    const draft = makeDeps({ remoteTagExists: () => true, releaseState: () => 'draft' });
    handOverUnpublished('v1.0.0', null, CUT_ARGS, draft.deps);
    expect(draft.handedOver).toEqual([]);

    const fresh = makeDeps({ remoteTagExists: () => true, tagCreatedIso: () => '2026-12-03T11:45:00Z' });
    handOverUnpublished('v1.0.0', null, CUT_ARGS, fresh.deps);
    expect(fresh.handedOver).toEqual([]);

    const superseded = makeDeps({ remoteTagExists: () => true });
    handOverUnpublished('v1.0.0', 'v1.1.0', CUT_ARGS, superseded.deps);
    expect(superseded.handedOver).toEqual([]);
    expect(superseded.logs).toContain('Tag v1.0.0 is left without a GitHub Release: v1.1.0 was cut instead.');

    const sunday = makeDeps({ remoteTagExists: () => true, now: () => new Date('2026-12-06T12:00:00Z') });
    handOverUnpublished('v1.0.0', null, CUT_ARGS, sunday.deps);
    expect(sunday.handedOver).toEqual([]);
  });
});

describe('cutRelease', () => {
  test('skips when kill switch is false in CI', async () => {
    const state = makeDeps({ env: { CI: 'true', RELEASE_CADENCE_ENABLED: 'false' } });
    await cutRelease(CUT_ARGS, state.deps);
    expect(state.tagged).toEqual([]);
    expect(state.logs[0]).toContain('kill switch');
  });

  test('cuts, commits, tags, and pushes a full batch', async () => {
    const state = makeDeps();
    await cutRelease(CUT_ARGS, state.deps);
    expect(state.tagged).toEqual(['v1.1.0']);
    expect(state.pushed).toEqual(['v1.1.0']);
    expect(state.gitCalls.some((c) => c.startsWith('git commit -m "chore(release): prepare v1.1.0 [skip release]"'))).toBe(true);
  });

  test('swallows releaseState error after a new tag was pushed, but rethrows when nothing was cut', async () => {
    const failing = () => {
      throw new Error('HTTP 502');
    };
    const pushed = makeDeps({ remoteTagExists: (tag) => tag === 'v1.0.0', releaseState: failing });
    await cutRelease(CUT_ARGS, pushed.deps);
    expect(pushed.pushed).toEqual(['v1.1.0']);
    expect(pushed.logs.some((l) => l.includes('HTTP 502'))).toBe(true);

    const idle = makeDeps({
      remoteTagExists: (tag) => tag === 'v1.0.0',
      pendingCommits: () => [],
      releaseState: failing,
    });
    await expect(cutRelease(CUT_ARGS, idle.deps)).rejects.toThrow('HTTP 502');
  });

  test.each([
    [
      'forced cut (--force)',
      { ...CUT_ARGS, force: true },
      { pendingCommits: () => makeCommits(['feat: single change (#1)']) },
    ],
    [
      'resumable prepared commit',
      CUT_ARGS,
      {
        pendingCommits: () =>
          makeCommits([
            'fix: follow-up (#2)',
            'chore(release): prepare v1.1.0 [skip release]',
            'feat: first (#1)',
          ]),
        git: (cmd: string) => (cmd === 'git log -1 --format=%s' ? 'fix: follow-up (#2)' : HEAD_SHA),
        readPkgVersion: () => '1.1.0',
        notesExist: (tag: string) => tag === 'v1.1.0',
      },
    ],
  ])('aborts post-lock when Verify freshness turns false on %s', async (_label, args, overrides) => {
    let verifyReads = 0;
    const state = makeDeps({
      ...overrides,
      listVerifyRuns: () => [
        {
          status: 'completed',
          conclusion: ++verifyReads === 1 ? 'success' : 'failure',
          headSha: HEAD_SHA,
        },
      ],
    });
    await cutRelease(args, state.deps);
    expect(verifyReads).toBe(2);
    expect(state.tagged).toEqual([]);
    expect(state.pushed).toEqual([]);
    expect(state.logs.some((l) => /Post-lock re-check:.*Verify freshness not satisfied:/.test(l))).toBe(true);
  });
});
