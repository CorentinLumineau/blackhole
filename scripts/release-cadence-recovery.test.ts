import { describe, expect, spyOn, test } from 'bun:test';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  CADENCE_THRESHOLD,
  createDefaultReleaseCadenceDeps,
  cutRelease,
  isAlreadyPreparedCadenceRelease,
  releaseExistsVia,
  type CliArgs,
  type ReleaseCadenceDeps,
} from './release-cadence.ts';
import type { MergedPr } from './lib/release-cadence.ts';
import { tagRelease, validateRelease } from './release.ts';
import { parseFirstParentLog, type PendingCommit } from './lib/release-policy.ts';

const REPO = path.join(import.meta.dirname, '..');
const REPO_HEAD = execSync('git rev-parse HEAD', { cwd: REPO, encoding: 'utf-8' }).trim();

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
    .map((subject, i) => `\x1e${String(i).padStart(40, '0')}\x1f2026-12-01T16:15:00Z\x1f${subject}\x1f\x1f\nskills/blackhole/SKILL.md\n`)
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
  releases?: Set<string>;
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
    pendingCommits: () => opts.commits ?? logCommits('chore(release): prepare v1.2.0 [skip release]'),
    listVerifyRuns: () => [{ status: 'completed', conclusion: 'success', headSha: REPO_HEAD }],
    latestVTag: () => 'v1.1.0',
    tagDateIso: () => '2020-01-01T00:00:00Z',
    tagExists: (tag) => localTags.has(tag),
    remoteTagExists: (tag) => remoteTags.has(tag),
    releaseExists: (tag) => (opts.releases ?? new Set<string>()).has(tag),
    isVerified: () => true,
    headSha: () => REPO_HEAD,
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
    configureGitIdentity: () => undefined,
    now: () => new Date('2026-12-03T18:00:00Z'),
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
    expect(state.logs.some((line) => line.includes('M8: tagging orphaned prepare commit as v1.2.0'))).toBe(true);
  });

  test('resumes even when another PR landed on top of the prepare commit', async () => {
    const shipped = makePrs(CADENCE_THRESHOLD).map((p) => `${p.title} (#${p.number})`);
    const state = makeDeps({
      headSubject: 'fix(doctor): later merged PR (#1782)',
      commits: logCommits('fix(doctor): later merged PR (#1782)', ...shipped, 'chore(release): prepare v1.2.0 [skip release]'),
    });
    await cutRelease(cutArgs, state.deps);

    expect(state.writtenNotes).toEqual([]);
    expect(state.builtVersions).toEqual([]);
    expect(state.gitCalls.some((c) => c.startsWith('git add'))).toBe(false);
    expect(state.gitCalls.some((c) => c.startsWith('git commit'))).toBe(false);
    expect(state.validated).toEqual(['v1.2.0']);
    expect(state.tagged).toEqual(['v1.2.0']);
    expect(state.pushed).toEqual(['v1.2.0']);
    expect(state.taggedRevs).toEqual([String(11).padStart(40, '0')]);
  });

  test('resumes a below-threshold prepared release (forced cut) with a PR on top, without --force', async () => {
    const state = makeDeps({
      headSubject: 'fix(doctor): later merged PR (#1782)',
      commits: logCommits(
        'fix(doctor): later merged PR (#1782)',
        'feat: forced change (#1726)',
        'chore(release): prepare v1.2.0 [skip release]',
      ),
    });
    await cutRelease(cutArgs, state.deps);

    expect(state.writtenNotes).toEqual([]);
    expect(state.builtVersions).toEqual([]);
    expect(state.validated).toEqual(['v1.2.0']);
    expect(state.tagged).toEqual(['v1.2.0']);
    expect(state.pushed).toEqual(['v1.2.0']);
  });

  test('does not resume a below-threshold prepared release when a later PR raises the bump', async () => {
    const state = makeDeps({
      pkgVersion: '1.1.1',
      notes: new Map([['v1.1.1', 'existing notes']]),
      headSubject: 'feat: later (#1782)',
      commits: logCommits('feat: later (#1782)', 'fix: small (#1726)', 'chore(release): prepare v1.1.1 [skip release]'),
    });
    await cutRelease(cutArgs, state.deps);

    expect(state.tagged).toEqual([]);
    expect(state.pushed).toEqual([]);
    expect(state.logs.some((line) => line.startsWith('No cut'))).toBe(true);
  });

  describe('resume evidence legs, each missing leg means no cut below the threshold', () => {
    const below = {
      headSubject: 'fix(doctor): later merged PR (#1782)',
      commits: logCommits(
        'fix(doctor): later merged PR (#1782)',
        'feat: forced change (#1726)',
        'chore(release): prepare v1.2.0 [skip release]',
      ),
    };
    test.each([
      ['notes missing', { notes: new Map<string, string>() }],
      ['package version mismatch', { pkgVersion: '1.1.0' }],
      ['tag already present locally', { localTags: new Set(['v1.2.0']) }],
      ['tag already present remotely', { remoteTags: new Set(['v1.2.0']) }],
    ])('%s', async (_name, extra) => {
      const state = makeDeps({ ...below, ...extra });
      const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new ProcessExitError(code);
      }) as never);
      try {
        await cutRelease(cutArgs, state.deps).catch(() => undefined);
      } finally {
        exitSpy.mockRestore();
      }
      expect(state.tagged).toEqual([]);
      expect(state.pushed).toEqual([]);
    });
  });

  test('a below-threshold untagged repo without a prepared release still does not cut', async () => {
    const state = makeDeps({
      notes: new Map<string, string>(),
      headSubject: 'fix(doctor): later merged PR (#1782)',
      commits: logCommits('fix(doctor): later merged PR (#1782)'),
    });
    await cutRelease(cutArgs, state.deps);

    expect(state.tagged).toEqual([]);
    expect(state.pushed).toEqual([]);
    expect(state.logs.some((line) => line.startsWith('No cut'))).toBe(true);
  });

  test('fails closed when notes exist with matching package version but no matching prepare commit exists', async () => {
    const state = makeDeps({
      headSubject: 'feat(release): manual notes without prepare commit (#99)',
      commits: logCommits('feat(release): manual notes without prepare commit (#99)'),
    });
    const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ProcessExitError(code);
    }) as never);
    try {
      await expect(cutRelease({ ...cutArgs, force: true }, state.deps)).rejects.toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(state.errors).toContain('Release notes already exist: .github/releases/v1.2.0.md');
      expect(state.tagged).toEqual([]);
      expect(state.pushed).toEqual([]);
    } finally {
      exitSpy.mockRestore();
    }
  });

  test('fails closed when notes exist but package.json version does not match target version', async () => {
    const shipped = makePrs(CADENCE_THRESHOLD).map((p) => p.title);
    const state = makeDeps({
      pkgVersion: '1.1.0',
      headSubject: 'fix(doctor): later merged PR (#1782)',
      commits: logCommits('fix(doctor): later merged PR (#1782)', ...shipped, 'chore(release): prepare v1.2.0 [skip release]'),
      notes: new Map([['v1.2.0', 'existing notes']]),
    });
    const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ProcessExitError(code);
    }) as never);
    try {
      await expect(cutRelease({ ...cutArgs, force: true }, state.deps)).rejects.toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(state.tagged).toEqual([]);
      expect(state.pushed).toEqual([]);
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
        expect(state.errors.some((e) => e.includes('Refusing to retag'))).toBe(true);
        expect(state.pushed).toEqual([]);
      } finally {
        exitSpy.mockRestore();
      }
    }
  });
});

