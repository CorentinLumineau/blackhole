import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// CLI: `--issue` reads plans/issue-<N>.md beside the queue, or from --plans-dir.
const script = path.join(import.meta.dirname, 'stack-parent.ts');
const parentFiles = JSON.stringify({ '1381': ['scripts/lib/bar.ts'] });
const plan = '# Plan\n\n## Touch-Paths\n\n- `scripts/lib/foo.test.ts`\n';

let tmp = '';
afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  tmp = '';
});

const setup = (): string => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-parent-cli-'));
  const state = path.join(tmp, '.blackhole');
  fs.mkdirSync(path.join(state, 'plans'), { recursive: true });
  const issues = {
    '1381': { status: 'in-flight', pr: 1385, touch_paths: ['scripts/lib/bar.ts'] },
    '1376': { status: 'ready', pr: null, touch_paths: ['src/**', 'scripts/**', 'fixtures/**'] },
  };
  fs.writeFileSync(path.join(state, 'queue.json'), JSON.stringify({ issues }));
  return state;
};

const run = (state: string, extra: string[] = []): unknown => {
  const r = Bun.spawnSync(
    ['bun', 'run', script, '--queue', path.join(state, 'queue.json'), '--issue', '1376', '--parent-files', parentFiles, ...extra],
    { cwd: tmp },
  );
  expect(r.exitCode).toBe(0);
  return JSON.parse(r.stdout.toString());
};

describe('stack-parent.ts --issue', () => {
  test('without a plan the default globs stack on the unrelated open PR', () => {
    expect((run(setup()) as { parent: number }).parent).toBe(1381);
  });
  test('reads the plan from plans/ beside the queue by default', () => {
    const state = setup();
    fs.writeFileSync(path.join(state, 'plans', 'issue-1376.md'), plan);
    expect(run(state)).toBeNull();
  });
  test('--plans-dir overrides the plans location', () => {
    const state = setup();
    const other = path.join(tmp, 'elsewhere');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'issue-1376.md'), plan);
    expect((run(state) as { parent: number }).parent).toBe(1381);
    expect(run(state, ['--plans-dir', other])).toBeNull();
  });
  test('skips reading plan files for merged, closed, non-PR, and file-backed open-PR entries (#3247)', () => {
    const state = setup();
    const queue = {
      issues: {
        '1001': { status: 'merged', pr: 1101, touch_paths: ['src/**'] },
        '1002': { status: 'closed', pr: 1102, touch_paths: ['src/**'] },
        '1003': { status: 'ready', pr: null, touch_paths: ['src/**'] },
        '1381': { status: 'in-flight', pr: 1385, touch_paths: ['scripts/lib/bar.ts'] },
        '1376': { status: 'ready', pr: null, touch_paths: ['src/**', 'scripts/**', 'fixtures/**'] },
      },
    };
    fs.writeFileSync(path.join(state, 'queue.json'), JSON.stringify(queue));
    // Placing a directory at a historical or file-backed parent's plan path would throw EISDIR if readFileSync ran on it.
    for (const skipped of [1001, 1002, 1003, 1381]) {
      fs.mkdirSync(path.join(state, 'plans', `issue-${skipped}.md`));
    }
    fs.writeFileSync(path.join(state, 'plans', 'issue-1376.md'), plan);
    expect(run(state)).toBeNull();
  });
});

describe('stack-parent.ts --pr', () => {
  const recheck = (state: string, ...args: string[]) => {
    const r = Bun.spawnSync(['bun', 'run', script, '--queue', path.join(state, 'queue.json'), '--pr', '1385', '--forge', 'gitea', ...args], { cwd: tmp });
    return { code: r.exitCode, out: r.stdout.toString() };
  };
  test('an unreadable config.json is "unknown" with exit 3, not a crash', () => {
    const state = setup();
    fs.writeFileSync(path.join(state, 'config.json'), '{ "repo": ');
    const { code, out } = recheck(state, '--repo-slug', 'o/r');
    expect(code).toBe(3);
    expect(JSON.parse(out)).toMatchObject({ action: 'unknown', reason: expect.stringContaining('config.json') });
  });
  test('a missing --repo-slug stays a usage error, which no retry can clear', () => {
    expect(recheck(setup())).toEqual({ code: 1, out: '' });
  });
});

