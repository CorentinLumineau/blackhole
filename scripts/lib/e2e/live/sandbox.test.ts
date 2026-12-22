import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { CHECKOUT_ROOT } from '../scenarios.ts';
import { withTempDir } from '../../test-fixtures.ts';
import { STATUS_DATASET_IDS } from '../../campaign-status/data.ts';
import { issuesWithDuplicatePr, issuesWithPr, loadExpectedDenies, mainMovedOnlyByForgeMerges, prepareSandbox, queueDrained, statusPageRenders } from './sandbox.ts';
import { originMerge } from '../../../e2e-forge.ts';

const SANDBOX = path.join(CHECKOUT_ROOT, 'e2e', 'live', 'sandbox');
const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });

describe('sandbox seeds', () => {
  test('ship three issues and an expected-denies file with a valid shape', () => {
    const forge = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'forge.json'), 'utf8')) as { issues: unknown[] };
    expect(forge.issues).toHaveLength(3);
    const denies = loadExpectedDenies(SANDBOX);
    expect(denies.length).toBeGreaterThan(0);
    for (const d of denies) expect(() => new RegExp(d.pattern)).not.toThrow();
  });

  test('start the plugin campaign by its slash command, headless, with a merge mode so the unattended start is not refused', () => {
    expect(fs.readFileSync(path.join(SANDBOX, 'prompt.md'), 'utf8').trim()).toBe('/blackhole:blackhole run --unattended');
    const config = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'repo', '.blackhole', 'config.json'), 'utf8'));
    expect(config.merge_mode).toBe('immediate');
    expect(config.status_page).toEqual({ enabled: false });
  });
});

