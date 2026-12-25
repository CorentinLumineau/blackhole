import { describe, expect, spyOn, test } from 'bun:test';
import { parseFirstParentLog, type PendingCommit } from '../release-policy.ts';
import type { ReleaseCadenceDeps } from './deps.ts';
import {
  dispatchM8State,
  resumeHeadOrphan,
  tagAndPush,
  tagReleaseOnceOrFail,
  type CutContext,
} from './cut-state.ts';

class ProcessExitError extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
  }
}

async function expectExitOne(run: () => unknown): Promise<void> {
  const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ProcessExitError(code);
  }) as never);
  try {
    await expect(Promise.resolve().then(run)).rejects.toThrow(ProcessExitError);
    expect(exitSpy).toHaveBeenCalledWith(1);
  } finally {
    exitSpy.mockRestore();
  }
}

function makeCommits(subjects: string[]): PendingCommit[] {
  const raw = subjects
    .map((subject, i) => `\x1e${String(i).padStart(40, '0')}\x1f2026-12-01T10:00:00Z\x1f${subject}\x1f\x1f\nskills/blackhole/SKILL.md\n`)
    .join('');
  return parseFirstParentLog(raw);
}

function makeDeps(overrides: Partial<ReleaseCadenceDeps> = {}) {
  const logs: string[] = [];
  const errors: string[] = [];
  const gitCalls: string[] = [];
  const tagged: Array<[string, string | undefined]> = [];
  const pushed: string[] = [];

  const deps: ReleaseCadenceDeps = {
    env: { CI: 'true' },
    git: (cmd) => {
      gitCalls.push(cmd);
      return '';
    },
    exec: () => '',
    log: (m) => logs.push(m),
    error: (m) => errors.push(m),
    pendingCommits: () => [],
    listVerifyRuns: () => [],
    latestVTag: () => 'v1.0.0',
    tagDateIso: () => '2020-01-01T00:00:00Z',
    tagCreatedIso: () => null,
    tagExists: () => false,
    remoteTagExists: () => false,
    releaseState: () => 'none',
    reportUnpublished: () => undefined,
    isVerified: () => true,
    isAncestor: (ancestor, descendant) => ancestor === descendant,
    headSha: () => '0'.repeat(40),
    readPkgVersion: () => '1.1.0',
    writeNotes: () => undefined,
    notesExist: () => false,
    bumpVersionAndBuild: () => undefined,
    validateRelease: () => undefined,
    tagRelease: (tag, rev) => {
      tagged.push([tag, rev]);
    },
    pushRelease: (tag) => {
      pushed.push(tag);
      return true;
    },
    configureGitIdentity: () => undefined,
    now: () => new Date('2026-12-03T12:00:00Z'),
    ...overrides,
  };
  return { deps, logs, errors, gitCalls, tagged, pushed };
}

function makeCtx(deps: ReleaseCadenceDeps, overrides: Partial<CutContext> = {}): CutContext {
  return {
    commits: makeCommits(['chore(release): prepare v1.1.0 [skip release]']),
    pendingShipped: 0,
    pkgVersion: '1.1.0',
    headSubject: 'chore(release): prepare v1.1.0 [skip release]',
    latestTag: 'v1.0.0',
    deps,
    ...overrides,
  };
}