describe('stack-parent.ts --issue reads config.json beside the queue (#1458)', () => {
  const writeConfig = (state: string, cfg: unknown): void =>
    fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify(cfg));

  test('an unplanned issue does not stack on its config default globs', () => {
    const state = setup();
    writeConfig(state, { default_touch_paths: ['src/**', 'scripts/**', 'fixtures/**'] });
    expect(run(state)).toBeNull();
  });
  test('an explicit --default-touch-paths wins over config.json', () => {
    const state = setup();
    writeConfig(state, { default_touch_paths: ['src/**', 'scripts/**', 'fixtures/**'] });
    expect((run(state, ['--default-touch-paths', '[]']) as { parent: number }).parent).toBe(1381);
  });
  test('a plan named <N>.md is read when issue-<N>.md is absent', () => {
    const state = setup();
    fs.writeFileSync(path.join(state, 'plans', '1376.md'), plan);
    expect(run(state)).toBeNull();
  });
});

describe('stack-parent.ts --plan-touch-paths (#1458)', () => {
  const runPlan = (state: string, issue: string): unknown => {
    const r = Bun.spawnSync(['bun', 'run', script, '--queue', path.join(state, 'queue.json'), '--plan-touch-paths', issue], { cwd: tmp });
    expect(r.exitCode).toBe(0);
    return JSON.parse(r.stdout.toString());
  };
  test('prints the plan Touch-Paths to write into the queue entry', () => {
    const state = setup();
    fs.writeFileSync(path.join(state, 'plans', 'issue-1376.md'), plan);
    expect(runPlan(state, '1376')).toEqual(['scripts/lib/foo.test.ts']);
  });
  test('joins the plan package_root onto sub-package Touch-Paths (#1462)', () => {
    const state = setup();
    fs.writeFileSync(path.join(state, 'plans', 'issue-1376.md'), `---\npackage_root: apps/invest\n---\n${plan}`);
    expect(runPlan(state, '1376')).toEqual(['apps/invest/scripts/lib/foo.test.ts']);
  });
  test('prints null when there is no plan or it declares no Touch-Paths', () => {
    const state = setup();
    expect(runPlan(state, '1376')).toBeNull();
    fs.writeFileSync(path.join(state, 'plans', 'issue-1376.md'), '# Plan\n');
    expect(runPlan(state, '1376')).toBeNull();
  });
});

