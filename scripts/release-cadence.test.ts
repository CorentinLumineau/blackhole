import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { GIT_NETWORK_TIMEOUT_MS } from './lib/git-network.ts';
import {
  CADENCE_THRESHOLD,
  commitVerified,
  createDefaultReleaseCadenceDeps,
  cutRelease,
  dryRunStatus,
  parseCadenceArgs,
  prepareCadenceRelease,
  releaseCommitPaths,
  verifyFreshness,
  type CliArgs,
  type ReleaseCadenceDeps,
} from './release-cadence.ts';
import { MANIFEST_PATHS } from './release.ts';
import {
  detectCutState,
  parseFirstParentLog,
  RELEASE_THRESHOLD,
  type CutState,
  type PendingCommit,
} from './lib/release-policy.ts';
import { NOTES_FOOTER, headHasSkipRelease, type MergedPr } from './lib/release-cadence.ts';

const REPO = path.join(import.meta.dirname, '..');
const REPO_HEAD = execSync('git rev-parse HEAD', { cwd: REPO, encoding: 'utf-8' }).trim();
const WORKFLOW = path.join(REPO, '.github', 'workflows', 'release-cadence.yml');
const RELEASE_WORKFLOW = path.join(REPO, '.github', 'workflows', 'release.yml');
const LIB_SRC = path.join(import.meta.dirname, 'lib', 'release-cadence.ts');
const CLI_SRC = path.join(import.meta.dirname, 'release-cadence.ts');

class ProcessExitError extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
    this.name = 'ProcessExitError';
  }
}

function withExitMocked(run: (exitSpy: ReturnType<typeof spyOn>) => void | Promise<void>): Promise<void> {
  const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ProcessExitError(code);
  }) as never);
  return Promise.resolve()
    .then(() => run(exitSpy))
    .finally(() => {
      exitSpy.mockRestore();
    });
}

function pr(number: number, title: string, mergedAt = '2026-12-03T17:00:00Z'): MergedPr {
  return { number, title, body: `body ${number}`, mergedAt };
}

function nPrs(count: number): MergedPr[] {
  return Array.from({ length: count }, (_, i) => pr(i + 1, i === 0 ? 'feat: cadence' : `fix: item ${i + 1}`));
}

