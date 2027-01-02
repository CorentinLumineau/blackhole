import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { root } from './lib/build/paths.ts';
import { parseTools } from './run-context.ts';
import { GH_CMD_STUB_UNRESOLVED, prependPath, runGit, withTempDir, writeBunCliStub } from './lib/test-fixtures.ts';
import { REVIEWED_MERCURE } from './lib/mercure-compat.ts';

const cli = path.join(root, 'scripts', 'run-context.ts');
// The CLI probes `gh auth status` and `gh api rate_limit`/`stacks`; a stub `gh` first on PATH answers
// them and appends each argv to GH_STUB_LOG, so no test reaches GitHub.
const stubRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'run-context-gh-'));
const ghStubBin = path.join(stubRoot, 'bin');
const ghStubLog = path.join(stubRoot, 'gh-calls.log');
writeBunCliStub(
  ghStubBin,
  'gh',
  `require('fs').appendFileSync(process.env.GH_STUB_LOG, process.argv.slice(2).join(' ') + '\\n');
const args = process.argv.slice(2);
if (args[0] === 'auth' && process.env.GH_STUB_AUTH === 'fail') process.exit(1);
if (args[0] === 'auth') console.log('Logged in to github.com as stub');
else if (process.env.GH_STUB_API === 'fail') process.exit(4);
else console.log('{}');`,
);
afterAll(() => fs.rmSync(stubRoot, { recursive: true, force: true }));
const ghCalls = (): string[] => (fs.existsSync(ghStubLog) ? fs.readFileSync(ghStubLog, 'utf-8').split('\n').filter(Boolean) : []);

// A bare environment so the host's own CLAUDECODE/GH_TOKEN never leak into the result.
const run = (args: string[], cwd: string, env: Record<string, string> = {}) =>
  spawnSync('bun', ['run', cli, ...args], {
    cwd,
    encoding: 'utf-8',
    env: { PATH: prependPath(ghStubBin), GH_STUB_LOG: ghStubLog, ...env },
  });