// The dispatch glue (targetBranch + pureAdditions) is exercised against a real temp git repo: a
// parent PR ref under refs/blackhole/pr/ and the target branch under refs/remotes/origin/.
describe('stack-parent.ts --issue pure-addition glue (#1555)', () => {
  const INDEX = 'documentation/decisions/INDEX.md';
  const git = (repo: string, ...args: string[]): string => {
    const r = Bun.spawnSync(['git', '-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
    expect(r.exitCode).toBe(0);
    return r.stdout.toString().trim();
  };

  /** Repo whose `origin/<target>` holds a 2-row INDEX; PR 1385's ref carries `indexAtPr` as that file. */
  const setupRepo = (indexAtPr: string, target = 'main'): string => {
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(path.join(repo, 'documentation', 'decisions'), { recursive: true });
    git(repo, 'init', '-q');
    const write = (content: string): void => fs.writeFileSync(path.join(repo, INDEX), content);
    write('| ADR-1 |\n| ADR-2 |\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    git(repo, 'update-ref', `refs/remotes/origin/${target}`, 'HEAD');
    write(indexAtPr);
    git(repo, 'commit', '-q', '-am', 'parent pr');
    git(repo, 'update-ref', 'refs/blackhole/pr/1385', 'HEAD');
    return repo;
  };

  /** `headSha` is the head the open-PR snapshot reports for PR 1385; by default the local ref is at it. */
  const dispatchWith = (repo: string, config?: unknown, headSha = git(repo, 'rev-parse', 'refs/blackhole/pr/1385')): { parent: number } | null => {
    const state = path.join(tmp, '.blackhole');
    fs.mkdirSync(state, { recursive: true });
    // Issue 1376 declares the index itself, so the only thing keeping it off 1381 is the pure-addition exemption.
    fs.writeFileSync(
      path.join(state, 'queue.json'),
      JSON.stringify({
        issues: {
          '1381': { status: 'in-flight', pr: 1385, touch_paths: [INDEX] },
          '1376': { status: 'ready', pr: null, touch_paths: [INDEX] },
        },
      }),
    );
    if (config !== undefined) fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify(config));
    const snapPath = path.join(tmp, 'open-prs.json');
    const parentPr = { number: 1385, headRefName: 'blackhole/issue-1381', headSha, baseRefName: 'main', isFork: false, draft: false, createdAt: null, files: [INDEX] };
    fs.writeFileSync(snapPath, JSON.stringify({ status: 'ok', filesSource: 'refs', prs: [parentPr] }));
    const r = Bun.spawnSync(
      ['bun', 'run', script, '--queue', path.join(state, 'queue.json'), '--issue', '1376', '--repo-root', repo, '--open-prs', snapPath],
      { cwd: tmp },
    );
    expect(r.exitCode).toBe(0);
    return JSON.parse(r.stdout.toString());
  };

  test('a parent PR that only appends rows to the decisions index does not parent the issue', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-parent-glue-'));
    expect(dispatchWith(setupRepo('| ADR-1 |\n| ADR-2 |\n| ADR-3 |\n'))).toBeNull();
  });
  test('a parent PR that edits an existing row still parents the issue', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-parent-glue-'));
    expect((dispatchWith(setupRepo('| ADR-1 |\n| ADR-2 edited |\n')) as { parent: number }).parent).toBe(1381);
  });
  test('target_branch from config.json selects the base the PR is measured against', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-parent-glue-'));
    // origin/develop exists, origin/main does not: with the default base the numstat finds no merge base and the file stays an overlap.
    const repo = setupRepo('| ADR-1 |\n| ADR-2 |\n| ADR-3 |\n', 'develop');
    expect((dispatchWith(repo) as { parent: number }).parent).toBe(1381);
    expect(dispatchWith(repo, { target_branch: 'develop' })).toBeNull();
  });
  test('a local PR ref behind the head of the parent PR gives no exemption (#4146)', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-parent-glue-'));
    const repo = setupRepo('| ADR-1 |\n| ADR-2 |\n| ADR-3 |\n');
    fs.writeFileSync(path.join(repo, INDEX), '| ADR-1 |\n| ADR-2 edited |\n| ADR-3 |\n');
    git(repo, 'commit', '-q', '-am', 'parent pr edits a row');
    const head = git(repo, 'rev-parse', 'HEAD');
    expect((dispatchWith(repo, undefined, head) as { parent: number }).parent).toBe(1381);
  });
  test('a parent head that is not known gives no exemption', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-parent-glue-'));
    const repo = setupRepo('| ADR-1 |\n| ADR-2 |\n| ADR-3 |\n');
    expect(dispatchWith(repo)).toBeNull();
    const r = Bun.spawnSync(
      ['bun', 'run', script, '--queue', path.join(tmp, '.blackhole', 'queue.json'), '--issue', '1376', '--repo-root', repo, '--parent-files', JSON.stringify({ '1381': [INDEX] })],
      { cwd: tmp },
    );
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout.toString()).parent).toBe(1381);
  });
});

