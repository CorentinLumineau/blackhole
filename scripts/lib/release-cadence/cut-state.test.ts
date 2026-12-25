import { describe, expect, test } from 'bun:test';
import { parseFirstParentLog, type PendingCommit } from '../release-policy.ts';
import { CadenceAbortError, type CadenceCutStateDeps } from './deps.ts';
import {
  dispatchM8State,
  resumeHeadOrphan,
  tagAndPush,
  tagReleaseOnceOrFail,
  type CutContext,
} from './cut-state.ts';

async function expectCadenceAbort(run: () => unknown): Promise<CadenceAbortError> {
  try {
    await Promise.resolve().then(run);
  } catch (error) {
    expect(error).toBeInstanceOf(CadenceAbortError);
    expect((error as CadenceAbortError).exitCode).toBe(1);
    return error as CadenceAbortError;
  }
  throw new Error('Expected CadenceAbortError to be thrown');
}

function makeCommits(subjects: string[]): PendingCommit[] {
  const raw = subjects
    .map((subject, i) => `\x1e${String(i).padStart(40, '0')}\x1f2026-12-01T10:00:00Z\x1f${subject}\x1f\x1f\nskills/blackhole/SKILL.md\n`)
    .join('');
  return parseFirstParentLog(raw);
}

function makeDeps(overrides: Partial<CadenceCutStateDeps> = {}) {
  const logs: string[] = [];
  const errors: string[] = [];
  const gitCalls: string[] = [];
  const tagged: Array<[string, string | undefined]> = [];
  const pushed: string[] = [];

  const deps: CadenceCutStateDeps = {
    env: { CI: 'true' },
    git: (cmd) => {
      gitCalls.push(cmd);
      return '';
    },
    log: (m) => logs.push(m),
    error: (m) => errors.push(m),
    tagExists: () => false,
    remoteTagExists: () => false,
    releaseState: () => 'none',
    readPkgVersion: () => '1.1.0',
    notesExist: () => false,
    validateRelease: () => undefined,
    tagRelease: (tag, rev) => {
      tagged.push([tag, rev]);
    },
    pushRelease: (tag) => {
      pushed.push(tag);
      return true;
    },
    ...overrides,
  };
  return { deps, logs, errors, gitCalls, tagged, pushed };
}

function makeCtx(deps: CadenceCutStateDeps, overrides: Partial<CutContext> = {}): CutContext {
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

  test('cleans up local tag and throws CadenceAbortError when push throws', async () => {
    const state = makeDeps({
      pushRelease: () => {
        throw new Error('rejected');
      },
    });
    const err = await expectCadenceAbort(() => tagAndPush('v1.1.0', state.deps));
    expect(err.message).toBe('git push failed for tag v1.1.0: rejected');
    expect(state.gitCalls).toContain('git tag -d v1.1.0');
    expect(state.errors[0]).toBe('git push failed for tag v1.1.0: rejected');
  });

  test('tagReleaseOnceOrFail logs tracking issue and throws CadenceAbortError when validateRelease throws', async () => {
    const state = makeDeps({
      validateRelease: () => {
        throw new Error('ls-remote failed');
      },
    });
    await expectCadenceAbort(() => tagReleaseOnceOrFail('v1.1.0', state.deps));
    expect(state.errors[0]).toContain('Tagging refused for v1.1.0: ls-remote failed');
  });

  test('tagReleaseOnceOrFail logs tracking issue when tagRelease or pushRelease fails without calling process.exit', async () => {
    const tagFail = makeDeps({
      tagRelease: () => {
        throw new Error('tag already exists');
      },
    });
    await expectCadenceAbort(() => tagReleaseOnceOrFail('v1.1.0', tagFail.deps));
    expect(tagFail.errors[0]).toBe('Failed to create tag v1.1.0: tag already exists');
    expect(tagFail.errors[1]).toContain('Tagging refused for v1.1.0: Failed to create tag v1.1.0: tag already exists');
    expect(tagFail.errors[1]).toContain('tracking issue:');

    const pushFail = makeDeps({
      pushRelease: () => {
        throw new Error('rejected');
      },
    });
    await expectCadenceAbort(() => tagReleaseOnceOrFail('v1.1.0', pushFail.deps));
    expect(pushFail.gitCalls).toContain('git tag -d v1.1.0');
    expect(pushFail.errors[0]).toBe('git push failed for tag v1.1.0: rejected');
    expect(pushFail.errors.at(-1)).toContain('Tagging refused for v1.1.0: git push failed for tag v1.1.0: rejected');
    expect(pushFail.errors.at(-1)).toContain('tracking issue:');
  });
});

describe('dispatchM8State', () => {
  test('handles tag-without-release and nothing-pending', async () => {
    const state = makeDeps();
    expect(await dispatchM8State('tag-without-release', makeCtx(state.deps))).toEqual({ handled: true, tag: null });
    expect(await dispatchM8State('nothing-pending', makeCtx(state.deps))).toEqual({ handled: false });
  });

  test('throws CadenceAbortError on conflict', async () => {
    const state = makeDeps();
    await expectCadenceAbort(() => dispatchM8State('conflict', makeCtx(state.deps)));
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
    await expectCadenceAbort(() => dispatchM8State('done', makeCtx(localReady.deps)));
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