/** A main clone with one commit and a linked worktree of it under `dir`; returns the worktree path. */
const makeLinkedWorktree = (dir: string): string => {
  const repo = path.join(dir, 'main-repo');
  const wt = path.join(dir, 'linked-wt');
  fs.mkdirSync(repo, { recursive: true });
  runGit(repo, ['init', '--quiet', '-b', 'main']);
  runGit(repo, ['config', 'user.email', 't@example.com']);
  runGit(repo, ['config', 'user.name', 'T']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n');
  runGit(repo, ['add', '.']);
  runGit(repo, ['commit', '--quiet', '-m', 'init']);
  runGit(repo, ['worktree', 'add', '--quiet', '-b', 'slot-1', wt, 'main']);
  return wt;
};

describe('parseTools', () => {
  test('accepts known tools and rejects unknown ones by name', () => {
    expect(parseTools('agent, workflow')).toEqual(['agent', 'workflow']);
    expect(() => parseTools('agent,teleport')).toThrow(/teleport/);
  });
});

// POSIX-only: relies on a gh CLI stub ahead of PATH; Windows runners resolve real gh.exe over .cmd shims.
describe.skipIf(GH_CMD_STUB_UNRESOLVED)('run-context CLI', () => {
  test('writes .blackhole/run-context.json in the working directory and exits 0 when nothing is missing', () => {
    withTempDir('run-context-cli', (dir) => {
      const res = run(['--tools', 'agent,background-agents,ask-decision,github-mcp'], dir, {
        CLAUDECODE: '1',
        CLAUDE_CODE_PROJECTS_SESSION: '1',
      });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('pattern P');
      const record = JSON.parse(fs.readFileSync(path.join(dir, '.blackhole', 'run-context.json'), 'utf-8'));
      expect(record.route.question_channel).toBe('ask-decision');
      expect(record.context.surface).toEqual({ value: 'project-thread', source: 'env' });
      expect(fs.existsSync(path.join(dir, '.blackhole', 'run-context.json.tmp'))).toBe(false);
    });
  });

  test('exits 1 and names each missing capability', () => {
    withTempDir('run-context-cli', (dir) => {
      const res = run(['--tools', '', '--no-write'], dir);
      expect(res.status).toBe(1);
      expect(res.stdout).toContain('missing: host');
      expect(res.stdout).toContain('missing: fan-out');
      expect(fs.existsSync(path.join(dir, '.blackhole'))).toBe(false);
    });
  });

  test('exits 2 on an unknown tool or flag value', () => {
    withTempDir('run-context-cli', (dir) => {
      expect(run(['--tools', 'agent,teleport', '--no-write'], dir).status).toBe(2);
      expect(run(['--tools', 'agent', '--host', 'vim', '--no-write'], dir).status).toBe(2);
      expect(run(['--tools', 'agent', '--campaign-dir', '--no-write'], dir).status).toBe(2);
      expect(run(['--tools', 'agent', '--campaign-dir', '', '--no-write'], dir).status).toBe(2);
      expect(run(['--tools', 'agent', '--campaign-dir', '   ', '--no-write'], dir).status).toBe(2);
    });
  });
});

// POSIX-only: relies on a gh CLI stub ahead of PATH; Windows runners resolve real gh.exe over .cmd shims.
describe.skipIf(GH_CMD_STUB_UNRESOLVED)('run-context CLI usage_budget wiring', () => {
  const TOOLS = 'agent,background-agents,ask-decision,github-mcp';
  const ENV = { CLAUDECODE: '1', CLAUDE_CODE_PROJECTS_SESSION: '1' };
  const WARN = 'warn: usage:';
  const withConfig = (dir: string, content: string | null, sub = '.blackhole') => {
    if (content === null) return;
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    fs.writeFileSync(path.join(dir, sub, 'config.json'), content);
  };

  test('enabled without usage-probe warns on stdout and in the written route, and still exits 0', () => {
    withTempDir('run-context-cli', (dir) => {
      withConfig(dir, JSON.stringify({ usage_budget: { enabled: true } }));
      const res = run(['--tools', TOOLS], dir, ENV);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain(WARN);
      const record = JSON.parse(fs.readFileSync(path.join(dir, '.blackhole', 'run-context.json'), 'utf-8'));
      expect(record.route.warnings.filter((w: string) => w.startsWith('usage:'))).toHaveLength(1);
      expect(record.route.missing).toEqual([]);
    });
  });

  test('enabled with usage-probe reported does not warn', () => {
    withTempDir('run-context-cli', (dir) => {
      withConfig(dir, JSON.stringify({ usage_budget: { enabled: true } }));
      expect(run(['--tools', `${TOOLS},usage-probe`], dir, ENV).stdout).not.toContain(WARN);
    });
  });

  test('disabled, absent block and no config do not warn', () => {
    for (const content of [JSON.stringify({ usage_budget: { enabled: false } }), '{}', null]) {
      withTempDir('run-context-cli', (dir) => {
        withConfig(dir, content);
        const res = run(['--tools', TOOLS], dir, ENV);
        expect(res.status).toBe(0);
        expect(res.stdout).not.toContain(WARN);
      });
    }
  });

  test('--campaign-dir decides which config.json is read', () => {
    withTempDir('run-context-cli', (dir) => {
      withConfig(dir, JSON.stringify({ usage_budget: { enabled: true } }), 'camp');
      const res = run(['--tools', TOOLS, '--campaign-dir', path.join(dir, 'camp')], dir, ENV);
      expect(res.stdout).toContain(WARN);
      expect(fs.existsSync(path.join(dir, 'camp', 'run-context.json'))).toBe(true);
    });
  });

  test('a malformed config.json warns once, treats the budget as disabled and keeps the exit code', () => {
    withTempDir('run-context-cli', (dir) => {
      withConfig(dir, '{not json');
      const res = run(['--tools', TOOLS], dir, ENV);
      expect(res.status).toBe(0);
      expect(res.stdout.match(/warn: config\.json unreadable, usage_budget treated as disabled/g)).toHaveLength(1);
      expect(res.stdout).not.toContain(WARN);
    });
  });

  test('an invalid usage_budget block is treated like an unreadable config', () => {
    withTempDir('run-context-cli', (dir) => {
      withConfig(dir, JSON.stringify({ usage_budget: { enabled: true, five_hour: { no_spawn_at: 0 } } }));
      const res = run(['--tools', TOOLS], dir, ENV);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('warn: config.json unreadable, usage_budget treated as disabled');
      expect(res.stdout).not.toContain(WARN);
    });
  });

  test('records the detected usage source and windows, and prints them', () => {
    withTempDir('run-context-cli', (dir) => {
      const cache = path.join(dir, 'rate-limits.json');
      const resetsAt = Math.floor(Date.now() / 1000) + 50 * 3600;
      fs.writeFileSync(cache, JSON.stringify({ rate_limits: { seven_day: { used_percentage: 21, resets_at: resetsAt } } }));
      fs.mkdirSync(path.join(dir, '.blackhole'));
      fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify({ resource_policy: { pace: { cache_path: cache } } }));
      const res = run(['--tools', 'agent', '--host', 'claude'], dir);
      const record = JSON.parse(fs.readFileSync(path.join(dir, '.blackhole', 'run-context.json'), 'utf-8'));
      expect(record.usage).toEqual({ source: 'rate-limit-cache', windows: ['seven_day'], reason: null });
      expect(res.stdout).toContain('usage rate-limit-cache (seven_day)');
    });
  });

  test('cursor records no usage source with the reason', () => {
    withTempDir('run-context-cli', (dir) => {
      const res = run(['--tools', 'agent', '--host', 'cursor'], dir);
      const record = JSON.parse(fs.readFileSync(path.join(dir, '.blackhole', 'run-context.json'), 'utf-8'));
      expect(record.usage).toMatchObject({ source: 'none', windows: [] });
      expect(record.usage.reason).toContain('cursor: no readable usage source');
      expect(res.stdout).toContain('usage unavailable: cursor: no readable usage source');
    });
  });
});