describe('stack-parent.ts lane-prefixed branches & --open-prs (#2096)', () => {
  test('--issue --parent-branches emits antigravity/issue-2065 and falls back to label lane', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-parent-lane-'));
    const state = path.join(tmp, '.blackhole');
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(
      path.join(state, 'queue.json'),
      JSON.stringify({
        issues: {
          '2065': { status: 'in-flight', pr: 2067, labels: ['in-progress:antigravity'], touch_paths: ['scripts/lib/bar.ts'] },
          '2070': { status: 'ready', pr: null, touch_paths: ['scripts/lib/bar.ts'] },
        },
      }),
    );

    const withOverride = Bun.spawnSync(
      [
        'bun',
        'run',
        script,
        '--queue',
        path.join(state, 'queue.json'),
        '--issue',
        '2070',
        '--parent-files',
        JSON.stringify({ '2065': ['scripts/lib/bar.ts'] }),
        '--parent-branches',
        JSON.stringify({ '2065': 'antigravity/issue-2065-custom' }),
      ],
      { cwd: tmp },
    );
    expect(withOverride.exitCode).toBe(0);
    expect(JSON.parse(withOverride.stdout.toString())).toMatchObject({
      parent: 2065,
      parentBranch: 'antigravity/issue-2065-custom',
      parentPr: 2067,
    });

    const fromLabel = Bun.spawnSync(
      [
        'bun',
        'run',
        script,
        '--queue',
        path.join(state, 'queue.json'),
        '--issue',
        '2070',
        '--parent-files',
        JSON.stringify({ '2065': ['scripts/lib/bar.ts'] }),
      ],
      { cwd: tmp },
    );
    expect(fromLabel.exitCode).toBe(0);
    expect(JSON.parse(fromLabel.stdout.toString())).toMatchObject({
      parent: 2065,
      parentBranch: 'antigravity/issue-2065',
      parentPr: 2067,
    });
  });

  test('recheck with --open-prs treats lane-prefixed branches as owned and emits parent PR headRefName', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-parent-recheck-'));
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    const git = (...args: string[]): string => {
      const r = Bun.spawnSync(['git', '-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
      expect(r.exitCode).toBe(0);
      return r.stdout.toString().trim();
    };
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'shared.ts'), 'export const v = 0;\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const baseSha = git('rev-parse', 'HEAD');

    git('checkout', '-qb', 'antigravity/issue-2065');
    fs.writeFileSync(path.join(repo, 'shared.ts'), 'export const v = 1;\n');
    git('commit', '-qam', 'parent');
    const parentSha = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/blackhole/pr/2067', parentSha);

    git('checkout', '-q', 'main');
    git('checkout', '-qb', 'cursor/issue-2068');
    fs.writeFileSync(path.join(repo, 'shared.ts'), 'export const v = 2;\n');
    git('commit', '-qam', 'child');
    const childSha = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/blackhole/pr/2069', childSha);

    git('checkout', '-q', 'main');
    git('checkout', '-qb', 'external/feat', baseSha);
    fs.writeFileSync(path.join(repo, 'shared.ts'), 'export const v = 3;\n');
    git('commit', '-qam', 'external');
    const extSha = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/blackhole/pr/2071', extSha);

    const state = path.join(tmp, '.blackhole');
    fs.mkdirSync(state, { recursive: true });
    const queuePath = path.join(state, 'queue.json');
    fs.writeFileSync(
      queuePath,
      JSON.stringify({
        issues: {
          '2065': { status: 'in-flight', pr: 2067 },
          '2068': { status: 'in-flight', pr: 2069 },
        },
      }),
    );
    const snapPath = path.join(tmp, 'open-prs.json');
    fs.writeFileSync(
      snapPath,
      JSON.stringify({
        status: 'ok',
        filesSource: 'refs',
        prs: [
          { number: 2067, headRefName: 'antigravity/issue-2065', headSha: parentSha, baseRefName: 'main', isFork: false, draft: false, createdAt: null, files: ['shared.ts'] },
          { number: 2069, headRefName: 'cursor/issue-2068', headSha: childSha, baseRefName: 'main', isFork: false, draft: false, createdAt: null, files: ['shared.ts'] },
          { number: 2071, headRefName: 'external/feat', headSha: extSha, baseRefName: 'main', isFork: false, draft: false, createdAt: null, files: ['shared.ts'] },
        ],
      }),
    );

    const owned = Bun.spawnSync(
      ['bun', 'run', script, '--queue', queuePath, '--pr', '2069', '--open-prs', snapPath, '--repo-root', repo],
      { cwd: tmp },
    );
    expect(owned.exitCode).toBe(0);
    expect(JSON.parse(owned.stdout.toString())).toEqual({
      action: 'restack',
      parent: 2067,
      parentBranch: 'antigravity/issue-2065',
      alsoOverlaps: [],
    });

    const external = Bun.spawnSync(
      ['bun', 'run', script, '--queue', queuePath, '--pr', '2071', '--open-prs', snapPath, '--repo-root', repo],
      { cwd: tmp },
    );
    expect(external.exitCode).toBe(0);
    expect(JSON.parse(external.stdout.toString())).toEqual({ action: 'none' });

    const missing = Bun.spawnSync(
      ['bun', 'run', script, '--queue', queuePath, '--pr', '2069', '--open-prs', path.join(tmp, 'missing.json'), '--repo-root', repo],
      { cwd: tmp },
    );
    expect(missing.exitCode).toBe(3);
    expect(JSON.parse(missing.stdout.toString()).action).toBe('unknown');

    // --issue --open-prs populates both parentFiles and parentBranches from the snapshot without forge calls.
    const qWithChild = {
      issues: {
        '2065': { status: 'in-flight', pr: 2067, touch_paths: ['src/unrelated.ts'] },
        '2072': { status: 'ready', pr: null, touch_paths: ['shared.ts'] },
      },
    };
    const qChildPath = path.join(state, 'queue-dispatch.json');
    fs.writeFileSync(qChildPath, JSON.stringify(qWithChild));
    const dispatchSnap = Bun.spawnSync(
      ['bun', 'run', script, '--queue', qChildPath, '--issue', '2072', '--open-prs', snapPath, '--repo-root', repo],
      { cwd: tmp },
    );
    expect(dispatchSnap.exitCode).toBe(0);
    expect(JSON.parse(dispatchSnap.stdout.toString())).toMatchObject({
      parent: 2065,
      parentBranch: 'antigravity/issue-2065',
      parentPr: 2067,
    });
  });
});
