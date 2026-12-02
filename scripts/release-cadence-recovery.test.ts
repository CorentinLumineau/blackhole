import { describe, expect, spyOn, test } from 'bun:test';
import {
  CADENCE_THRESHOLD,
  cutRelease,
  isAlreadyPreparedCadenceRelease,
  type CliArgs,
  type ReleaseCadenceDeps,
} from './release-cadence.ts';
import type { MergedPr } from './lib/release-cadence.ts';
import { parseFirstParentLog, type PendingCommit } from './lib/release-policy.ts';

class ProcessExitError extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
    this.name = 'ProcessExitError';
  }
}

function makePrs(count: number, prefix = 'feat: change'): MergedPr[] {
  return Array.from({ length: count }, (_, i) => ({
    number: 1726 + i,
    title: `${prefix} ${i + 1}`,
    body: '',
    mergedAt: `2026-12-01T10:${String(i + 1).padStart(2, '0')}:00Z`,
  }));
}

function logCommits(...subjects: string[]): PendingCommit[] {
  const raw = subjects
    .map((subject, i) => `\x1e${String(i).padStart(40, '0')}\x1f2026-12-01T16:15:00Z\x1f${subject}\x1f\x1f\npackage.json\n`)
    .join('');
  return parseFirstParentLog(raw);
}

function makeDeps(opts: {
  prs?: MergedPr[];
  commits?: PendingCommit[];
  headSubject?: string;
  pkgVersion?: string;
  notes?: Map<string, string>;
  localTags?: Set<string>;
  remoteTags?: Set<string>;
} = {}) {
  const notes = opts.notes ?? new Map<string, string>([['v1.2.0', 'existing notes']]);
  const localTags = opts.localTags ?? new Set<string>();
  const remoteTags = opts.remoteTags ?? new Set<string>();
  const gitCalls: string[] = [];
  const validated: string[] = [];
  const tagged: string[] = [];
  const taggedRevs: Array<string | undefined> = [];
  const pushed: string[] = [];
  const builtVersions: string[] = [];
  const writtenNotes: string[] = [];
  const logs: string[] = [];
  const errors: string[] = [];

  const deps: ReleaseCadenceDeps = {
    env: { CI: 'true', RELEASE_CADENCE_ENABLED: 'true' },
    git: (cmd) => {
      gitCalls.push(cmd);
      if (cmd === 'git log -1 --format=%s') return opts.headSubject ?? 'chore(release): prepare v1.2.0 [skip release]';
      if (cmd === 'git rev-parse HEAD') return 'aade5d23';
      return '';
    },
    exec: () => '',
    log: (msg) => logs.push(msg),
    error: (msg) => errors.push(msg),
    listMergedPrs: () => opts.prs ?? makePrs(CADENCE_THRESHOLD),
    pendingCommits: () => opts.commits ?? logCommits('chore(release): prepare v1.2.0 [skip release]'),
    latestVTag: () => 'v1.1.0',
    tagDateIso: () => '2026-12-01T10:00:00Z',
    tagExists: (tag) => localTags.has(tag),
    remoteTagExists: (tag) => remoteTags.has(tag),
    verifySucceeded: () => true,
    isVerified: () => true,
    headSha: () => 'aade5d23',
    readPkgVersion: () => opts.pkgVersion ?? '1.2.0',
    writeNotes: (tag, markdown) => {
      writtenNotes.push(tag);
      notes.set(tag, markdown);
    },
    notesExist: (tag) => notes.has(tag),
    bumpVersionAndBuild: (version) => {
      builtVersions.push(version);
    },
    validateRelease: (tag) => {
      validated.push(tag);
    },
    tagRelease: (tag, rev) => {
      tagged.push(tag);
      taggedRevs.push(rev);
      localTags.add(tag);
    },
    pushRelease: (tag) => {
      pushed.push(tag);
    },
    tryAiNotes: () => ({ notes: null, attempt: { status: 'fallback', reason: 'no-token' } }),
    configureGitIdentity: () => undefined,
  };

  return { deps, gitCalls, validated, tagged, taggedRevs, pushed, builtVersions, writtenNotes, logs, errors };
}

const cutArgs: CliArgs = { prepare: false, cut: true, force: false, json: false };