describe('tagAndPush & tagReleaseOnceOrFail', () => {
  test('tags, pushes, and returns tag on success', () => {
    const state = makeDeps();
    expect(tagAndPush('v1.1.0', state.deps, 'abc')).toBe('v1.1.0');
    expect(state.tagged).toEqual([['v1.1.0', 'abc']]);
    expect(state.pushed).toEqual(['v1.1.0']);
  });

  test('deletes local tag and logs CI warning when main moved during push', () => {
    const state = makeDeps({ pushRelease: () => false });
    expect(tagAndPush('v1.1.0', state.deps)).toBeNull();
    expect(state.gitCalls).toContain('git tag -d v1.1.0');
    expect(state.logs[0]).toStartWith('::warning title=Release cut superseded::main moved while v1.1.0');
  });

  test('cleans up local tag and exits 1 when push throws', async () => {
    const state = makeDeps({
      pushRelease: () => {
        throw new Error('rejected');
      },
    });
    await expectExitOne(() => tagAndPush('v1.1.0', state.deps));
    expect(state.gitCalls).toContain('git tag -d v1.1.0');
    expect(state.errors[0]).toBe('git push failed for tag v1.1.0: rejected');
  });

  test('tagReleaseOnceOrFail logs tracking issue and exits 1 when validateRelease throws', async () => {
    const state = makeDeps({
      validateRelease: () => {
        throw new Error('ls-remote failed');
      },
    });
    await expectExitOne(() => tagReleaseOnceOrFail('v1.1.0', state.deps));
    expect(state.errors[0]).toContain('Tagging refused for v1.1.0: ls-remote failed');
  });
});

describe('dispatchM8State', () => {
  test('handles tag-without-release and nothing-pending', async () => {
    const state = makeDeps();
    expect(await dispatchM8State('tag-without-release', makeCtx(state.deps))).toEqual({ handled: true, tag: null });
    expect(await dispatchM8State('nothing-pending', makeCtx(state.deps))).toEqual({ handled: false });
  });

  test('exits 1 on conflict', async () => {
    const state = makeDeps();
    await expectExitOne(() => dispatchM8State('conflict', makeCtx(state.deps)));
    expect(state.errors[0]).toContain('Manifest version disagrees with release tags');
  });

  test('handles done for published, remote-unpublished, skip-release, and local-only retag refusal', async () => {
    const published = makeDeps({ tagExists: () => true, releaseState: () => 'published' });
    expect(await dispatchM8State('done', makeCtx(published.deps))).toEqual({ handled: true, tag: null });
    expect(published.logs[0]).toContain('already released');

    const remoteOnly = makeDeps({ remoteTagExists: () => true });
    expect(await dispatchM8State('done', makeCtx(remoteOnly.deps))).toEqual({ handled: true, tag: null });

    const localSkip = makeDeps({ tagExists: () => true, notesExist: () => false });
    expect(await dispatchM8State('done', makeCtx(localSkip.deps, { pendingShipped: 1 }))).toEqual({
      handled: true,
      tag: null,
    });
    expect(localSkip.logs[0]).toContain('[skip release]');

    const localReady = makeDeps({ tagExists: () => true, notesExist: () => true });
    await expectExitOne(() => dispatchM8State('done', makeCtx(localReady.deps)));
    expect(localReady.errors).toEqual(['Tag already exists. Refusing to retag.']);
  });

  test('handles release-commit-without-tag with and without orphan subject', async () => {
    const state = makeDeps();
    expect(await dispatchM8State('release-commit-without-tag', makeCtx(state.deps))).toEqual({
      handled: true,
      tag: 'v1.1.0',
    });
    expect(state.tagged).toEqual([['v1.1.0', '0'.repeat(40)]]);

    const nonOrphan = makeDeps();
    expect(
      await dispatchM8State('release-commit-without-tag', makeCtx(nonOrphan.deps, { headSubject: 'feat: normal' })),
    ).toEqual({ handled: false });
  });
});

describe('resumeHeadOrphan', () => {
  test('returns handled false unless HEAD is an untagged prepare commit', () => {
    expect(resumeHeadOrphan('feat: plain', makeDeps().deps)).toEqual({ handled: false });
    expect(resumeHeadOrphan('chore(release): prepare v1.1.0 [skip release]', makeDeps({ tagExists: () => true }).deps)).toEqual({
      handled: false,
    });

    const state = makeDeps();
    expect(resumeHeadOrphan('chore(release): prepare v1.1.0 [skip release]', state.deps)).toEqual({
      handled: true,
      tag: 'v1.1.0',
    });
  });
});