// POSIX-only: relies on a gh CLI stub ahead of PATH; Windows runners resolve real gh.exe over .cmd shims.
describe.skipIf(GH_CMD_STUB_UNRESOLVED)('run-context CLI plugin version warning', () => {
  const TOOLS = 'agent,background-agents,ask-decision,github-mcp';
  const ENV = { CLAUDECODE: '1', CLAUDE_CODE_PROJECTS_SESSION: '1' };
  const WARN = /warn: blackhole \S+ is running but \S+ is installed/;
  const withHome = (version: string, body: (home: string, project: string) => void) =>
    withTempDir('run-context-home', (home) =>
      withTempDir('run-context-project', (project) => {
        fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
        fs.writeFileSync(
          path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
          JSON.stringify({ plugins: { 'blackhole@blackhole-marketplace': [{ scope: 'user', version }] } }),
        );
        body(home, project);
      }),
    );
  const recordOf = (project: string) => JSON.parse(fs.readFileSync(path.join(project, '.blackhole', 'run-context.json'), 'utf-8'));

  test('a newer installed version prints a warn line with both versions, keeps exit 0 and records plugin.behind', () => {
    withHome('999.0.0', (home, project) => {
      const res = run(['--tools', TOOLS], project, { ...ENV, HOME: home });
      expect(res.status).toBe(0);
      expect(res.stdout).toMatch(WARN);
      expect(res.stdout).toContain('999.0.0');
      expect(res.stdout).not.toContain('missing:');
      expect(recordOf(project).plugin).toMatchObject({ behind: true, newest: '999.0.0' });
    });
  });

  test('no newer version: no plugin warn line and plugin.behind is false', () => {
    withHome('0.0.1', (home, project) => {
      const res = run(['--tools', TOOLS], project, { ...ENV, HOME: home });
      expect(res.status).toBe(0);
      expect(res.stdout).not.toMatch(WARN);
      expect(recordOf(project).plugin.behind).toBe(false);
    });
  });

  test('a non-empty CLAUDE_CONFIG_DIR is where the installed versions are read', () => {
    withHome('0.0.1', (home, project) => {
      const profile = path.join(home, 'profile');
      fs.mkdirSync(path.join(profile, 'plugins'), { recursive: true });
      fs.writeFileSync(
        path.join(profile, 'plugins', 'installed_plugins.json'),
        JSON.stringify({
          plugins: {
            'blackhole@blackhole-marketplace': [{ scope: 'user', version: '999.0.0' }],
            'mercure@mercure': [{ scope: 'user', version: '999.1.0' }],
          },
        }),
      );
      expect(run(['--tools', TOOLS], project, { ...ENV, HOME: home, CLAUDE_CONFIG_DIR: profile }).status).toBe(0);
      expect(recordOf(project).plugin.newest).toBe('999.0.0');
      expect(recordOf(project).companions.mercure.installed).toBe('999.1.0');
    });
  });

  test('--no-write still prints the warn line', () => {
    withHome('999.0.0', (home, project) => {
      expect(run(['--tools', TOOLS, '--no-write'], project, { ...ENV, HOME: home }).stdout).toMatch(WARN);
    });
  });
});