describe('cutRelease after a completed cut (#1996)', () => {
  test('is a no-op exiting 0 when the prepare commit is HEAD and its tag and release both exist', async () => {
    const state = makeDeps({ localTags: new Set(['v1.2.0']), remoteTags: new Set(['v1.2.0']), releases: new Set(['v1.2.0']) });
    const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ProcessExitError(code);
    }) as never);
    try {
      await cutRelease(cutArgs, state.deps);
      expect(exitSpy).not.toHaveBeenCalled();
      expect(state.errors).toEqual([]);
      expect(state.tagged).toEqual([]);
      expect(state.pushed).toEqual([]);
      expect(state.logs.some((l) => l.includes('v1.2.0') && l.includes('already released'))).toBe(true);
    } finally {
      exitSpy.mockRestore();
    }
  });
});

describe('releaseExistsVia', () => {
  const notFound = () => {
    throw Object.assign(new Error('Command failed: gh release view'), { stderr: 'release not found' });
  };

  test('is true for a published release and queries the tag as a non-draft check', () => {
    const cmds: string[] = [];
    const run = (cmd: string) => {
      cmds.push(cmd);
      return 'false\n';
    };
    expect(releaseExistsVia(run, 'v1.2.0')).toBe(true);
    expect(cmds).toEqual(['gh release view v1.2.0 --json isDraft --jq .isDraft']);
  });

  test('is false for a draft release', () => {
    expect(releaseExistsVia(() => 'true\n', 'v1.2.0')).toBe(false);
  });

  test('is false when gh reports the release not found', () => {
    expect(releaseExistsVia(notFound, 'v1.2.0')).toBe(false);
  });

  test('rethrows any other gh failure so the cut fails closed', () => {
    const boom = () => {
      throw Object.assign(new Error('Command failed'), { stderr: 'HTTP 502: bad gateway' });
    };
    expect(() => releaseExistsVia(boom, 'v1.2.0')).toThrow('Command failed');
  });

  test('the default deps wire releaseExists through the gh runner, not a constant', () => {
    const cmds: string[] = [];
    const published = createDefaultReleaseCadenceDeps(process.cwd(), (cmd) => {
      cmds.push(cmd);
      return 'false\n';
    });
    expect(published.releaseExists('v1.2.0')).toBe(true);
    expect(cmds).toEqual(['gh release view v1.2.0 --json isDraft --jq .isDraft']);
    expect(createDefaultReleaseCadenceDeps(process.cwd(), notFound).releaseExists('v1.2.0')).toBe(false);
  });

  test('cutRelease no-ops with the production-shaped check when the release is published', async () => {
    const state = makeDeps({ localTags: new Set(['v1.2.0']), remoteTags: new Set(['v1.2.0']) });
    const deps = { ...state.deps, releaseExists: createDefaultReleaseCadenceDeps(process.cwd(), () => 'false').releaseExists };
    const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ProcessExitError(code);
    }) as never);
    try {
      await cutRelease(cutArgs, deps);
      expect(exitSpy).not.toHaveBeenCalled();
      expect(state.logs.some((l) => l.includes('v1.2.0') && l.includes('already released'))).toBe(true);
    } finally {
      exitSpy.mockRestore();
    }
  });

  test('cutRelease still refuses to retag when the production-shaped check finds no release', async () => {
    const state = makeDeps({ localTags: new Set(['v1.2.0']), remoteTags: new Set(['v1.2.0']) });
    const deps = { ...state.deps, releaseExists: createDefaultReleaseCadenceDeps(process.cwd(), notFound).releaseExists };
    const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ProcessExitError(code);
    }) as never);
    try {
      await expect(cutRelease(cutArgs, deps)).rejects.toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(state.errors.some((e) => e.includes('Refusing to retag'))).toBe(true);
    } finally {
      exitSpy.mockRestore();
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
    expect(state.logs.some((l) => l.includes('v0.30.1'))).toBe(true);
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

// A checkout whose `release.ts gate` leaves a marker and then misbehaves: the release path must not start it.
describe('the release path never waits on the release gate (#2427)', () => {
  const stubs = {
    'reports a finding': "console.error('coverage-baseline: 1 unit still uncovered'); process.exit(1);",
    crashes: "throw new Error('gate crashed');",
    hangs: 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000); process.exit(1);',
  };

  test.each(Object.entries(stubs))('a cut validates, tags and pushes when the gate %s', async (_name, stub) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-gate-path-'));
    const exit = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ProcessExitError(code);
    }) as never);
    const log = spyOn(console, 'log').mockImplementation(() => undefined);
    const error = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      fs.mkdirSync(path.join(root, '.github', 'releases'), { recursive: true });
      fs.mkdirSync(path.join(root, 'scripts'));
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'x', version: '1.2.0' }));
      fs.writeFileSync(path.join(root, '.github', 'releases', 'v1.2.0.md'), 'n'.repeat(120));
      const marker = path.join(root, 'gate-ran');
      fs.writeFileSync(path.join(root, 'scripts', 'release.ts'), `require('fs').writeFileSync(${JSON.stringify(marker)}, '');\n${stub}\n`);
      const gitCalls: string[] = [];
      const releaseDeps = { execGit: (cmd: string) => (gitCalls.push(cmd), '') };
      const state = makeDeps();
      await cutRelease(cutArgs, {
        ...state.deps,
        validateRelease: (tag) => validateRelease(root, tag, { allowDirty: true, deps: releaseDeps }),
        tagRelease: (tag, rev) => tagRelease(root, tag, releaseDeps, rev),
      });

      expect(gitCalls.some((cmd) => cmd.startsWith('git tag -a v1.2.0'))).toBe(true);
      expect(state.pushed).toEqual(['v1.2.0']);
      expect(fs.existsSync(marker)).toBe(false);
    } finally {
      exit.mockRestore();
      log.mockRestore();
      error.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