function prsToCommits(prs: MergedPr[]): PendingCommit[] {
  return prs.map((p, i) => ({
    sha: String(i).padStart(40, '0'),
    committedAt: p.mergedAt,
    subject: /\(#\d+\)/.test(p.title) ? p.title : `${p.title} (#${p.number})`,
    body: p.body,
    paths: ['skills/blackhole/SKILL.md'],
    prNumber: p.number,
    isReleaseCommit: headHasSkipRelease(p.title),
    immediate: /fix\(hooks\)|fix\(security\)|feat\(security\)/.test(p.title),
    touchesShipped: !/^chore:/.test(p.title) || p.title.includes('feat'),
  }));
}

type MockBits = {
  env?: NodeJS.ProcessEnv;
  prs?: MergedPr[];
  latestTag?: string | null;
  tagDate?: string | null;
  localTags?: Set<string>;
  remoteTags?: Set<string>;
  verify?: boolean;
  headSubject?: string;
  notes?: Map<string, string>;
  gitCalls?: string[];
  tagged?: string[];
  pushed?: string[];
  builtVersions?: string[];
  pkgVersion?: string;
  commitVerified?: (sha: string) => boolean;
  commits?: PendingCommit[];
  headSha?: string;
  now?: () => Date;
  logs?: string[];
};

function mockDeps(bits: MockBits = {}): ReleaseCadenceDeps & { bits: Required<Pick<MockBits, never>> & MockBits } {
  const notes = bits.notes ?? new Map<string, string>();
  const localTags = bits.localTags ?? new Set<string>();
  const remoteTags = bits.remoteTags ?? new Set<string>();
  const gitCalls = bits.gitCalls ?? [];
  const tagged = bits.tagged ?? [];
  const pushed = bits.pushed ?? [];
  const builtVersions = bits.builtVersions ?? [];
  const logs = bits.logs ?? [];
  const headSha = bits.headSha ?? REPO_HEAD;
  const verifyRuns =
    bits.verify === false
      ? [{ status: 'completed', conclusion: 'failure', headSha: headSha }]
      : [{ status: 'completed', conclusion: 'success', headSha: headSha }];

  const deps: ReleaseCadenceDeps = {
    env: bits.env ?? { CI: 'true', RELEASE_CADENCE_ENABLED: 'true' },
    git: (cmd) => {
      gitCalls.push(cmd);
      if (cmd === 'git log -1 --format=%s') return bits.headSubject ?? 'feat: last merge';
      if (cmd === 'git rev-parse HEAD') return headSha;
      return '';
    },
    exec: () => '',
    log: (msg) => {
      logs.push(msg);
    },
    error: () => undefined,
    pendingCommits: () => bits.commits ?? prsToCommits(bits.prs ?? nPrs(CADENCE_THRESHOLD)),
    listVerifyRuns: () => verifyRuns,
    latestVTag: () => (bits.latestTag === undefined ? 'v0.30.1' : bits.latestTag),
    tagDateIso: () => bits.tagDate ?? '2026-11-01T00:00:00Z',
    tagExists: (tag) => localTags.has(tag),
    remoteTagExists: (tag) => remoteTags.has(tag),
    tagCreatedIso: () => null,
    releaseState: () => 'none',
    reportUnpublished: () => undefined,
    isVerified: (sha) => (bits.commitVerified ? bits.commitVerified(sha) : true),
    headSha: () => headSha,
    readPkgVersion: () => bits.pkgVersion ?? '0.30.1',
    writeNotes: (tag, markdown) => {
      notes.set(tag, markdown);
    },
    notesExist: (tag) => notes.has(tag),
    bumpVersionAndBuild: (version) => {
      builtVersions.push(version);
    },
    validateRelease: () => undefined,
    tagRelease: (tag) => {
      tagged.push(tag);
      localTags.add(tag);
    },
    pushRelease: (tag) => {
      pushed.push(tag);
    },
    configureGitIdentity: () => undefined,
    now: bits.now ?? (() => new Date('2026-12-03T18:00:00Z')),
  };
  return Object.assign(deps, { bits: { notes, localTags, remoteTags, gitCalls, tagged, pushed, builtVersions, logs } });
}

function logCommits(...records: { subject: string; paths: string[] }[]): PendingCommit[] {
  const raw = records
    .map((r, i) => `\x1e${String(i).padStart(40, '0')}\x1f2026-11-02T00:00:00Z\x1f${r.subject}\x1f\x1f\n${r.paths.join('\n')}\n`)
    .join('');
  return parseFirstParentLog(raw);
}

const hooksCommit = logCommits({ subject: 'fix(hooks): guard the thing (#42)', paths: ['templates/hooks/x.ts'] });

const cutArgs: CliArgs = { prepare: false, cut: true, force: false, json: false };

afterEach(() => {
  // spies restored by withExitMocked
});

describe('parseCadenceArgs', () => {
  test('parses boolean flags via shared parseFlags', () => {
    expect(parseCadenceArgs(['--cut', '--force'])).toEqual({
      prepare: false,
      cut: true,
      force: true,
      json: false,
    });
  });
});

describe('releaseCommitPaths', () => {
  test('stages notes, package.json, and every VERSIONED_MANIFESTS path', () => {
    const paths = releaseCommitPaths('v0.31.0');
    expect(paths[0]).toBe('.github/releases/v0.31.0.md');
    expect(paths).toContain('package.json');
    for (const { path: manifestPath } of MANIFEST_PATHS) {
      expect(paths).toContain(manifestPath);
    }
    expect(MANIFEST_PATHS).toHaveLength(5);
  });
});

describe('below-threshold batch (decideCut)', () => {
  test('few pending PRs without force is a no-op', async () => {
    const deps = mockDeps({ prs: nPrs(CADENCE_THRESHOLD - 1), tagDate: '2020-01-01T00:00:00Z' });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toEqual([]);
  });

  test('[skip release] HEAD below threshold does not cut', async () => {
    const deps = mockDeps({
      prs: nPrs(CADENCE_THRESHOLD - 1),
      headSubject: 'chore: bookkeeping [skip release]',
      tagDate: '2020-01-01T00:00:00Z',
    });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toEqual([]);
  });

  test('no pending PR does not cut', async () => {
    const deps = mockDeps({ prs: [], commits: [] });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toEqual([]);
  });
});

describe('nextCutVersion respects manifest above tag', () => {
  test('a feat batch above a bumped patch tags the minor', async () => {
    const deps = mockDeps({
      pkgVersion: '0.30.2',
      prs: [pr(1, 'feat(hooks): add a guard'), ...nPrs(CADENCE_THRESHOLD).slice(1)],
      tagDate: '2020-01-01T00:00:00Z',
    });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toEqual(['v0.31.0']);
  });

  test('dry-run proposes the classified minor over the bumped patch when the batch is full', async () => {
    const status = await dryRunStatus(
      { ...cutArgs, cut: false, json: true },
      mockDeps({
        pkgVersion: '0.30.2',
        prs: [pr(1, 'feat(hooks): add a guard'), ...nPrs(CADENCE_THRESHOLD).slice(1)],
        tagDate: '2020-01-01T00:00:00Z',
      }),
    );
    expect(status.cut).toBe(true);
    expect(status.proposedTag).toBe('v0.31.0');
    expect(status.proposedBump).toBe('minor');
  });
});

describe('cutRelease gates', () => {
  test('flag off in CI is a no-op — no tag, no push', async () => {
    const deps = mockDeps({ env: { CI: 'true', RELEASE_CADENCE_ENABLED: 'false' } });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toEqual([]);
    expect(deps.bits.pushed).toEqual([]);
    expect(deps.bits.builtVersions).toEqual([]);
  });

  test('N below the threshold is a no-op unless force', async () => {
    const deps = mockDeps({ prs: nPrs(CADENCE_THRESHOLD - 1), tagDate: '2020-01-01T00:00:00Z' });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toEqual([]);
    expect(deps.bits.pushed).toEqual([]);

    const forced = mockDeps({ prs: nPrs(CADENCE_THRESHOLD - 1), tagDate: '2020-01-01T00:00:00Z' });
    await cutRelease({ ...cutArgs, force: true }, forced);
    expect(forced.bits.tagged).toEqual(['v0.31.0']);
    expect(forced.bits.pushed).toEqual(['v0.31.0']);
  });

  test('red Verify on the tip SHA does not tag', async () => {
    const deps = mockDeps({ verify: false, prs: nPrs(CADENCE_THRESHOLD) });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toEqual([]);
    expect(deps.bits.pushed).toEqual([]);
    expect(deps.bits.builtVersions).toEqual([]);
  });

  test('second run does not retag an existing tag', async () => {
    const deps = mockDeps({
      prs: nPrs(20),
      localTags: new Set(['v0.31.0']),
    });
    await withExitMocked(async (exitSpy) => {
      await expect(cutRelease(cutArgs, deps)).rejects.toBeInstanceOf(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
    expect(deps.bits.tagged).toEqual([]);
    expect(deps.bits.pushed).toEqual([]);
  });

  test('flag on + batch at threshold + Verify green tags and pushes, notes match, manifests bumped', async () => {
    const deps = mockDeps({ prs: nPrs(CADENCE_THRESHOLD), tagDate: '2020-01-01T00:00:00Z' });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toEqual(['v0.31.0']);
    expect(deps.bits.pushed).toEqual(['v0.31.0']);
    expect(deps.bits.builtVersions).toEqual(['0.31.0']);
    const notes = deps.bits.notes.get('v0.31.0');
    expect(notes).toContain('## Release — backlog-campaign v0.31.0');
    expect(notes).toContain(NOTES_FOOTER);
    expect(notes).toContain('- Cadence');
    expect(notes).not.toContain('/pull/');
    expect(notes).not.toContain(`#${CADENCE_THRESHOLD + 1}`);
    expect(deps.bits.gitCalls.some((cmd) => cmd.startsWith('git add') && cmd.includes('.github/releases/v0.31.0.md'))).toBe(
      true,
    );
    expect(deps.bits.gitCalls.some((cmd) => cmd.includes('[skip release]'))).toBe(true);
    for (const { path: manifestPath } of MANIFEST_PATHS) {
      expect(deps.bits.gitCalls.some((cmd) => cmd.includes(manifestPath))).toBe(true);
    }
  });

  test('[skip release] HEAD with N<threshold does not tag even with force', async () => {
    const deps = mockDeps({
      prs: nPrs(CADENCE_THRESHOLD - 1),
      headSubject: 'chore: bookkeeping [skip release]',
      tagDate: '2020-01-01T00:00:00Z',
    });
    await cutRelease({ ...cutArgs, force: true }, deps);
    expect(deps.bits.tagged).toEqual([]);
  });

  test('refuses to cut when no v* tag exists (baseline required)', async () => {
    const deps = mockDeps({ prs: nPrs(20), latestTag: null });
    await withExitMocked(async (exitSpy) => {
      await expect(cutRelease(cutArgs, deps)).rejects.toBeInstanceOf(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
    expect(deps.bits.tagged).toEqual([]);
    expect(deps.bits.pushed).toEqual([]);
  });

  test('a later run after the new tag lands is a no-op (does not retag)', async () => {
    const deps = mockDeps({ prs: [], latestTag: 'v0.31.0' });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toEqual([]);
    expect(deps.bits.pushed).toEqual([]);
  });

});

describe('release notes cover the whole pending range (#2902)', () => {
  test('every shipped PR is listed when more than the threshold are pending, newest first', async () => {
    const fixes = Array.from({ length: CADENCE_THRESHOLD + 2 }, (_, i) => `newer repair ${String.fromCharCode(97 + i)}`);
    const features = ['oldest feature', 'second oldest feature'];
    const commits = logCommits(
      { subject: 'fix: unshipped repair (#200)', paths: ['documentation/x.md'] },
      ...fixes.map((t, i) => ({ subject: `fix: ${t} (#${100 - i})`, paths: ['skills/blackhole/SKILL.md'] })),
      ...features.map((t, i) => ({ subject: `feat: ${t} (#${2 - i})`, paths: ['skills/blackhole/SKILL.md'] })),
    );
    const deps = mockDeps({ commits });
    await cutRelease(cutArgs, deps);

    expect(deps.bits.tagged).toEqual(['v0.31.0']);
    const bullets = (deps.bits.notes.get('v0.31.0') ?? '').split('\n').filter((l) => l.startsWith('- '));
    const expected = [...features, ...fixes].map((t) => `- ${t.charAt(0).toUpperCase()}${t.slice(1)}`);
    expect(bullets.sort()).toEqual(expected.sort());
  });
});

describe('prepareCadenceRelease', () => {
  test('writes deterministic notes and bumps when policy cuts', async () => {
    const deps = mockDeps({ prs: nPrs(CADENCE_THRESHOLD), tagDate: '2020-01-01T00:00:00Z' });
    const tag = await prepareCadenceRelease({ prepare: true, cut: false, force: false, json: false }, deps);
    expect(tag).toBe('v0.31.0');
    expect(deps.bits.notes.get('v0.31.0')).toContain('- Cadence');
    expect(deps.bits.notes.get('v0.31.0')).toContain('#### General');
    expect(deps.bits.builtVersions).toEqual(['0.31.0']);
    expect(deps.bits.tagged).toEqual([]);
  });
});

describe('single CADENCE_THRESHOLD constant', () => {
  test('workflow and scripts do not scatter a second threshold literal', () => {
    const workflow = fs.readFileSync(WORKFLOW, 'utf-8');
    expect(workflow).toContain('CADENCE_THRESHOLD');
    expect(workflow).not.toMatch(/\b10\b/);
    const policy = fs.readFileSync(path.join(import.meta.dirname, 'lib', 'release-policy.ts'), 'utf-8');
    expect(policy).toMatch(/export const CADENCE_THRESHOLD = 10;/);
    const lib = fs.readFileSync(LIB_SRC, 'utf-8');
    expect(lib).toContain("from './release-policy.ts'");
    expect(RELEASE_THRESHOLD).toBe(10);
    const cli = fs.readFileSync(CLI_SRC, 'utf-8');
    expect(cli).not.toMatch(/mergedPrCount\s*[<>=]+\s*10/);
    expect(cli).toContain('CADENCE_THRESHOLD');
  });
});

describe('release-cadence.yml', () => {
  const yaml = fs.readFileSync(WORKFLOW, 'utf-8');
  const releaseYaml = fs.readFileSync(RELEASE_WORKFLOW, 'utf-8');

  test('cron every 2h Mon-Sat, workflow_dispatch force, enabled-flag gate, hosted ubuntu-latest only', () => {
    expect(yaml).toContain('cron: "17 */2 * * 1-6"');
    expect(yaml).toContain('workflow_dispatch:');
    expect(yaml).toContain('force:');
    expect(yaml).toContain("if: vars.RELEASE_CADENCE_ENABLED != 'false'");
    expect(yaml).toContain("if: vars.RELEASE_CADENCE_ENABLED == 'false'");
    expect(yaml).toMatch(/^\s*runs-on: ubuntu-latest$/m);
    expect(yaml).not.toContain('self-hosted');
    expect(yaml).not.toContain('pcfixe');
    expect(yaml).not.toContain('CI_COMPUTE');
    expect(yaml).toContain('group: release-cadence');
    expect(yaml).toContain('cancel-in-progress: false');
  });

  test('does not publish a GitHub Release — release.yml remains the sole publisher', () => {
    expect(yaml).not.toContain('action-gh-release');
    expect(yaml).not.toContain('gh release create');
    expect(releaseYaml).toContain('softprops/action-gh-release');
    expect(yaml).toContain('bun run release-cadence');
  });

  test('publish job calls release.yml for the new tag (a GITHUB_TOKEN tag push triggers no run)', () => {
    expect(yaml).toContain('uses: ./.github/workflows/release.yml');
    expect(yaml).toContain('tag: ${{ needs.cut.outputs.tag || needs.cut.outputs.unpublished }}');
    expect(yaml).toContain("if: needs.cut.outputs.tag != '' || needs.cut.outputs.unpublished != ''");
    expect(yaml).toContain('unpublished: ${{ steps.cut.outputs.unpublished }}');
    expect(releaseYaml).toContain('workflow_call:');
    expect(releaseYaml).toContain('tag_name: ${{ inputs.tag || github.ref_name }}');
  });

  test('the release gate only reports, in its own job that can neither delay nor fail the publish', () => {
    type Step = { run?: string; id?: string; if?: string; 'continue-on-error'?: boolean; 'timeout-minutes'?: number };
    type Job = { needs?: unknown; steps: Step[]; permissions?: Record<string, string>; 'continue-on-error'?: boolean; 'timeout-minutes'?: number };
    const { jobs } = Bun.YAML.parse(releaseYaml) as { jobs: Record<string, Job> };

    expect(jobs.release.steps.some((s) => s.run?.includes('release.ts gate'))).toBe(false);
    expect(jobs.release.needs).toBeUndefined();

    const report = jobs['gate-report'];
    expect(report['continue-on-error']).toBe(true);
    expect(report.permissions).toEqual({ contents: 'read' });
    const gate = report.steps.find((s) => s.run?.includes('release.ts gate'))!;
    expect(gate.run).toContain('--summary "$GITHUB_STEP_SUMMARY"');
    expect(gate['continue-on-error']).toBe(true);
    // A step timeout is a failure the last step reports; a job timeout would cancel the job instead.
    const limits = report.steps.slice(0, -1).map((s) => s['timeout-minutes'] ?? Infinity);
    expect(limits.reduce((a, b) => a + b, 0)).toBeLessThan(report['timeout-minutes']!);
    expect(report.steps.some((s) => s.if === `always() && steps.${gate.id}.outcome != 'success'` && s.run?.includes('GITHUB_STEP_SUMMARY'))).toBe(true);
    expect(releaseYaml).not.toContain('secrets.');
    expect(releaseYaml).not.toContain('ANTHROPIC');
  });

  test('sets no repo variable or secret, and hands the cut no model token or CLI', () => {
    expect(yaml).not.toMatch(/^\s+gh variable set/m);
    expect(yaml).not.toMatch(/^\s+gh secret set/m);
    expect(yaml).not.toContain('secrets.');
    expect(yaml).not.toContain('claude-code');
    expect(yaml).not.toContain('npm i ');
  });

  test('skips a stale SHA and checks Verify via the cut script, not a second publisher', () => {
    expect(yaml).toContain('Skip a run that main has outrun');
    expect(yaml).toContain('id: fresh');
    expect(yaml).toContain('actions: read');
  });
});

describe('verifyFreshness (ADR-063 M2)', () => {
  const run = (conclusion: string | null, headSha: string, status = 'completed') => ({ status, conclusion, headSha });
  const always = () => true;
  const never = () => false;
  const quiet = () => undefined;

  test('newest completed run green and an ancestor of the tip is fresh', () => {
    expect(verifyFreshness(() => [run('success', 'aaa')], always, quiet)).toBe(true);
  });

  test('a red newest run is not fresh even when an older run is green', () => {
    expect(verifyFreshness(() => [run('failure', 'bbb'), run('success', 'aaa')], always, quiet)).toBe(false);
  });

  test('cancelled, skipped and in-progress runs are passed over to the next completed run', () => {
    const runs = [run('cancelled', 'ddd'), run('skipped', 'ccc'), run(null, 'bbb', 'in_progress'), run('success', 'aaa')];
    const seen: string[] = [];
    const fresh = verifyFreshness(
      () => runs,
      (sha) => {
        seen.push(sha);
        return true;
      },
      quiet,
    );
    expect(fresh).toBe(true);
    expect(seen).toEqual(['aaa']);
  });

  test('an empty listing is not fresh and logs why', () => {
    const lines: string[] = [];
    expect(verifyFreshness(() => [], always, (m) => lines.push(m))).toBe(false);
    expect(lines.join('\n')).toContain('no completed verify run');
  });

  test('a green run that is not an ancestor of the tip is not fresh', () => {
    expect(verifyFreshness(() => [run('success', 'aaa')], never, quiet)).toBe(false);
  });

  test('a listing that throws fails closed', () => {
    const lines: string[] = [];
    const fresh = verifyFreshness(
      () => {
        throw new Error('gh: HTTP 502');
      },
      always,
      (m) => lines.push(m),
    );
    expect(fresh).toBe(false);
    expect(lines.join('\n')).toContain('HTTP 502');
  });

  test('an ancestry check that throws fails closed', () => {
    const fresh = verifyFreshness(
      () => [run('success', 'aaa')],
      () => {
        throw new Error('bad object');
      },
      quiet,
    );
    expect(fresh).toBe(false);
  });

  test('the old exact-SHA helpers are gone', () => {
    const cli = fs.readFileSync(CLI_SRC, 'utf-8');
    const lib = fs.readFileSync(LIB_SRC, 'utf-8');
    expect(cli + lib).not.toMatch(new RegExp(['verifyWorkflow', 'Succeeded'].join('')));
  });
});

describe('commitVerified (ADR-063 M2)', () => {
  const run = (conclusion: string | null, headSha: string, status = 'completed') => ({ status, conclusion, headSha });
  const quiet = () => undefined;

  test.each([
    ['newest green run and the commit is its ancestor', [run('success', 'green')], true, true],
    ['newest green run but the commit is not its ancestor', [run('success', 'green')], false, false],
    ['newest run is red', [run('failure', 'red'), run('success', 'green')], true, false],
    ['no runs', [], true, false],
  ])('%s -> %p', (_name, runs, ancestor, expected) => {
    expect(commitVerified(() => runs, () => ancestor, 'commit', quiet)).toBe(expected);
  });

  test('asks whether the commit is an ancestor of the green run, in that argument order', () => {
    const calls: Array<[string, string]> = [];
    commitVerified(
      () => [run('success', 'green')],
      (commit, greenSha) => {
        calls.push([commit, greenSha]);
        return true;
      },
      'commit',
      quiet,
    );
    expect(calls).toEqual([['commit', 'green']]);
  });

  test('a listing that throws fails closed and logs why', () => {
    const lines: string[] = [];
    const ok = commitVerified(
      () => {
        throw new Error('gh: HTTP 502');
      },
      () => true,
      'commit',
      (m) => lines.push(m),
    );
    expect(ok).toBe(false);
    expect(lines.join('\n')).toContain('HTTP 502');
  });

  test('an unverified commit logs the reason', () => {
    const lines: string[] = [];
    expect(commitVerified(() => [run('failure', 'red')], () => true, 'commit', (m) => lines.push(m))).toBe(false);
    expect(lines.join('\n')).toContain('concluded failure');
  });
});

describe('release-cadence.yml interval trigger (2026-12-03)', () => {
  const yaml = fs.readFileSync(WORKFLOW, 'utf-8');
  const jobBlock = (name: string): string => {
    const start = yaml.indexOf(`\n  ${name}:\n`);
    const rest = yaml.slice(start + 1);
    const next = rest.slice(1).search(/\n  [a-z-]+:\n/);
    return next < 0 ? rest : rest.slice(0, next + 1);
  };

  test('has no workflow_run trigger; cron is Mon-Sat every 2h; dispatch remains', () => {
    expect(yaml).not.toMatch(/^\s*workflow_run:$/m);
    expect(yaml).not.toContain('github.event.workflow_run');
    expect(yaml).toContain('cron: "17 */2 * * 1-6"');
    expect(yaml).toContain('workflow_dispatch:');
    expect(yaml).toContain('force:');
    expect(yaml).toContain('Europe/Paris');
  });

  test('cut job only runs on main when the kill switch is not false', () => {
    const cut = jobBlock('cut');
    const cond = cut.split('\n    name:')[0] ?? '';
    expect(cond).toContain("vars.RELEASE_CADENCE_ENABLED != 'false'");
    expect(cond).toContain("github.ref == 'refs/heads/main'");
    expect(cond).not.toContain('workflow_run');
  });

  test('disabled-notice runs whenever the kill switch is false', () => {
    const notice = jobBlock('disabled-notice').split('\n    name:')[0] ?? '';
    expect(notice).toContain("vars.RELEASE_CADENCE_ENABLED == 'false'");
    expect(notice).not.toContain('workflow_run');
  });

  test('the failing-cut issue is closed only by a run that pushed a tag', () => {
    const cut = jobBlock('cut');
    const step = cut.slice(cut.indexOf('- name: Close the failing-cut issue')).split('\n        uses:')[0] ?? '';
    expect(step.split('\n').slice(1).map((line) => line.trim())).toEqual(["if: steps.cut.outputs.tag != ''"]);
  });

  test('a failed cut and a failed publish are both reported on the tracking issue', () => {
    type Job = { needs?: string[]; if?: string; permissions?: Record<string, string>; steps: { if?: string; with?: { script?: string } }[] };
    const { jobs } = Bun.YAML.parse(yaml) as { jobs: Record<string, Job> };
    const report = jobs['report-failure'];
    expect(report.needs).toEqual(['cut', 'publish']);
    expect(report.if).toBe("always() && (needs.cut.result == 'failure' || needs.publish.result == 'failure' || needs.publish.result == 'cancelled')");
    expect(report.steps[0].with?.script).toContain('["failure", "cancelled"].includes(process.env.PUBLISH_RESULT)');
    expect(report.permissions).toEqual({ issues: 'write' });
    expect(report.steps[0].with?.script).toContain('const title = "release-cadence cut is failing on main"');
    expect(jobs.cut.steps.some((s) => s.if === 'failure()')).toBe(false);
  });

  test('no checkout sets ref', () => {
    expect(yaml).not.toMatch(/^\s*(?:- )?ref:/m);
  });
});

describe('release policy docs (1324)', () => {
  const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), 'utf-8');
  const docs = [
    '.claude/skills/prj-create-release/SKILL.md',
    '.claude/skills/prj-create-release/references/checklist.md',
    '.github/rules/release-milestone-governance.mdc',
    'documentation/runbooks/release-cadence.md',
    'documentation/decisions/ADR-060-cadence-primary-release-policy.md',
  ];

  test('no doc presents a separate marketplace publish step', () => {
    for (const rel of docs) {
      expect(read(rel)).not.toMatch(
        /marketplace[ -]publish|publish(?:ing)? (?:to )?(?:the )?(?:Claude |Codex )?(?:marketplace|registry)/i,
      );
    }
  });

  test('skill marks the manual flow as hotfix-only with [skip release] and links the ADR', () => {
    const skill = read('.claude/skills/prj-create-release/SKILL.md');
    expect(skill).toContain('[skip release]');
    expect(skill).toContain('ADR-060');
    expect(skill).toMatch(/hotfix/i);
  });

  test('runbook documents interval cadence: only threshold or force may cut', () => {
    const runbook = read('documentation/runbooks/release-cadence.md');
    expect(runbook).toContain('17 */2 * * 1-6');
    expect(runbook).toMatch(/only .*threshold.* or `force` may cut/i);
    expect(runbook).not.toMatch(/The \*\*immediate class\*\* is also live/);
    expect(runbook).toMatch(/Europe\/Paris/);
  });
});

describe('live-gate docs do not still claim early/immediate/workflow_run (2026-12-03 HOLD)', () => {
  const yamlQuotedSummary = (content: string): string => {
    const block = /^---\n([\s\S]*?)\n---/.exec(content);
    if (!block) throw new Error('missing frontmatter');
    const line = /^summary:\s+"(.*)"$/m.exec(block[1]!);
    if (!line) throw new Error('missing summary');
    return line[1]!;
  };

  test('protocol copies have no present-tense immediate release cut', () => {
    const copies = [
      'src/references/blackhole-protocol.md',
      'rules/blackhole-protocol.mdc',
      'skills/blackhole/references/blackhole-protocol.md',
      'references/blackhole-protocol.md',
      '.cursor/rules/blackhole-protocol.mdc',
      '.cursor/skills/blackhole/references/blackhole-protocol.md',
      '.claude/rules/blackhole-protocol.md',
      '.claude/skills/blackhole/references/blackhole-protocol.md',
    ];
    for (const rel of copies) {
      const text = fs.readFileSync(path.join(REPO, rel), 'utf-8');
      expect(text.includes('immediate release cut')).toBe(false);
    }
  });

  test('ADR-060 and ADR-063 YAML summaries do not describe early/immediate/workflow_run as the live gate', () => {
    const adr060 = yamlQuotedSummary(
      fs.readFileSync(path.join(REPO, 'documentation/decisions/ADR-060-cadence-primary-release-policy.md'), 'utf-8'),
    );
    const adr063 = yamlQuotedSummary(
      fs.readFileSync(path.join(REPO, 'documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md'), 'utf-8'),
    );
    expect(adr060).not.toMatch(/cuts early below the threshold/);
    expect(adr060).not.toMatch(/early cut/);
    expect(adr063).not.toMatch(/a workflow_run on the repo's main-CI/);
    expect(adr063).not.toMatch(/optional immediate class/);
    expect(adr063).toMatch(/no workflow_run trigger/);
    expect(adr063).toMatch(/no early or immediate live cut/);
  });
});

describe('Paris Sunday skip (2026-12-03)', () => {
  // 2026-06-06 is Saturday. 22:17 UTC = Sunday 00:17 Europe/Paris (CEST).
  const parisSunday = () => new Date('2026-06-06T22:17:00Z');
  // 2026-12-05 is Saturday. 22:17 UTC = Saturday 23:17 Europe/Paris (CET).
  const parisSaturday = () => new Date('2026-12-05T22:17:00Z');

  test('cutRelease no-ops a full batch when Europe/Paris is Sunday', async () => {
    const deps = mockDeps({ now: parisSunday });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toEqual([]);
    expect((deps.bits.logs ?? []).join('\n')).toMatch(/Europe\/Paris is Sunday/);
  });

  test('--force still cuts on a Paris Sunday', async () => {
    const deps = mockDeps({ now: parisSunday, prs: nPrs(1) });
    await cutRelease({ ...cutArgs, force: true }, deps);
    expect(deps.bits.tagged).toEqual(['v0.31.0']);
  });

  test('a Saturday-in-Paris slot still cuts a full batch', async () => {
    const deps = mockDeps({ now: parisSaturday });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toHaveLength(1);
  });

  test('dry-run wouldCut is false on a Paris Sunday even at threshold', async () => {
    const status = await dryRunStatus(
      { ...cutArgs, cut: false, json: true },
      mockDeps({ now: parisSunday }),
    );
    expect(status.cut).toBe(false);
  });
});

describe('interval-only live cut (ADR-063 2026-12-03)', () => {
  const dry = { prepare: false, cut: false, force: false, json: true };
  const old = '2020-01-01T00:00:00Z';

  test('one verified hooks commit below the threshold does not cut', async () => {
    const status = await dryRunStatus(dry, mockDeps({ prs: nPrs(1), commits: hooksCommit, tagDate: old }));
    expect(status.cut).toBe(false);
    const deps = mockDeps({ prs: nPrs(1), commits: hooksCommit, tagDate: old });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toEqual([]);
    expect(deps.bits.pushed).toEqual([]);
  });

  test('one age-due PR below the threshold does not cut', async () => {
    const ageDue = [pr(1, 'feat: cadence', '2026-12-01T00:00:00Z')];
    const status = await dryRunStatus(dry, mockDeps({ prs: ageDue, tagDate: old }));
    expect(status.cut).toBe(false);
    const deps = mockDeps({ prs: ageDue, tagDate: old });
    await cutRelease(cutArgs, deps);
    expect(deps.bits.tagged).toEqual([]);
    expect(deps.bits.pushed).toEqual([]);
  });

  test('the threshold cuts as batch', async () => {
    const status = await dryRunStatus(dry, mockDeps({ prs: nPrs(CADENCE_THRESHOLD), tagDate: old }));
    expect(status).toMatchObject({ class: 'batch', cut: true });
  });

  test('force cuts one PR', async () => {
    const deps = mockDeps({ prs: nPrs(1), commits: hooksCommit, tagDate: old });
    await cutRelease({ ...cutArgs, force: true }, deps);
    expect(deps.bits.tagged).toHaveLength(1);
  });

  test('an immediate commit inside a full batch cuts as batch', async () => {
    const commits = logCommits(
      ...Array.from({ length: CADENCE_THRESHOLD - 1 }, (_, i) => ({ subject: `fix(x): change ${i} (#${i + 1})`, paths: ['skills/a.md'] })),
      { subject: 'fix(hooks): guard the thing (#42)', paths: ['templates/hooks/x.ts'] },
    );
    const status = await dryRunStatus(dry, mockDeps({ commits, tagDate: old }));
    expect(status).toMatchObject({ class: 'batch', cut: true });
  });
});

describe('first-parent pending reader', () => {
  test('resolveAnchor uses pendingCommits from a canned log', async () => {
    const raw =
      '\x1e' +
      'a'.repeat(40) +
      '\x1f2026-11-02T00:00:00Z\x1ffeat(x): one (#7)\x1f\x1f\nskills/blackhole/SKILL.md\n';
    const commits = parseFirstParentLog(raw);
    const deps = mockDeps({ commits, prs: [] });
    const status = await dryRunStatus({ prepare: false, cut: false, force: false, json: true }, deps);
    expect(status.pending).toBe(1);
  });
});

describe('remoteTagExists fail-closed, remote git guard, and tagReleaseOnceOrFail error logging (#2552)', () => {
  test('default remoteTagExists fails closed on git ls-remote errors and guards execSync', () => {
    const calls: Array<{ cmd: string; opts: { env?: NodeJS.ProcessEnv; timeout?: number } }> = [];
    const execSpy = spyOn(childProcess, 'execSync').mockImplementation(((cmd: string, opts?: Record<string, unknown>) => {
      calls.push({ cmd, opts: (opts ?? {}) as { env?: NodeJS.ProcessEnv; timeout?: number } });
      if (cmd.startsWith('git ls-remote')) throw new Error('fatal: unable to access origin');
      return '';
    }) as never);
    try {
      const deps = createDefaultReleaseCadenceDeps();
      expect(() => deps.remoteTagExists('v0.31.0')).toThrow('fatal: unable to access origin');
    } finally {
      execSpy.mockRestore();
    }

    expect(calls).toHaveLength(1);
    expect(calls[0]!.cmd).toBe('git ls-remote --tags origin refs/tags/v0.31.0');
    expect(calls[0]!.opts.timeout).toBe(GIT_NETWORK_TIMEOUT_MS);
    expect(calls[0]!.opts.env?.GIT_TERMINAL_PROMPT).toBe('0');
  });

  test('a failed local git read throws instead of reading as an absent tag', () => {
    const execSpy = spyOn(childProcess, 'execSync').mockImplementation((() => {
      throw new Error('fatal: not a git repository');
    }) as never);
    try {
      const deps = createDefaultReleaseCadenceDeps();
      expect(() => deps.latestVTag()).toThrow('fatal: not a git repository');
      expect(() => deps.tagDateIso('v0.31.0')).toThrow('fatal: not a git repository');
      expect(() => deps.tagExists('v0.31.0')).toThrow('fatal: not a git repository');
    } finally {
      execSpy.mockRestore();
    }
  });

  test('a readable repo without the tag still reads as absent', () => {
    const execSpy = spyOn(childProcess, 'execSync').mockImplementation((() => '\n') as never);
    try {
      const deps = createDefaultReleaseCadenceDeps();
      expect(deps.latestVTag()).toBeNull();
      expect(deps.tagExists('v0.31.0')).toBe(false);
    } finally {
      execSpy.mockRestore();
    }
  });

  test('cutRelease stops when the HEAD subject cannot be read, so a [skip release] marker is never missed', async () => {
    const deps = mockDeps();
    const { git } = deps;
    deps.git = (cmd) => {
      if (cmd === 'git log -1 --format=%s') throw new Error('fatal: bad object HEAD');
      return git(cmd);
    };
    await expect(cutRelease(cutArgs, deps)).rejects.toThrow('fatal: bad object HEAD');
    expect(deps.bits.tagged).toEqual([]);
    expect(deps.bits.pushed).toEqual([]);
  });

  test('default git guards remote commands with timeout and GIT_TERMINAL_PROMPT=0 and leaves local commands unguarded', () => {
    const calls: Array<{ cmd: string; opts: { env?: NodeJS.ProcessEnv; timeout?: number } }> = [];
    const execSpy = spyOn(childProcess, 'execSync').mockImplementation(((cmd: string, opts?: Record<string, unknown>) => {
      calls.push({ cmd, opts: (opts ?? {}) as { env?: NodeJS.ProcessEnv; timeout?: number } });
      return 'ok\n';
    }) as never);
    try {
      const deps = createDefaultReleaseCadenceDeps();
      expect(deps.git('git rev-parse HEAD')).toBe('ok');
      expect(deps.git('git push --atomic origin main v0.31.0')).toBe('ok');
    } finally {
      execSpy.mockRestore();
    }

    expect(calls[0]!.opts.timeout).toBeUndefined();
    expect(calls[0]!.opts.env?.GIT_TERMINAL_PROMPT).toBe(process.env.GIT_TERMINAL_PROMPT);
    expect(calls[1]!.opts.timeout).toBe(GIT_NETWORK_TIMEOUT_MS);
    expect(calls[1]!.opts.env?.GIT_TERMINAL_PROMPT).toBe('0');
  });

  test('tagReleaseOnceOrFail logs the caught error message before exiting 1', async () => {
    const errors: string[] = [];
    const headSubject = 'chore(release): prepare v0.31.0 [skip release]';
    const deps = mockDeps({
      latestTag: 'v0.30.1',
      pkgVersion: '0.31.0',
      headSubject,
      commits: logCommits({ subject: headSubject, paths: ['package.json', '.github/releases/v0.31.0.md'] }),
      notes: new Map([['v0.31.0', 'existing notes']]),
    });
    deps.error = (msg) => {
      errors.push(msg);
    };
    deps.validateRelease = () => {
      throw new Error('git ls-remote timed out after 120000ms');
    };

    await withExitMocked(async (exitSpy) => {
      await expect(cutRelease(cutArgs, deps)).rejects.toBeInstanceOf(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    expect(errors.some((e) => e.includes('Tagging refused for v0.31.0') && e.includes('git ls-remote timed out after 120000ms'))).toBe(true);
  });
});

describe('detectCutState exhaustiveness', () => {
  const states: CutState[] = [
    'nothing-pending',
    'tag-without-release',
    'release-commit-without-tag',
    'done',
    'conflict',
  ];
  test('every CutState value is named', () => {
    for (const state of states) {
      expect(typeof state).toBe('string');
    }
    expect(detectCutState({
      latestTag: 'v1.0.0',
      latestTagVersion: '1.0.0',
      manifestVersion: '1.0.0',
      headSubject: 'feat: x',
      localTagExists: () => false,
      remoteTagExists: () => false,
      releaseExists: () => false,
      notesExist: () => false,
      openPendingCount: 0,
    })).toBe('nothing-pending');
  });
});