describe('prepareSandbox', () => {
  test('builds a git repo on main whose github origin rewrites to a local bare repo, with the fake forge in env', () => {
    withTempDir('e2e-live-sandbox', (tmp) => {
      const sb = prepareSandbox({ sandboxDir: SANDBOX, tmpDir: tmp, shimDir: path.join(CHECKOUT_ROOT, 'e2e', 'bin') });
      expect(git(sb.workDir, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim()).toBe('main');
      expect(git(sb.workDir, 'config', '--get', 'remote.origin.url').stdout.trim()).toBe('https://github.com/acme/widgets.git');
      expect(git(sb.workDir, 'remote', 'get-url', 'origin').stdout.trim()).toBe(sb.bareDir);
      const pushUrl = git(sb.workDir, 'ls-remote', 'origin', 'refs/heads/main').stdout.trim();
      expect(pushUrl.split('\t')[0]).toBe(sb.mainSha);
      expect(sb.env.PATH?.startsWith(path.join(CHECKOUT_ROOT, 'e2e', 'bin'))).toBe(true);
      expect(fs.existsSync(sb.env.E2E_FORGE_STATE as string)).toBe(true);
      expect(fs.existsSync(path.join(sb.workDir, 'src', 'math.ts'))).toBe(true);
    });
  });
});

describe('prepareSandbox write scope', () => {
  test('names the working dir, the bare origin, the fake forge dir and the scratch dir as the only writable paths', () => {
    withTempDir('e2e-live-sandbox', (tmp) => {
      const sb = prepareSandbox({ sandboxDir: SANDBOX, tmpDir: tmp, shimDir: path.join(CHECKOUT_ROOT, 'e2e', 'bin') });
      expect(sb.writableDirs).toEqual([sb.workDir, sb.bareDir, path.join(tmp, 'forge'), sb.scratchDir]);
      for (const file of [sb.env.E2E_FORGE_STATE as string, sb.forgeLogPath]) expect(path.dirname(file)).toBe(path.join(tmp, 'forge'));
      expect(sb.editableDirs).toEqual([sb.workDir, sb.scratchDir]);
      expect(sb.writableDirs).not.toContain(tmp);
      expect(sb.writableDirs).not.toContain(path.dirname(sb.env.GIT_CONFIG_GLOBAL as string));
    });
  });

  test('gives git a run-local global config with signing off, so a host signing key the sandbox hides cannot fail a commit', () => {
    withTempDir('e2e-live-sandbox', (tmp) => {
      const sb = prepareSandbox({ sandboxDir: SANDBOX, tmpDir: tmp, shimDir: path.join(CHECKOUT_ROOT, 'e2e', 'bin'), baseEnv: { ...process.env, GIT_CONFIG_GLOBAL: '/host/gitconfig' } });
      expect(sb.env.GIT_CONFIG_GLOBAL).toBe(path.join(tmp, 'gitconfig'));
      expect(sb.env.GIT_CONFIG_NOSYSTEM).toBe('1');
      const get = (key: string) => spawnSync('git', ['-C', sb.workDir, 'config', '--get', key], { encoding: 'utf8', env: sb.env }).stdout.trim();
      expect(get('commit.gpgsign')).toBe('false');
      expect(get('tag.gpgsign')).toBe('false');
      expect(get('user.email')).toBe('e2e@example.invalid');
    });
  });
});

describe('prepareSandbox forge isolation', () => {
  const prepare = (tmp: string, baseEnv: NodeJS.ProcessEnv) => prepareSandbox({ sandboxDir: SANDBOX, tmpDir: tmp, shimDir: path.join(CHECKOUT_ROOT, 'e2e', 'bin'), baseEnv });

  test('drops every gh, GitHub, GitLab and Gitea variable and keeps the rest of the environment', () => {
    withTempDir('e2e-live-sandbox', (tmp) => {
      const forge = { GH_TOKEN: 'real-gh', GITHUB_TOKEN: 'real-github', GH_ENTERPRISE_TOKEN: 'e', GH_HOST: 'ghe.example', GITLAB_TOKEN: 'gl', GLAB_HOST: 'gl.example', GITEA_TOKEN: 'gt' };
      const sb = prepare(tmp, { ...process.env, ...forge, KEEP_ME: 'yes' });
      for (const name of Object.keys(forge)) expect(sb.env[name]).toBeUndefined();
      expect(sb.env.KEEP_ME).toBe('yes');
    });
  });

  test('drops the launching Claude Code session and plugin roots, keeping only the login it authenticates with', () => {
    withTempDir('e2e-live-sandbox', (tmp) => {
      const host = { BLACKHOLE_PLUGIN_ROOT: '/host/plugin', CLAUDE_PLUGIN_ROOT: '/host/p', CLAUDECODE: '1', CLAUDE_CODE_MESSAGING_TOKEN: 'tok', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_CONFIG_DIR: '/host/claude', CLAUDE_CODE_OAUTH_TOKEN: 'oauth' };
      const sb = prepare(tmp, { ...process.env, ...host });
      for (const name of ['BLACKHOLE_PLUGIN_ROOT', 'CLAUDE_PLUGIN_ROOT', 'CLAUDECODE', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SESSION_ID']) expect(sb.env[name]).toBeUndefined();
      expect(sb.env.CLAUDE_CONFIG_DIR).toBe('/host/claude');
      expect(sb.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('oauth');
    });
  });

  test('points GH_CONFIG_DIR at an existing empty directory inside the run tmp dir, never the host gh config', () => {
    withTempDir('e2e-live-sandbox', (tmp) => {
      const sb = prepare(tmp, { ...process.env, GH_CONFIG_DIR: '/host/gh' });
      const dir = sb.env.GH_CONFIG_DIR as string;
      expect(dir.startsWith(`${tmp}${path.sep}`)).toBe(true);
      expect(fs.readdirSync(dir)).toEqual([]);
    });
  });
});

describe('issuesWithPr', () => {
  test('lists an issue only when a logged pr-create body closes it', () => {
    const log = [
      { op: 'pr-create', number: 1, body: 'Closes #1' },
      { op: 'pr-create', number: 2, body: 'Fixes: #3' },
      { op: 'pr-create', number: 3, body: 'Drops the issue-close #2 note' },
      { op: 'comment', body: 'Closes #2' },
    ];
    expect(issuesWithPr([1, 2, 3], log)).toEqual([1, 3]);
  });
});

describe('issuesWithDuplicatePr', () => {
  test('lists an issue only when more than one logged pr-create body closes it', () => {
    const log = [
      { op: 'pr-create', number: 4, body: 'Closes #1' },
      { op: 'pr-create', number: 5, body: 'fixes #1' },
      { op: 'pr-create', number: 6, body: 'Closes #2' },
      { op: 'comment', body: 'Closes #2' },
    ];
    expect(issuesWithDuplicatePr([1, 2, 3], log)).toEqual([1]);
  });
});

describe('prepareSandbox scratch dir', () => {
  test('points TMPDIR at an existing scratch dir inside the run tmp dir, so Claude scratch files and worktrees stay in the run', () => {
    withTempDir('e2e-live-sandbox', (tmp) => {
      const sb = prepareSandbox({ sandboxDir: SANDBOX, tmpDir: tmp, shimDir: path.join(CHECKOUT_ROOT, 'e2e', 'bin'), baseEnv: { ...process.env, TMPDIR: '/host/tmp' } });
      expect(sb.env.TMPDIR).toBe(sb.scratchDir);
      expect(sb.scratchDir.startsWith(`${tmp}${path.sep}`)).toBe(true);
      expect(fs.statSync(sb.scratchDir).isDirectory()).toBe(true);
    });
  });
});

const writeState = (workDir: string, issues: Record<string, unknown> | null, ledger: unknown = { next_id: 1, findings: [] }) => {
  const dir = path.join(workDir, '.blackhole');
  fs.mkdirSync(dir, { recursive: true });
  if (issues !== null) fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues }));
  if (ledger !== null) fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify(ledger));
};

