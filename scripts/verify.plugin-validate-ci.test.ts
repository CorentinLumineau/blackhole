import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { cleanGitEnv, withTempGitRepo } from './lib/test-fixtures.ts';

// Pins the Claude Code plugin-validate CI step: `--strict` on `.` and the marketplace bundle,
// plus `claude plugin test` only when a tests/ tree exists. The step must run on pull_request
// (neither the hosted nor the pool runners preinstall the CLI).

const REPO = path.join(import.meta.dirname, '..');
const WORKFLOW = path.join(REPO, '.github', 'workflows', 'verify.yml');
const ROOT_AGENTS = path.join(REPO, 'agents');

const TRUST = "github.event_name == 'push' || (github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository)";

describe('verify.yml Claude plugin validate step', () => {
  const yaml = fs.readFileSync(WORKFLOW, 'utf-8');

  // The `runs-on:` line of one top-level job, found by slicing the job block (no YAML parser dependency).
  const runsOn = (job: string): string => {
    const start = yaml.indexOf(`\n  ${job}:\n`);
    expect(start, job).toBeGreaterThan(-1);
    const rest = yaml.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
    const block = next === -1 ? rest : rest.slice(0, next + 1);
    const m = block.match(/^ {4}runs-on: (.+)$/m);
    expect(m, `${job} runs-on`).not.toBeNull();
    return m![1];
  };

  test.each(['verify-macos'])('%s routes to the pool only on a trusted event, hosted otherwise', (job) => {
    const line = runsOn(job);
    expect(line).toContain(TRUST);
    expect(line).not.toContain('pull_request_target');
    expect(line).toContain('"self-hosted","macmini"');
    // The fork/untrusted branch of the expression resolves to a GitHub-hosted runner.
    expect(line).toMatch(/\|\| ('"\["macos-latest"\]"'|'\["macos-latest"\]')/);
  });

  test('verify matrix stays hosted-only (ubuntu and windows)', () => {
    expect(yaml).toMatch(/os: \[ubuntu-latest, windows-latest\]/);
    expect(runsOn('verify')).toBe('${{ matrix.os }}');
    expect(runsOn('verify')).not.toContain('self-hosted');
  });

  test('the protocol-conformance aggregate and claude-plugin-validate stay GitHub-hosted', () => {
    expect(runsOn('protocol-conformance')).toBe('ubuntu-latest');
    expect(runsOn('claude-plugin-validate')).toBe('ubuntu-latest');
  });

  test('runs claude plugin validate --strict against the repo root and the marketplace bundle', () => {
    expect(yaml).toContain('claude plugin validate --strict .');
    expect(yaml).toContain('claude plugin validate --strict plugins/blackhole-claude');
  });

  test('runs on pull_request: not gated to push, always installs the CLI', () => {
    expect(yaml).toContain('name: Validate Claude plugin (strict)');
    expect(yaml).toContain('name: Setup Claude Code CLI');
    expect(runsOn('claude-plugin-validate')).toBe('ubuntu-latest');
    // Only the green-tree step skip may gate it, never an event condition.
    expect(yaml).not.toMatch(/name: Setup Claude Code CLI\n\s*if: (?!\$\{\{ steps\.green)/);
  });

  test('pins Claude Code CLI 2.1.296 instead of curl | bash latest', () => {
    expect(yaml).toContain('npm i -g @anthropic-ai/claude-code@2.1.296');
    expect(yaml).not.toContain('https://claude.ai/install.sh');
  });

  test('invokes claude plugin test only when a tests/ tree exists', () => {
    expect(yaml).toMatch(/if \[ -d plugins\/blackhole-claude\/tests \] \|\| \[ -d tests \]/);
    expect(yaml).toContain('claude plugin test');
  });
});

// Per-job runner resolution: each job's `runs-on` expression is evaluated for four event fixtures,
// so removing the trust gate from a single job fails exactly that case.
const WORKFLOWS = path.join(REPO, '.github', 'workflows');
/** Steps the pull request jobs run from a local action. A step `verify.yml` may not hold may not be here either, so the test of this action pins its whole step list. */
const BUILD_AND_VERIFY = fs.readFileSync(path.join(REPO, '.github', 'actions', 'build-and-verify', 'action.yml'), 'utf-8');
const jobRunsOn = (file: string, job: string): string => {
  const text = fs.readFileSync(path.join(WORKFLOWS, file), 'utf-8');
  const start = text.indexOf(`\n  ${job}:\n`);
  expect(start, `${file}:${job}`).toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[A-Za-z][\w-]*:\n/);
  const block = next === -1 ? rest : rest.slice(0, next + 1);
  const m = block.match(/^ {4}runs-on: (.+)$/m);
  expect(m, `${file}:${job} runs-on`).not.toBeNull();
  return m![1];
};

// `bun test` skips a path that does not exist as long as another one does, so a renamed spec leaves CI unnoticed.
describe('script paths named by the workflows and the shared action', () => {
  const workflows = fs.readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/.test(file));
  const texts = [...workflows.map((file) => [file, fs.readFileSync(path.join(WORKFLOWS, file), 'utf-8')]), ['build-and-verify/action.yml', BUILD_AND_VERIFY]];
  const named = texts.flatMap(([file, text]) => [...text!.replace(/^\s*#.*$/gm, '').matchAll(/\bscripts\/[\w./-]+\.ts\b/g)].map((m) => `${file}: ${m[0]}`));

  test('the scan sees the Windows subset and a bun run step', () => {
    expect(named).toContain('verify.yml: scripts/lib/platform-adapter.test.ts');
    expect(named).toContain('verify.yml: scripts/lib/test-ci.ts');
  });

  test('every one of them exists', () => {
    expect(named.filter((entry) => !fs.existsSync(path.join(REPO, entry.split(': ')[1]!)))).toEqual([]);
  });
});

const resolveRunner = (runsOnLine: string, github: Record<string, unknown>, os = ''): string[] => {
  const m = runsOnLine.match(/^\$\{\{ fromJSON\((.+)\) \}\}$/);
  if (!m) return [runsOnLine.replace('${{ matrix.os }}', os)];
  const format = (tpl: string, a: string) => tpl.replace('{0}', a);
  const out = new Function('github', 'matrix', 'format', `return ${m[1]};`)(github, { os }, format) as string;
  const parsed = JSON.parse(out) as string | string[];
  return Array.isArray(parsed) ? parsed : [parsed];
};

const repoName = 'o/r';
const EVENTS: Record<string, Record<string, unknown>> = {
  push: { event_name: 'push', repository: repoName, event: {} },
  sameRepoPr: { event_name: 'pull_request', repository: repoName, event: { pull_request: { head: { repo: { full_name: repoName } } } } },
  forkPr: { event_name: 'pull_request', repository: repoName, event: { pull_request: { head: { repo: { full_name: 'x/r' } } } } },
  forkPrTarget: { event_name: 'pull_request_target', repository: repoName, event: { pull_request: { head: { repo: { full_name: 'x/r' } } } } },
  workflowDispatch: { event_name: 'workflow_dispatch', repository: repoName, event: {} },
};
const ctx = (name: string) => EVENTS[name];
const POOL = ['self-hosted', 'macmini'];

describe('CI runner trust gate, evaluated per job', () => {
  test.each([
    ['pr-lint.yml', 'pr-lint'],
    ['secret-scan.yml', 'secret-scan'],
  ])('%s:%s runs on GitHub-hosted ubuntu-latest for every event, never the pool', (file, job) => {
    const line = jobRunsOn(file, job);
    expect(line).not.toContain('self-hosted');
    expect(line).not.toContain('macmini');
    for (const ev of Object.keys(EVENTS)) expect(resolveRunner(line, ctx(ev)), ev).toEqual(['ubuntu-latest']);
  });

  test.each(['pr-lint.yml', 'secret-scan.yml'])('%s names no pool runner and is never tree-skipped', (file) => {
    const text = fs.readFileSync(path.join(WORKFLOWS, file), 'utf-8');
    expect(text).not.toContain('macmini');
    expect(text).not.toContain('actions/cache');
    expect(text).not.toContain('cache-hit');
  });

  test('verify-macos reaches the pool on trusted events, hosted macOS on forks', () => {
    const line = jobRunsOn('verify.yml', 'verify-macos');
    expect(resolveRunner(line, ctx('push'))).toEqual(POOL);
    expect(resolveRunner(line, ctx('sameRepoPr'))).toEqual(POOL);
    expect(resolveRunner(line, ctx('forkPr'))).toEqual(['macos-latest']);
    expect(resolveRunner(line, ctx('forkPrTarget'))).toEqual(['macos-latest']);
    expect(resolveRunner(line, ctx('workflowDispatch'))).toEqual(['macos-latest']);
  });

  test('the aggregate keeps always() and hosted needs only (not verify-macos), and never selects the pool', () => {
    const yaml = fs.readFileSync(path.join(WORKFLOWS, 'verify.yml'), 'utf-8');
    const start = yaml.indexOf('\n  protocol-conformance:\n');
    const rest = yaml.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
    const block = next === -1 ? rest : rest.slice(0, next + 1);
    expect(block).toContain('needs: [verify, test-ubuntu, claude-plugin-validate]');
    expect(block).not.toContain('verify-macos');
    expect(block).toContain('always()');
    expect(block).not.toContain('self-hosted');
    expect(block).not.toContain('mba');
    expect(block).not.toContain('macmini');
  });

  test('every bun install in a pool-capable workflow or the shared action skips lifecycle scripts', () => {
    for (const f of ['verify.yml', 'pr-lint.yml']) {
      const lines = fs.readFileSync(path.join(WORKFLOWS, f), 'utf-8').split('\n').filter((l) => /\bbun install\b/.test(l));
      expect(lines.length, f).toBeGreaterThan(0);
      for (const l of lines) expect(l, f).toContain('--ignore-scripts');
    }
    for (const l of BUILD_AND_VERIFY.split('\n').filter((line) => /\bbun install\b/.test(line))) expect(l).toContain('--ignore-scripts');
  });

  test('hosted-only workflows and jobs never name the pool', () => {
    for (const f of ['release.yml', 'release-cadence.yml', 'release-notes-gate.yml', 'agent-claim.yml']) {
      const text = fs.readFileSync(path.join(WORKFLOWS, f), 'utf-8');
      expect(text, f).not.toContain('self-hosted');
      expect(text, f).not.toContain('mba');
      expect(text, f).not.toContain('macmini');
    }
    expect(jobRunsOn('release-notes-gate.yml', 'release-notes-gate')).toBe('ubuntu-latest');
  });

  const triggers = (file: string): string => /^on:\n((?: .*\n)+)/m.exec(fs.readFileSync(path.join(WORKFLOWS, file), 'utf-8'))?.[1] ?? '';

  test('a release tag starts the notes gate and no job of verify.yml', () => {
    expect(triggers('verify.yml')).toBe('  push:\n    branches: [main, master]\n  pull_request:\n  workflow_dispatch:\n');
    expect(triggers('release-notes-gate.yml')).toBe("  push:\n    tags: ['v*']\n");
  });
});

describe('verify.yml macOS need detection and green-tree step skipping', () => {
  const yaml = fs.readFileSync(path.join(WORKFLOWS, 'verify.yml'), 'utf-8');
  const jobBlock = (job: string): string => {
    const start = yaml.indexOf(`\n  ${job}:\n`);
    expect(start, job).toBeGreaterThan(-1);
    const rest = yaml.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[A-Za-z][\w-]*:\n/);
    const block = next === -1 ? rest : rest.slice(0, next + 1);
    // Drop the comment banner that introduces the following job.
    return block.split(/\n\n+ {2}#/)[0];
  };

  test('verify-macos is gated on the detect job macos output, and runs when it is missing', () => {
    const block = jobBlock('verify-macos');
    expect(block).toMatch(/^ {4}needs: \[detect\]$/m);
    expect(block).toContain("needs.detect.outputs.macos != 'false'");
  });

  test('detect runs hosted, exposes macos and fails safe to true', () => {
    const block = jobBlock('detect');
    expect(block).toMatch(/^ {4}runs-on: ubuntu-latest$/m);
    expect(block).toContain('macos: ${{ steps.files.outputs.macos }}');
    expect(block).toContain('out() { echo "macos=$1"');
    expect(block).toContain('{ out true; exit 0; }');
  });

  const PLATFORM = /^ {10}PLATFORM: '(.+)'$/m.exec(jobBlock('detect'))?.[1] ?? '';

  // Runs the real classifier script from the YAML under `bash -o pipefail` with `gh` stubbed to
  // print a fixed file list (or fail), so the fail-safe behaviour is exercised, not grepped for.
  const classify = (files: string | null, event = 'pull_request', extraEnv: Record<string, string> = {}): string => {
    const m = (jobBlock('detect') + '\n').match(/ {8}run: \|\n((?: {10}.*\n|\n)+)/);
    expect(m, 'detect run block').not.toBeNull();
    const script = m![1].split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'detect-'));
    try {
      const list = path.join(dir, 'list');
      fs.writeFileSync(list, files ?? '');
      fs.writeFileSync(path.join(dir, 'gh'), files === null ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\ncat "${list}"\n`, { mode: 0o755 });
      const out = path.join(dir, 'out');
      fs.writeFileSync(out, '');
      Bun.spawnSync(['bash', '-o', 'pipefail', '-c', script], {
        env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: out, EVENT: event, REPO: 'o/r', PR_NUMBER: '1', BEFORE_SHA: 'abc123', HEAD_SHA: 'def456', PLATFORM, ...extraEnv },
      });
      return fs.readFileSync(out, 'utf-8').trim();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const lines = (n: number, first: string, rest: string) => [first, ...Array.from({ length: n - 1 }, (_, i) => `${rest}${i}.md`)].join('\n') + '\n';

  test.each([
    ['pull_request', 'scripts/wave-plan.ts\ndocumentation/a.md\n', 'macos=false'],
    ['pull_request', '.github/workflows/pr-lint.yml\n', 'macos=false'],
    ['pull_request', 'scripts/wave-plan.ts\nscripts/lib/platform-adapter.ts\n', 'macos=true'],
    ['pull_request', 'scripts/lib/test-ci.process-table.test.ts\n', 'macos=true'],
    ['pull_request', 'scripts/install-hook.sh\n', 'macos=true'],
    ['pull_request', '.github/workflows/verify.yml\n', 'macos=true'],
    ['push', 'documentation/a/b.md\nREADME.md\n', 'macos=false'],
    ['push', 'documentation/a.md\nsrc/x.md\n', 'macos=true'],
    ['push', 'src/code.ts\n', 'macos=true'],
    ['workflow_dispatch', '', 'macos=true'],
  ])('detect classifier: %s of %j gives %s', (event, files, expected) => {
    expect(classify(files, event)).toBe(expected);
  });

  test('detect classifier takes a comparison of 300 files as cut, a pull request of 300 as whole', () => {
    const docs = lines(300, 'documentation/a.md', 'documentation/f');
    expect(classify(docs, 'push')).toBe('macos=true');
    expect(classify(docs, 'pull_request')).toBe('macos=false');
    expect(classify(lines(299, 'documentation/a.md', 'documentation/f'), 'push')).toBe('macos=false');
  });

  test('detect classifier fails safe on a list over the 64 KB pipe buffer (SIGPIPE under pipefail)', () => {
    const big = lines(2000, 'scripts/install-hook.sh', 'documentation/some/long/path/segment/to/pad/the/list/out/file');
    expect(big.length).toBeGreaterThan(65536);
    expect(classify(big)).toBe('macos=true');
    expect(classify(big, 'push')).toBe('macos=true');
  });

  test.each(['pull_request', 'push'])('detect classifier fails safe on an API error, an empty list and a truncated (3000+) list of a %s', (event) => {
    expect(classify(null, event)).toBe('macos=true');
    expect(classify('', event)).toBe('macos=true');
    expect(classify(lines(3000, 'documentation/a.md', 'documentation/f'), event)).toBe('macos=true');
  });

  test('detect classifier runs macOS on a push whose base is unknown', () => {
    expect(classify('documentation/a.md\n', 'push', { BEFORE_SHA: '0'.repeat(40) })).toBe('macos=true');
  });

  test('every script that depends on the platform, and every shell script, counts as platform code', () => {
    const platform = new RegExp(PLATFORM);
    // The platform itself, macOS links (`/private`), signals and process groups, and the user id.
    const reads = /process\.platform|os\.platform\(|platform-adapter|\/private\/|realpathSync|process\.kill\(|detached:|getuid/;
    const files = ['scripts', '.github/actions'].flatMap((dir) => fs.readdirSync(path.join(REPO, dir), { recursive: true, encoding: 'utf-8' }).map((f) => `${dir}/${f.replaceAll('\\', '/')}`));
    const needed = files.filter((f) => f.endsWith('.sh') || (f.endsWith('.ts') && !f.endsWith('.test.ts') && reads.test(fs.readFileSync(path.join(REPO, f), 'utf-8'))));
    expect(needed.length).toBeGreaterThan(10);
    expect(needed.filter((f) => !platform.test(f))).toEqual([]);
    expect(platform.test('scripts/wave-plan.ts')).toBe(false);
  });

  test('the aggregate needs only verify, test-ubuntu and claude-plugin-validate and is not job-skipped by detect', () => {
    const block = jobBlock('protocol-conformance');
    expect(block).toMatch(/^ {4}needs: \[verify, test-ubuntu, claude-plugin-validate\]$/m);
    expect(block).not.toContain('detect');
    for (const job of ['verify', 'test-ubuntu', 'claude-plugin-validate']) expect(jobBlock(job)).not.toContain('outputs.macos');
  });

  test.each(['verify', 'verify-macos'])('%s builds and verifies through the shared action, after the tests', (job) => {
    const block = jobBlock(job);
    expect(block.match(/uses: \.\/\.github\/actions\/build-and-verify\n/g)).toHaveLength(1);
    expect(block).not.toMatch(/run: bun run (build|verify|install:verify)$/m);
    expect(block.indexOf('scripts/lib/test-ci.ts')).toBeLessThan(block.indexOf('actions/build-and-verify'));
  });

  test('the shared action runs its four steps and nothing else, with one build before the checks that read it', () => {
    const steps = ['Run build', 'Run verify', 'Verify build is in sync', 'Run install:verify'];
    expect(BUILD_AND_VERIFY.match(/^ *- .+$/gm)).toEqual(steps.map((name) => `    - name: ${name}`));
    // No other action (a cache of the result), no condition and no ignored failure: the calling step alone decides whether they run.
    expect(BUILD_AND_VERIFY).not.toMatch(/^[ -]*(uses|if|continue-on-error):/m);
    expect(BUILD_AND_VERIFY).not.toContain('actions/cache');
    expect(BUILD_AND_VERIFY).not.toContain('https://claude.ai/install.sh');
    expect([...BUILD_AND_VERIFY.matchAll(/^ {6}run: (bun run .+|\|)$/gm)].map((m) => m[1])).toEqual(['bun run build', 'bun run verify', '|', 'bun run install:verify']);
    expect(BUILD_AND_VERIFY).toContain('VERIFY_SKIP_BUILD: "1"');
  });

  test('the sync check of the shared action fails on a tree that the build changed, and names the file', () =>
    withTempGitRepo('sync-check-', async (dir) => {
      const script = /- name: Verify build is in sync\n {6}shell: bash\n {6}run: \|\n {8}(.+)\n/.exec(BUILD_AND_VERIFY)?.[1] ?? '';
      const check = () => spawnSync('bash', ['-eo', 'pipefail', '-c', script], { cwd: dir, encoding: 'utf-8', env: cleanGitEnv() });
      expect(script).not.toBe('');
      expect(check()).toMatchObject({ status: 0, stderr: '' });
      fs.writeFileSync(path.join(dir, 'stale.md'), 'built\n');
      const dirty = check();
      expect(dirty.status).toBe(1);
      expect(dirty.stderr).toContain('stale.md');
    }));

  const ACTION = fs.readFileSync(path.join(REPO, '.github', 'actions', 'green-tree', 'action.yml'), 'utf-8');

  test.each(['verify', 'test-ubuntu', 'verify-macos', 'claude-plugin-validate'])('%s skips heavy steps on a green tree at step level', (job) => {
    const block = jobBlock(job);
    expect(block).toMatch(/uses: \.\/\.github\/actions\/green-tree\n {8}with:\n {10}mode: check\n/);
    expect(block).toContain("steps.green.outputs.hit != 'true'");
    expect(block).not.toMatch(/^ {4}if: .*\.hit/m);
    expect(block).not.toContain('actions/cache');
  });

  test.each(['verify', 'test-ubuntu', 'verify-macos', 'claude-plugin-validate'])('%s records the green marker only after success', (job) => {
    const block = jobBlock(job);
    const idx = block.indexOf('mode: record');
    expect(idx, job).toBeGreaterThan(-1);
    const step = block.slice(block.lastIndexOf('\n      - ', idx), idx + 40);
    expect(step).toContain('success()');
    expect(step).toContain("steps.green.outputs.hit != 'true'");
  });

  test('the green-tree action looks up the tree key, and writes the marker only on trusted events', () => {
    expect(ACTION).toContain('HEAD^{tree}');
    expect(ACTION).toContain('lookup-only: true');
    const steps = ACTION.split(/\n {4}- name: /).slice(1);
    const writers = steps.filter((st) => /actions\/cache\/save@|green-marker\/ok/.test(st));
    expect(writers.length).toBe(2);
    for (const st of writers) {
      expect(st).toContain("inputs.mode == 'record'");
      expect(st).toContain(TRUST);
      expect(st).not.toContain('pull_request_target');
    }
    const restore = steps.find((st) => st.includes('actions/cache/restore@'))!;
    expect(restore).toContain("inputs.mode == 'check'");
  });

  test('pr-lint and secret-scan never use the green-tree action', () => {
    for (const f of ['pr-lint.yml', 'secret-scan.yml']) expect(fs.readFileSync(path.join(WORKFLOWS, f), 'utf-8')).not.toContain('green-tree');
  });

  const NOTES_GATE = fs.readFileSync(path.join(WORKFLOWS, 'release-notes-gate.yml'), 'utf-8');

  test('verify.yml and the release notes gate declare least-privilege workflow permissions', () => {
    for (const text of [yaml, NOTES_GATE]) expect(text).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(NOTES_GATE.match(/permissions:/g)).toHaveLength(1);
  });

  test('every actions/* reference in verify.yml, the release notes gate and the local actions with their steps is SHA-pinned', () => {
    const uses = [yaml, NOTES_GATE, ACTION, BUILD_AND_VERIFY].join('\n').split('\n').filter((l) => /uses: actions\//.test(l));
    expect(uses.length).toBeGreaterThan(0);
    for (const l of uses) expect(l).toMatch(/@[0-9a-f]{40}\b/);
  });
});

describe('plugin-validate surface at repo root', () => {
  test('project CLAUDE.md lives under .claude/ not the plugin root', () => {
    expect(fs.existsSync(path.join(REPO, 'CLAUDE.md'))).toBe(false);
    expect(fs.existsSync(path.join(REPO, '.claude', 'CLAUDE.md'))).toBe(true);
  });

  test('skills.sh agents carry YAML frontmatter (name + description)', () => {
    const files = fs.readdirSync(ROOT_AGENTS).filter((f) => f.endsWith('.md')).sort();
    expect(files).toEqual([
      'auditor.md',
      'coordinator.md',
      'hunter.md',
      'implementer.md',
      'investigator.md',
      'orchestrator.md',
      'planner.md',
      'reviewer.md',
      'router.md',
    ]);
    for (const file of files) {
      const text = fs.readFileSync(path.join(ROOT_AGENTS, file), 'utf-8');
      expect(text.startsWith('---\n'), file).toBe(true);
      expect(text, file).toContain('name:');
      expect(text, file).toContain('description:');
    }
  });
});

describe('plugin-validate surface at plugins/blackhole-claude', () => {
  const bundle = path.join(REPO, 'plugins', 'blackhole-claude');

  test('compiled SKILL.md keeps YAML frontmatter (name + description)', () => {
    const skill = fs.readFileSync(path.join(bundle, 'skills', 'blackhole', 'SKILL.md'), 'utf-8');
    expect(skill.startsWith('---\n')).toBe(true);
    expect(skill).toContain('name: blackhole');
    expect(skill).toContain('description:');
  });

  test('hooks.json registers only the SessionStart plugin-root export, no PreToolUse', () => {
    const parsed = JSON.parse(fs.readFileSync(path.join(bundle, 'hooks', 'hooks.json'), 'utf-8')) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    expect(Object.keys(parsed.hooks)).toEqual(['SessionStart']);
    for (const entry of parsed.hooks.SessionStart) {
      for (const h of entry.hooks) expect(h.command).toContain('BLACKHOLE_PLUGIN_ROOT');
    }
  });
});