describe('cutRelease recovery for untagged prepared cadence releases (#1776)', () => {
  test('resumes validating, tagging, and pushing when prepare commit, notes, and package version already exist on main', async () => {
    const state = makeDeps();
    await cutRelease(cutArgs, state.deps);

    expect(state.writtenNotes).toEqual([]);
    expect(state.builtVersions).toEqual([]);
    expect(state.gitCalls.some((c) => c.startsWith('git add'))).toBe(false);
    expect(state.gitCalls.some((c) => c.startsWith('git commit'))).toBe(false);
    expect(state.validated).toEqual(['v1.2.0']);
    expect(state.tagged).toEqual(['v1.2.0']);
    expect(state.pushed).toEqual(['v1.2.0']);
    expect(state.logs.some((line) => line.includes('Resuming orphaned release v1.2.0'))).toBe(true);
  });

  test('resumes even when another PR landed on top of the prepare commit', async () => {
    const state = makeDeps({
      prs: makePrs(CADENCE_THRESHOLD + 1),
      headSubject: 'fix(doctor): later merged PR (#1782)',
      commits: logCommits('fix(doctor): later merged PR (#1782)', 'chore(release): prepare v1.2.0 [skip release]'),
    });
    await cutRelease(cutArgs, state.deps);

    expect(state.writtenNotes).toEqual([]);
    expect(state.builtVersions).toEqual([]);
    expect(state.gitCalls.some((c) => c.startsWith('git add'))).toBe(false);
    expect(state.gitCalls.some((c) => c.startsWith('git commit'))).toBe(false);
    expect(state.validated).toEqual(['v1.2.0']);
    expect(state.tagged).toEqual(['v1.2.0']);
    expect(state.pushed).toEqual(['v1.2.0']);
    expect(state.taggedRevs).toEqual([String(1).padStart(40, '0')]);
  });

  test('fails closed when notes exist with matching package version but no matching prepare commit exists', async () => {
    const state = makeDeps({
      headSubject: 'feat(release): manual notes without prepare commit',
      commits: logCommits('feat(release): manual notes without prepare commit'),
    });
    const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ProcessExitError(code);
    }) as never);
    try {
      await expect(cutRelease(cutArgs, state.deps)).rejects.toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(state.errors).toContain('Release notes already exist: .github/releases/v1.2.0.md');
      expect(state.tagged).toEqual([]);
      expect(state.pushed).toEqual([]);
    } finally {
      exitSpy.mockRestore();
    }
  });

  test('fails closed when notes exist but package.json version does not match target version', async () => {
    const state = makeDeps({
      pkgVersion: '1.1.0',
      headSubject: 'fix(doctor): later merged PR (#1782)',
      commits: logCommits('fix(doctor): later merged PR (#1782)', 'chore(release): prepare v1.2.0 [skip release]'),
    });
    const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ProcessExitError(code);
    }) as never);
    try {
      await expect(cutRelease(cutArgs, state.deps)).rejects.toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(state.errors).toContain('Release notes already exist: .github/releases/v1.2.0.md');
      expect(state.tagged).toEqual([]);
    } finally {
      exitSpy.mockRestore();
    }
  });

  test('refuses to retag when tag already exists locally or remotely even if prepare commit exists', async () => {
    for (const flags of [{ localTags: new Set(['v1.2.0']) }, { remoteTags: new Set(['v1.2.0']) }]) {
      const state = makeDeps(flags);
      expect(isAlreadyPreparedCadenceRelease('v1.2.0', '1.2.0', 'v1.1.0', state.deps)).toBe(false);

      const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new ProcessExitError(code);
      }) as never);
      try {
        await expect(cutRelease(cutArgs, state.deps)).rejects.toThrow(ProcessExitError);
        expect(exitSpy).toHaveBeenCalledWith(1);
        expect(state.errors).toContain('Tag v1.2.0 already exists. Refusing to retag.');
        expect(state.pushed).toEqual([]);
      } finally {
        exitSpy.mockRestore();
      }
    }
  });
});

describe('cutRelease orphan resume before the [skip release] gate', () => {
  const orphanHead = 'chore(release): prepare v0.30.1 [skip release]';
  const exitThrows = () =>
    spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ProcessExitError(code);
    }) as never);

  test('tags and pushes an orphan below the PR threshold without preparing again', async () => {
    const state = makeDeps({ prs: makePrs(1), headSubject: orphanHead, commits: logCommits(orphanHead) });
    await cutRelease(cutArgs, state.deps);

    expect(state.tagged).toEqual(['v0.30.1']);
    expect(state.pushed).toEqual(['v0.30.1']);
    expect(state.builtVersions).toEqual([]);
    expect(state.writtenNotes).toEqual([]);
    expect(state.logs).toContain('Resuming orphaned release v0.30.1: release commit at HEAD has no tag.');
  });

  test('keeps skipping when the orphan tag already exists on the remote', async () => {
    const state = makeDeps({
      prs: makePrs(1),
      headSubject: orphanHead,
      commits: logCommits(orphanHead),
      remoteTags: new Set(['v0.30.1']),
    });
    await cutRelease(cutArgs, state.deps);

    expect(state.tagged).toEqual([]);
    expect(state.pushed).toEqual([]);
    expect(state.logs.some((line) => line.includes('[skip release]'))).toBe(true);
  });

  test('deletes the local tag and exits 1 when the resume push fails', async () => {
    const state = makeDeps({ prs: makePrs(1), headSubject: orphanHead, commits: logCommits(orphanHead) });
    state.deps.pushRelease = () => {
      throw new Error('remote rejected');
    };
    const exitSpy = exitThrows();
    try {
      await expect(cutRelease(cutArgs, state.deps)).rejects.toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(state.gitCalls).toContain('git tag -d v0.30.1');
    } finally {
      exitSpy.mockRestore();
    }
  });

  test('does nothing when the kill switch is off', async () => {
    const state = makeDeps({ prs: makePrs(1), headSubject: orphanHead, commits: logCommits(orphanHead) });
    state.deps.env = { CI: 'true', RELEASE_CADENCE_ENABLED: 'false' };
    await cutRelease(cutArgs, state.deps);

    expect(state.tagged).toEqual([]);
    expect(state.pushed).toEqual([]);
  });
});