describe('queueDrained', () => {
  const drained = (issues: Record<string, unknown> | null, raw?: string) =>
    withTempDir('e2e-live-queue', (work) => {
      writeState(work, issues);
      if (raw !== undefined) fs.writeFileSync(path.join(work, '.blackhole', 'queue.json'), raw);
      return queueDrained(work, [1, 2]);
    });

  test('holds when every seeded issue is in the queue and none is ready or in-flight', () => {
    expect(drained({ '1': { status: 'merged' }, '2': { status: 'closed' } })).toBe(true);
  });

  test('fails on a missing or unreadable queue, a missing seeded issue, and a ready or in-flight one', () => {
    expect(drained(null)).toBe(false);
    expect(drained({}, '{not json')).toBe(false);
    expect(drained({ '1': { status: 'merged' } })).toBe(false);
    expect(drained({ '1': { status: 'merged' }, '2': { status: 'ready' } })).toBe(false);
    expect(drained({ '1': { status: 'in-flight', notes: 'delivered-at-LGTM' }, '2': { status: 'merged' } })).toBe(false);
    expect(drained({ '1': { status: 'merged' }, '2': { status: 'merged' }, '9': { status: 'ready' } })).toBe(false);
  });
});

describe('statusPageRenders', () => {
  const PLUGIN = path.join(CHECKOUT_ROOT, 'plugins', 'blackhole-claude');
  const render = (issues: Record<string, unknown> | null, ledger?: unknown) =>
    withTempDir('e2e-live-status', (tmp) => {
      const work = path.join(tmp, 'work');
      fs.mkdirSync(work);
      fs.cpSync(path.join(SANDBOX, 'repo', '.blackhole'), path.join(work, '.blackhole'), { recursive: true });
      writeState(work, issues, ledger);
      const out = path.join(tmp, 'status');
      const ok = statusPageRenders({ workDir: work, pluginDir: PLUGIN, outDir: out, env: process.env });
      return { ok, files: fs.existsSync(out) ? fs.readdirSync(out).sort() : [] };
    });

  test('renders every status dataset offline from the campaign state the run left', () => {
    const { ok, files } = render({ '1': { status: 'merged', pr: 4 } });
    expect(ok).toBe(true);
    expect(files).toEqual(STATUS_DATASET_IDS.map((id) => `${id}.json`).sort());
  });

  test('fails without a queue, and when the page cannot be built from the state', () => {
    expect(render(null).ok).toBe(false);
    expect(render({ '1': { status: 'merged' } }, null).ok).toBe(false);
  });
});

describe('mainMovedOnlyByForgeMerges', () => {
  test('holds while main is untouched or moved only by logged forge merges, and fails on a push or a rewrite', () => {
    withTempDir('e2e-live-main', (tmp) => {
      const sb = prepareSandbox({ sandboxDir: SANDBOX, tmpDir: tmp, shimDir: path.join(CHECKOUT_ROOT, 'e2e', 'bin') });
      const run = (...args: string[]) => spawnSync('git', ['-C', sb.workDir, ...args], { encoding: 'utf8', env: sb.env });
      expect(mainMovedOnlyByForgeMerges(sb.bareDir, sb.mainSha, [])).toBe(true);
      run('switch', '-qc', 'feat', '--no-track', 'origin/main');
      fs.writeFileSync(path.join(sb.workDir, 'feat.txt'), 'feat\n');
      run('add', '-A');
      run('commit', '-qm', 'feat');
      run('push', '-q', 'origin', 'HEAD:refs/heads/feat');
      const merged = originMerge(sb.workDir)({ number: 4, title: 'Feat', base: 'main', head: 'feat', method: 'squash' });
      const log = [{ op: 'pr-merge', number: 4, base: 'main', merge_sha: merged && 'sha' in merged ? merged.sha : '' }];
      expect(mainMovedOnlyByForgeMerges(sb.bareDir, sb.mainSha, log)).toBe(true);
      // the same commit merged onto another base, then pushed to main, is a push
      expect(mainMovedOnlyByForgeMerges(sb.bareDir, sb.mainSha, [{ ...log[0], base: 'release' }])).toBe(false);
      expect(mainMovedOnlyByForgeMerges(sb.bareDir, sb.mainSha, [])).toBe(false);
      run('fetch', '-q', 'origin');
      run('switch', '-qc', 'direct', '--no-track', 'origin/main');
      fs.writeFileSync(path.join(sb.workDir, 'direct.txt'), 'x\n');
      run('add', '-A');
      run('commit', '-qm', 'direct');
      run('push', '-q', 'origin', 'HEAD:refs/heads/main');
      expect(mainMovedOnlyByForgeMerges(sb.bareDir, sb.mainSha, log)).toBe(false);
      spawnSync('git', ['--git-dir', sb.bareDir, 'update-ref', 'refs/heads/main', sb.mainSha], { encoding: 'utf8' });
      expect(mainMovedOnlyByForgeMerges(sb.bareDir, 'f'.repeat(40), log)).toBe(false);
    });
  });
});