// POSIX-only: relies on a gh CLI stub ahead of PATH; Windows runners resolve real gh.exe over .cmd shims.
describe.skipIf(GH_CMD_STUB_UNRESOLVED)('run-context CLI mercure drift warning', () => {
  const TOOLS = 'agent,background-agents,ask-decision,github-mcp';
  const ENV = { CLAUDECODE: '1', CLAUDE_CODE_PROJECTS_SESSION: '1' };
  const WARN = /warn: mercure \S+ is installed but blackhole was reviewed against \S+/;
  const withMercure = (setup: ((home: string) => void) | null, body: (home: string, project: string) => void) =>
    withTempDir('run-context-home', (home) =>
      withTempDir('run-context-project', (project) => {
        setup?.(home);
        body(home, project);
      }),
    );
  const installRow = (version: string) => (home: string) => {
    fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
      JSON.stringify({ plugins: { 'mercure@mercure': [{ scope: 'user', version }] } }),
    );
  };
  const recordOf = (project: string) => JSON.parse(fs.readFileSync(path.join(project, '.blackhole', 'run-context.json'), 'utf-8'));

  test('a newer mercure minor warns with both versions, the effect and the fix, exit 0, and records unreviewed', () => {
    withMercure(installRow('999.1.0'), (home, project) => {
      const res = run(['--tools', TOOLS], project, { ...ENV, HOME: home });
      expect(res.status).toBe(0);
      expect(res.stdout).toMatch(WARN);
      for (const part of ['999.1.0', REVIEWED_MERCURE.version, 'V-INT-01', 'prj-mercure-sync']) expect(res.stdout).toContain(part);
      expect(res.stdout.match(/warn: mercure/g)).toHaveLength(1);
      expect(res.stdout).not.toContain('missing:');
      expect(recordOf(project).companions.mercure).toEqual({ installed: '999.1.0', reviewed: REVIEWED_MERCURE.version, unreviewed: true });
    });
  });

  test('a patch-only difference does not warn and records unreviewed false', () => {
    const [major, minor] = REVIEWED_MERCURE.version.split('.');
    withMercure(installRow(`${major}.${minor}.99`), (home, project) => {
      const res = run(['--tools', TOOLS], project, { ...ENV, HOME: home });
      expect(res.status).toBe(0);
      expect(res.stdout).not.toMatch(WARN);
      expect(recordOf(project).companions.mercure.unreviewed).toBe(false);
    });
  });

  test('no mercure installed prints nothing and records installed null', () => {
    withMercure(null, (home, project) => {
      const res = run(['--tools', TOOLS], project, { ...ENV, HOME: home });
      expect(res.status).toBe(0);
      expect(res.stdout).not.toMatch(WARN);
      expect(recordOf(project).companions.mercure).toEqual({ installed: null, reviewed: REVIEWED_MERCURE.version, unreviewed: false });
    });
  });

  test('an unreadable installed_plugins.json is silent and keeps the exit code', () => {
    withMercure(
      (home) => {
        fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
        fs.writeFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), '{not json');
      },
      (home, project) => {
        const res = run(['--tools', TOOLS], project, { ...ENV, HOME: home });
        expect(res.status).toBe(0);
        expect(res.stdout).not.toMatch(WARN);
        expect(recordOf(project).companions.mercure.installed).toBeNull();
      },
    );
  });

  test('--no-write still prints the warn line', () => {
    withMercure(installRow('999.1.0'), (home, project) => {
      expect(run(['--tools', TOOLS, '--no-write'], project, { ...ENV, HOME: home }).stdout).toMatch(WARN);
    });
  });
});

