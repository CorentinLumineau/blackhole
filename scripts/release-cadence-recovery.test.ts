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
  releaseStateVia,
  type CliArgs,
  type ReleaseCadenceDeps,
  type ReleaseState,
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
  releaseState?: (tag: string) => ReleaseState;
  tagCreated?: string | null;
  now?: () => Date;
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
  const handedOver: string[] = [];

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
    tagCreatedIso: () => (opts.tagCreated === undefined ? '2026-12-03T17:29:00Z' : opts.tagCreated),
    tagExists: (tag) => localTags.has(tag),
    remoteTagExists: (tag) => remoteTags.has(tag),
    releaseState: opts.releaseState ?? ((tag) => (opts.releases?.has(tag) ? 'published' : 'none')),
    reportUnpublished: (tag) => {
      handedOver.push(tag);
    },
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
    now: opts.now ?? (() => new Date('2026-12-03T18:00:00Z')),
  };

  return { deps, gitCalls, validated, tagged, taggedRevs, pushed, builtVersions, writtenNotes, logs, errors, handedOver };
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

  test('a tag that exists locally or remotely is not an untagged prepared release', () => {
    for (const flags of [{ localTags: new Set(['v1.2.0']) }, { remoteTags: new Set(['v1.2.0']) }]) {
      expect(isAlreadyPreparedCadenceRelease('v1.2.0', '1.2.0', 'v1.1.0', makeDeps(flags).deps)).toBe(false);
    }
  });

  test('refuses to retag when the tag exists only locally', async () => {
    const state = makeDeps({ localTags: new Set(['v1.2.0']) });
    const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ProcessExitError(code);
    }) as never);
    try {
      await expect(cutRelease(cutArgs, state.deps)).rejects.toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(state.errors.some((e) => e.includes('Refusing to retag'))).toBe(true);
      expect(state.pushed).toEqual([]);
      expect(state.handedOver).toEqual([]);
    } finally {
      exitSpy.mockRestore();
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

describe('releaseStateVia', () => {
  const notFound = () => {
    throw Object.assign(new Error('Command failed: gh release view'), { stderr: 'release not found' });
  };

  test('is published for a published release and queries the tag as a non-draft check', () => {
    const cmds: string[] = [];
    const run = (cmd: string) => {
      cmds.push(cmd);
      return 'false\n';
    };
    expect(releaseStateVia(run, 'v1.2.0')).toBe('published');
    expect(cmds).toEqual(['gh release view v1.2.0 --json isDraft --jq .isDraft']);
  });

  test('is draft for a draft release', () => {
    expect(releaseStateVia(() => 'true\n', 'v1.2.0')).toBe('draft');
  });

  test('is none when gh reports the release not found', () => {
    expect(releaseStateVia(notFound, 'v1.2.0')).toBe('none');
  });

  test('rethrows any other gh failure so the cut fails closed', () => {
    const boom = () => {
      throw Object.assign(new Error('Command failed'), { stderr: 'HTTP 502: bad gateway' });
    };
    expect(() => releaseStateVia(boom, 'v1.2.0')).toThrow('Command failed');
  });

  test('the default deps wire releaseState through the gh runner, not a constant', () => {
    const cmds: string[] = [];
    const published = createDefaultReleaseCadenceDeps(process.cwd(), (cmd) => {
      cmds.push(cmd);
      return 'false\n';
    });
    expect(published.releaseState('v1.2.0')).toBe('published');
    expect(cmds).toEqual(['gh release view v1.2.0 --json isDraft --jq .isDraft']);
    expect(createDefaultReleaseCadenceDeps(process.cwd(), notFound).releaseState('v1.2.0')).toBe('none');
  });

  test('cutRelease no-ops with the production-shaped check when the release is published', async () => {
    const state = makeDeps({ localTags: new Set(['v1.2.0']), remoteTags: new Set(['v1.2.0']) });
    const deps = { ...state.deps, releaseState: createDefaultReleaseCadenceDeps(process.cwd(), () => 'false').releaseState };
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

  test('cutRelease hands the tag over, and does not retag, when the production-shaped check finds no release', async () => {
    const state = makeDeps({ localTags: new Set(['v1.2.0']), remoteTags: new Set(['v1.2.0']) });
    const deps = { ...state.deps, releaseState: createDefaultReleaseCadenceDeps(process.cwd(), notFound).releaseState };
    await cutRelease(cutArgs, deps);
    expect(state.handedOver).toEqual(['v1.2.0']);
    expect(state.tagged).toEqual([]);
  });
});

describe('cutRelease hands a pushed tag without a GitHub Release to the publish job', () => {
  const later = 'fix(doctor): later merged PR (#1782)';
  const published = () => ({ pkgVersion: '1.1.0', notes: new Map<string, string>() });
  const onOrigin = new Set(['v1.1.0']);
  const fullBatch = makePrs(CADENCE_THRESHOLD).map((p) => `${p.title} (#${p.number})`);

  test.each([
    ['HEAD is still the prepare commit', 'v1.2.0', { remoteTags: new Set(['v1.2.0']), localTags: new Set(['v1.2.0']) }],
    ['later commits, none shipped', 'v1.1.0', { ...published(), remoteTags: onOrigin, headSubject: 'docs: later', commits: [] }],
    ['later shipped commits below the threshold', 'v1.1.0', { ...published(), remoteTags: onOrigin, headSubject: later, commits: logCommits(later) }],
  ])('%s', async (_name, tag, opts) => {
    const state = makeDeps(opts);
    await cutRelease(cutArgs, state.deps);
    expect(state.handedOver).toEqual([tag]);
    expect(state.tagged).toEqual([]);
    expect(state.logs.some((l) => l.includes(`${tag} has no GitHub Release`))).toBe(true);
  });

  test('a due cut goes first, and the log names the version left without a release', async () => {
    const state = makeDeps({ ...published(), remoteTags: onOrigin, headSubject: later, commits: logCommits(later, ...fullBatch) });
    await cutRelease(cutArgs, state.deps);
    expect(state.pushed).toEqual(['v1.2.0']);
    expect(state.handedOver).toEqual([]);
    expect(state.logs).toContain('Tag v1.1.0 is left without a GitHub Release: v1.2.0 was cut instead.');
  });

  test.each([
    ['30 minutes old', { tagCreated: '2026-12-03T17:30:00Z' }],
    ['of unknown age', { tagCreated: null }],
    ['with a draft release', { releaseState: () => 'draft' as const }],
    ['with a published release', { releases: onOrigin }],
    ['that is not on origin', { remoteTags: new Set<string>(), localTags: onOrigin }],
  ])('leaves alone a tag %s', async (_name, opts) => {
    const state = makeDeps({ ...published(), remoteTags: onOrigin, headSubject: 'docs: later', commits: [], ...opts });
    await cutRelease(cutArgs, state.deps);
    expect(state.handedOver).toEqual([]);
    expect(state.tagged).toEqual([]);
  });

  test('a Paris Sunday leaves the tag to a later run, unless the run is forced', async () => {
    const opts = () => ({ ...published(), remoteTags: onOrigin, headSubject: 'docs: later', commits: [], now: () => new Date('2026-12-05T23:17:00Z') });
    const cron = makeDeps(opts());
    await cutRelease(cutArgs, cron.deps);
    expect(cron.handedOver).toEqual([]);
    expect(cron.logs.some((l) => l.includes('v1.1.0') && l.includes('Sunday'))).toBe(true);

    const forced = makeDeps(opts());
    await cutRelease({ ...cutArgs, force: true }, forced.deps);
    expect(forced.handedOver).toEqual(['v1.1.0']);
  });

  test('a forced run over a draft release and nothing shipped cuts nothing', async () => {
    const later = logCommits('docs: later').map((c) => ({ ...c, touchesShipped: false }));
    const state = makeDeps({ ...published(), remoteTags: onOrigin, headSubject: 'docs: later', commits: later, releaseState: () => 'draft' });
    await cutRelease({ ...cutArgs, force: true }, state.deps);
    expect(state.tagged).toEqual([]);
    expect(state.handedOver).toEqual([]);
  });

  test('the default deps read when a tag was made, not when its commit was', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadence-tag-'));
    const git = (cmd: string, date = '2026-12-01T10:00:00Z') =>
      execSync(cmd, { cwd: dir, encoding: 'utf-8', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }).trim();
    try {
      git('git init -q');
      git('git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m x');
      git('git -c user.name=t -c user.email=t@example.invalid tag -a v1.1.0 -m v1.1.0', '2026-12-03T17:29:00Z');
      const deps = createDefaultReleaseCadenceDeps(dir, undefined, git);
      expect(Date.parse(deps.tagCreatedIso('v1.1.0') ?? '')).toBe(Date.parse('2026-12-03T17:29:00Z'));
      expect(deps.tagCreatedIso('v0.0.0-absent')).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an unreadable release state fails a run that cut nothing', async () => {
    const releaseState = () => {
      throw new Error('HTTP 502');
    };
    const state = makeDeps({ ...published(), remoteTags: onOrigin, headSubject: later, commits: logCommits(later), releaseState });
    await expect(cutRelease(cutArgs, state.deps)).rejects.toThrow('HTTP 502');
    expect(state.handedOver).toEqual([]);
  });

  test('an unreadable release state does not fail a run that pushed a tag, so that tag is still published', async () => {
    const releaseState = () => {
      throw new Error('HTTP 502');
    };
    const state = makeDeps({ ...published(), remoteTags: onOrigin, headSubject: later, commits: logCommits(later, ...fullBatch), releaseState });
    await cutRelease(cutArgs, state.deps);
    expect(state.pushed).toEqual(['v1.2.0']);
    expect(state.logs.some((l) => l.includes('v1.1.0') && l.includes('HTTP 502'))).toBe(true);
  });

  test('the default deps write the tag to the step output', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadence-output-'));
    const before = process.env.GITHUB_OUTPUT;
    try {
      process.env.GITHUB_OUTPUT = path.join(dir, 'out');
      const deps = createDefaultReleaseCadenceDeps();
      deps.reportUnpublished('v1.1.0');
      expect(fs.readFileSync(process.env.GITHUB_OUTPUT, 'utf-8')).toBe('unpublished=v1.1.0\n');
    } finally {
      if (before === undefined) delete process.env.GITHUB_OUTPUT;
      else process.env.GITHUB_OUTPUT = before;
      fs.rmSync(dir, { recursive: true, force: true });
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

  test('keeps skipping when the orphan tag exists only locally and nothing else of it is ready', async () => {
    const state = makeDeps({
      prs: makePrs(1),
      headSubject: orphanHead,
      commits: logCommits(orphanHead),
      localTags: new Set(['v0.30.1']),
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