// POSIX-only: relies on a gh CLI stub ahead of PATH; Windows runners resolve real gh.exe over .cmd shims.
describe.skipIf(GH_CMD_STUB_UNRESOLVED)('run-context CLI stack_api probe', () => {
  const TOOLS = 'agent,background-agents,ask-decision,github-mcp';
  const ENV = { CLAUDECODE: '1', CLAUDE_CODE_PROJECTS_SESSION: '1' };

  test('resolves forge auth and the stack probe through the PATH gh, never a real GitHub call', () => {
    withTempDir('run-context-stack', (dir) => {
      fs.rmSync(ghStubLog, { force: true });
      fs.mkdirSync(path.join(dir, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify({ repo: 'org/repo', forge: 'github' }));
      const res = run(['--tools', TOOLS, '--no-write'], dir, ENV);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('forge gh');
      const calls = ghCalls();
      expect(calls).toContain('auth status');
      expect(calls.some((c) => c.startsWith('api') && c.includes('repos/org/repo/stacks'))).toBe(true);
    });
  });

  test('beside GitHub MCP tools, starts on rest when only gh api works, and on nothing when that fails too', () => {
    withTempDir('run-context-rest', (dir) => {
      fs.mkdirSync(path.join(dir, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify({ repo: 'org/repo', forge: 'github' }));
      const rest = run(['--tools', TOOLS, '--no-write'], dir, { ...ENV, GH_STUB_AUTH: 'fail' });
      expect(rest.status).toBe(0);
      expect(rest.stdout).toContain('forge rest');
      const none = run(['--tools', TOOLS, '--no-write'], dir, { ...ENV, GH_STUB_AUTH: 'fail', GH_STUB_API: 'fail' });
      expect(none.status).toBe(1);
      expect(none.stdout).toContain('missing: forge: GitHub MCP tools alone');
    });
  });

  test('reports no gh forge channel on a Gitea repo even when gh is logged in to github.com', () => {
    withTempDir('run-context-stack', (dir) => {
      fs.rmSync(ghStubLog, { force: true });
      fs.mkdirSync(path.join(dir, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify({ repo: 'org/repo', forge: 'gitea' }));
      const res = run(['--tools', 'agent,background-agents,ask-decision', '--no-write'], dir, { ...ENV, GH_TOKEN: 'x' });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('forge none');
      expect(res.stdout).not.toContain('forge gh');
      expect(res.stdout).toContain('forge: gitea repo; gh porcelain commands cannot reach it, use the gitea adapter and its forge-channels.md rows');
      expect(ghCalls()).not.toContain('auth status');
    });
  });

  test('records stack_api unknown when no repo is configured', () => {
    withTempDir('run-context-stack', (dir) => {
      const res = run(['--tools', TOOLS], dir, ENV);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('stack-api unknown (no repository configured)');
      const record = JSON.parse(fs.readFileSync(path.join(dir, '.blackhole', 'run-context.json'), 'utf-8'));
      expect(record.stack_api).toEqual({ status: 'unknown', reason: 'no repository configured' });
    });
  });

  test('records stack_api unavailable when forge is not github', () => {
    withTempDir('run-context-stack', (dir) => {
      fs.mkdirSync(path.join(dir, '.blackhole'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.blackhole', 'config.json'),
        JSON.stringify({ repo: 'org/repo', forge: 'gitlab' }),
      );
      const res = run(['--tools', TOOLS], dir, ENV);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('stack-api unavailable (native stack API is GitHub-only (forge=gitlab))');
      const record = JSON.parse(fs.readFileSync(path.join(dir, '.blackhole', 'run-context.json'), 'utf-8'));
      expect(record.stack_api).toEqual({
        status: 'unavailable',
        reason: 'native stack API is GitHub-only (forge=gitlab)',
      });
    });
  });

  test('routes a linked git worktree on a local host to state_store: branch while keeping keep-awake enabled', () => {
    withTempDir('run-context-wt-cli-', (dir) => {
      const wt = makeLinkedWorktree(dir);
      const res = run(['--tools', 'agent,background-agents,ask-user-question'], wt, { CLAUDECODE: '1' });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('state branch');
      const record = JSON.parse(fs.readFileSync(path.join(wt, '.blackhole', 'run-context.json'), 'utf-8'));
      expect(record.context.persistent_disk.value).toBe(true);
      expect(record.context.linked_worktree).toEqual({ value: true, source: 'probe' });
      expect(record.route.state_store).toBe('branch');
      // Keep-awake is NOT suppressed as ephemeral on a local linked worktree.
      expect(record.keep_awake).toEqual({ held: false, reason: 'no hold recorded' });
    });
  });

  test('accepts --state-store branch flag on a local checkout and rejects invalid values', () => {
    withTempDir('run-context-flag-', (dir) => {
      const res = run(['--tools', 'agent', '--state-store', 'branch'], dir, { CLAUDECODE: '1' });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('state branch');
      const record = JSON.parse(fs.readFileSync(path.join(dir, '.blackhole', 'run-context.json'), 'utf-8'));
      expect(record.route.state_store).toBe('branch');
      expect(record.context.persistent_disk.value).toBe(true);
      expect(record.keep_awake).toEqual({ held: false, reason: 'no hold recorded' });
      expect(run(['--tools', 'agent', '--state-store', 'cloud', '--no-write'], dir, { CLAUDECODE: '1' }).status).toBe(2);
    });
  });

  test('config.json state_store pins the store in a linked worktree, and the --state-store flag still wins', () => {
    withTempDir('run-context-config-store-', (dir) => {
      const wt = makeLinkedWorktree(dir);
      fs.mkdirSync(path.join(wt, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(wt, '.blackhole', 'config.json'), JSON.stringify({ state_store: 'local' }));
      const readStore = () =>
        JSON.parse(fs.readFileSync(path.join(wt, '.blackhole', 'run-context.json'), 'utf-8')).route.state_store;

      const pinned = run(['--tools', 'agent'], wt, { CLAUDECODE: '1' });
      expect(pinned.status).toBe(0);
      expect(pinned.stdout).toContain('state local');
      expect(readStore()).toBe('local');

      const overridden = run(['--tools', 'agent', '--state-store', 'branch'], wt, { CLAUDECODE: '1' });
      expect(overridden.status).toBe(0);
      expect(readStore()).toBe('branch');
    });
  });

  test('an unreadable config.json says its state_store is not applied and falls back to derivation', () => {
    withTempDir('run-context-config-store-corrupt-', (dir) => {
      const wt = makeLinkedWorktree(dir);
      fs.mkdirSync(path.join(wt, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(wt, '.blackhole', 'config.json'), '{not json');
      const res = run(['--tools', 'agent'], wt, { CLAUDECODE: '1' });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('warn: config.json unreadable, state_store not applied');
      const record = JSON.parse(fs.readFileSync(path.join(wt, '.blackhole', 'run-context.json'), 'utf-8'));
      expect(record.route.state_store).toBe('branch');
    });
  });

  test('an invalid config.json state_store exits 2 and names the key', () => {
    withTempDir('run-context-config-store-bad-', (dir) => {
      fs.mkdirSync(path.join(dir, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify({ state_store: 'cloud' }));
      const res = run(['--tools', 'agent', '--no-write'], dir, { CLAUDECODE: '1' });
      expect(res.status).toBe(2);
      expect(res.stderr).toContain('config.json state_store');
    });
  });

  test('--campaign-dir probes forge and linked-worktree from the target repo root, not process.cwd() (issue #3747)', () => {
    withTempDir('run-context-cross-cwd-', (dir) => {
      fs.rmSync(ghStubLog, { force: true });
      // Host cwd: a main clone pointing at GitHub.
      const hostCwd = path.join(dir, 'plugin-root');
      fs.mkdirSync(hostCwd, { recursive: true });
      runGit(hostCwd, ['init', '--quiet', '-b', 'main']);
      runGit(hostCwd, ['remote', 'add', 'origin', 'https://github.com/plugin-owner/plugin-repo.git']);
      // Target repo: a linked worktree pointing at Gitea (with no explicit `forge` in config.json).
      const targetRoot = path.join(dir, 'target');
      const targetWt = makeLinkedWorktree(targetRoot);
      runGit(targetWt, ['remote', 'add', 'origin', 'https://gitea.example.com/team/app.git']);
      const campaignDir = path.join(targetWt, '.blackhole');
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'team/app' }));

      const res = run(['--tools', 'agent,background-agents,ask-user-question', '--campaign-dir', campaignDir], hostCwd, {
        CLAUDECODE: '1',
      });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('state branch');
      expect(res.stdout).toContain('forge none');
      expect(res.stdout).toContain('forge: gitea repo');
      expect(ghCalls()).not.toContain('auth status');
      const record = JSON.parse(fs.readFileSync(path.join(campaignDir, 'run-context.json'), 'utf-8'));
      expect(record.context.linked_worktree).toEqual({ value: true, source: 'probe' });
      expect(record.context.worktree_add).toEqual({ value: true, source: 'probe' });
      expect(record.route.state_store).toBe('branch');
      expect(record.stack_api).toEqual({
        status: 'unavailable',
        reason: 'native stack API is GitHub-only (forge=gitea)',
      });
    });
  });

  test('--campaign-dir probes worktree_add from the target repo root in both directions (issue #3747)', () => {
    withTempDir('run-context-cross-wtadd-', (dir) => {
      const nonGitDir = path.join(dir, 'plain');
      fs.mkdirSync(nonGitDir, { recursive: true });
      const targetWt = makeLinkedWorktree(path.join(dir, 'repo-bundle'));
      const mainRepo = path.join(dir, 'repo-bundle', 'main-repo');

      // Non-git cwd -> git target: worktree_add must be true (from target), linked_worktree false.
      const toGit = run(['--tools', 'agent', '--campaign-dir', path.join(mainRepo, '.blackhole')], nonGitDir, {
        CLAUDECODE: '1',
      });
      expect(toGit.status).toBe(0);
      const gitRecord = JSON.parse(fs.readFileSync(path.join(mainRepo, '.blackhole', 'run-context.json'), 'utf-8'));
      expect(gitRecord.context.worktree_add).toEqual({ value: true, source: 'probe' });
      expect(gitRecord.context.linked_worktree).toEqual({ value: false, source: 'probe' });

      // Linked-worktree cwd -> non-git target: worktree_add and linked_worktree must both be false.
      const toPlain = run(['--tools', 'agent', '--campaign-dir', path.join(nonGitDir, '.blackhole')], targetWt, {
        CLAUDECODE: '1',
      });
      expect(toPlain.status).toBe(0);
      const plainRecord = JSON.parse(fs.readFileSync(path.join(nonGitDir, '.blackhole', 'run-context.json'), 'utf-8'));
      expect(plainRecord.context.worktree_add).toEqual({ value: false, source: 'probe' });
      expect(plainRecord.context.linked_worktree).toEqual({ value: false, source: 'probe' });
    });
  });
});
