import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { root } from './build/paths.ts';
import {
  capWorkersByRoute,
  detectHost,
  detectLinkedWorktree,
  detectRunContext,
  detectWorktreeAdd,
  readRecordedWorkerCap,
  routeRunContext,
  workerCapOf,
  type AgentTool,
  type Overrides,
} from './run-context.ts';
import { IS_WINDOWS, runGit, withTempDir } from './test-fixtures.ts';

type Fixture = {
  description: string;
  env: Record<string, string>;
  probes: { ghAuthenticated: boolean };
  tools: AgentTool[];
  overrides?: Overrides;
  expected: ReturnType<typeof routeRunContext>;
};

const fixturesDir = path.join(root, 'fixtures', 'run-context');
const fixtures = fs.readdirSync(fixturesDir).filter((f) => f.endsWith('.json')).sort();

describe('routeRunContext — one fixture per run type (ADR-046)', () => {
  test('covers every run type the routing table names', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(7);
  });

  for (const file of fixtures) {
    const fixture = JSON.parse(fs.readFileSync(path.join(fixturesDir, file), 'utf-8')) as Fixture;
    test(`${file}: ${fixture.description}`, () => {
      const context = detectRunContext(fixture.env, fixture.probes, fixture.tools, fixture.overrides);
      expect(routeRunContext(context)).toEqual(fixture.expected);
    });
  }
});

describe('detectRunContext', () => {
  test('records where each fact came from', () => {
    const ctx = detectRunContext({ CLAUDECODE: '1', CLAUDE_CODE_PROJECTS_SESSION: '1' }, { ghAuthenticated: true }, ['agent']);
    expect(ctx.host).toEqual({ value: 'claude', source: 'env' });
    expect(ctx.surface).toEqual({ value: 'project-thread', source: 'env' });
    expect(ctx.persistent_disk).toEqual({ value: false, source: 'derived' });
    expect(ctx.fan_out).toEqual({ value: 'agent', source: 'agent' });
  });

  test('agent overrides win over detection and are marked as agent-sourced', () => {
    const ctx = detectRunContext({ CLAUDECODE: '1' }, { ghAuthenticated: false }, [], {
      surface: 'cloud',
      persistentDisk: true,
    });
    expect(ctx.surface).toEqual({ value: 'cloud', source: 'agent' });
    expect(ctx.persistent_disk).toEqual({ value: true, source: 'agent' });
  });

  test('prefers gh, then a token, then MCP for the forge channel', () => {
    const all = detectRunContext({ CLAUDECODE: '1', GH_TOKEN: 't' }, { ghAuthenticated: true }, ['agent', 'github-mcp']);
    expect(all.forge_channels.value).toEqual(['gh', 'rest', 'mcp']);
    expect(routeRunContext(all).forge_channel).toBe('gh');
  });

  test('GitHub MCP tools alone do not start a campaign, and the reason is named', () => {
    const route = routeRunContext(detectRunContext({ CLAUDECODE: '1' }, { ghAuthenticated: false }, ['agent', 'github-mcp']));
    expect(route.forge_channel).toBe('mcp');
    expect(route.missing).toEqual([
      'forge: GitHub MCP tools alone; the sync, the claim and the issue read are scripts and cannot use them, so give the session an authenticated gh or a GitHub token',
    ]);
    expect(route.warnings.filter((w) => w.startsWith('forge:'))).toEqual([]);
  });

  test.each([
    ['gh', {}, true, []],
    ['rest', { GH_TOKEN: 't' }, false, ['forge: gh porcelain commands are unavailable; run each forge step through its rest row in forge-channels.md']],
  ] as const)('GitHub MCP tools beside %s leave nothing missing', (channel, env, ghAuthenticated, warnings) => {
    const route = routeRunContext(detectRunContext({ CLAUDECODE: '1', ...env }, { ghAuthenticated }, ['agent', 'github-mcp']));
    expect(route.forge_channel).toBe(channel);
    expect(route.missing).toEqual([]);
    expect(route.warnings.filter((w) => w.startsWith('forge:'))).toEqual([...warnings]);
  });
});

describe('routeRunContext nonGithubForge', () => {
  const noChannel = () => detectRunContext({ CLAUDECODE: '1' }, { ghAuthenticated: false }, ['agent']);

  test('turns the no-channel case into a warning naming the adapter instead of a missing entry', () => {
    const routed = routeRunContext(noChannel(), { nonGithubForge: 'gitea' });
    expect(routed.missing.some((m) => m.startsWith('forge:'))).toBe(false);
    expect(routed.warnings).toContain(
      'forge: gitea repo; gh porcelain commands cannot reach it, use the gitea adapter and its forge-channels.md rows',
    );
  });

  test('GitHub MCP tools are no channel to another forge: the same warning, nothing missing', () => {
    const mcpOnly = detectRunContext({ CLAUDECODE: '1' }, { ghAuthenticated: false }, ['agent', 'github-mcp']);
    const routed = routeRunContext(mcpOnly, { nonGithubForge: 'gitlab' });
    expect(routed.forge_channel).toBeNull();
    expect(routed.missing).toEqual([]);
    expect(routed.warnings.filter((w) => w.startsWith('forge:'))).toEqual([
      'forge: gitlab repo; gh porcelain commands cannot reach it, use the gitlab adapter and its forge-channels.md rows',
    ]);
  });

  test('without the option the no-channel case still reports forge missing', () => {
    const routed = routeRunContext(noChannel());
    expect(routed.missing).toContain('forge: an authenticated gh or a GitHub token');
  });
});

describe('usage-probe capability', () => {
  const base = { CLAUDECODE: '1' };
  const toolsWith = (extra: AgentTool[]): AgentTool[] => ['agent', 'background-agents', 'ask-user-question', 'github-mcp', ...extra];
  const route = (tools: AgentTool[], usageBudgetEnabled: boolean) =>
    routeRunContext(detectRunContext(base, { ghAuthenticated: true }, tools), { usageBudgetEnabled });
  const usageWarnings = (r: ReturnType<typeof routeRunContext>) => r.warnings.filter((w) => w.startsWith('usage:'));

  test('absent while the budget is enabled adds exactly one warning and no missing entry', () => {
    const r = route(toolsWith([]), true);
    expect(usageWarnings(r)).toHaveLength(1);
    expect(usageWarnings(r)[0]).toContain('falls back to parallel_max');
    expect(r.missing).toEqual([]);
  });
  test('present adds no warning', () => {
    const r = route(toolsWith(['usage-probe']), true);
    expect(usageWarnings(r)).toEqual([]);
    expect(r.missing).toEqual([]);
  });
  test('absent while the budget is disabled adds no warning, and route.missing is unchanged', () => {
    const off = route(toolsWith([]), false);
    expect(usageWarnings(off)).toEqual([]);
    expect(off.missing).toEqual(route(toolsWith(['usage-probe']), true).missing);
  });
  test('the context records the probe as agent-reported', () => {
    expect(detectRunContext(base, { ghAuthenticated: true }, ['usage-probe']).usage_probe).toEqual({ value: true, source: 'agent' });
    expect(detectRunContext(base, { ghAuthenticated: true }, []).stack_api).toEqual({ value: 'unknown', source: 'probe' });
    expect(detectRunContext(base, { ghAuthenticated: true, stackApi: 'available' }, []).stack_api).toEqual({ value: 'available', source: 'probe' });
    expect(detectRunContext(base, { ghAuthenticated: true, stackApi: 'unavailable' }, []).stack_api.value).toBe('unavailable');
  });
});

describe('detectHost', () => {
  test('reads Claude and Cursor environment markers', () => {
    expect(detectHost({ CLAUDECODE: '1' })).toBe('claude');
    expect(detectHost({ CURSOR_AGENT: '1' })).toBe('cursor');
    expect(detectHost({})).toBe('unknown');
  });

  test('reads ANTIGRAVITY=1, ANTIGRAVITY_CLI, or Antigravity ACP/runtime markers as antigravity, after Claude and Cursor', () => {
    expect(detectHost({ ANTIGRAVITY: '1' })).toBe('antigravity');
    expect(detectHost({ ANTIGRAVITY_CLI: '1' })).toBe('antigravity');
    expect(detectHost({ ANTIGRAVITY_AGENT: '1' })).toBe('antigravity');
    expect(detectHost({ ANTIGRAVITY_CONVERSATION_ID: 'conv-123' })).toBe('antigravity');
    expect(detectHost({ ANTIGRAVITY_LS_VERSION: '1.2.3' })).toBe('antigravity');
    expect(detectHost({ CLAUDECODE: '1', ANTIGRAVITY: '1' })).toBe('claude');
    expect(detectHost({ CURSOR_AGENT: '1', ANTIGRAVITY_AGENT: '1' })).toBe('cursor');
  });

  test('reads GROKBOT=1 or GROKBOT_AGENT as grokbot, after Claude, Cursor, and Antigravity', () => {
    expect(detectHost({ GROKBOT: '1' })).toBe('grokbot');
    expect(detectHost({ GROKBOT_AGENT: '1' })).toBe('grokbot');
    expect(detectHost({ CLAUDECODE: '1', GROKBOT: '1' })).toBe('claude');
    expect(detectHost({ CURSOR_AGENT: '1', GROKBOT: '1' })).toBe('cursor');
    expect(detectHost({ ANTIGRAVITY: '1', GROKBOT: '1' })).toBe('antigravity');
  });

  test('detects an Unharnessed session and routes it to pattern C from its built-in fan-out', () => {
    const env = { UNHARNESSED_KERNEL_OWNER_PID: '4242', UNHARNESSED_CODING_AGENT_DIR: '/home/u/.unharnessed' };
    const ctx = detectRunContext(env, { ghAuthenticated: true }, []);
    expect(ctx.host).toEqual({ value: 'unharnessed', source: 'env' });
    expect(ctx.surface).toEqual({ value: 'local', source: 'env' });
    expect(ctx.fan_out).toEqual({ value: 'agent', source: 'derived' });
    expect(ctx.completion_events).toEqual({ value: true, source: 'derived' });
    expect(ctx.question_channel).toEqual({ value: 'chat', source: 'agent' });
    const routed = routeRunContext(ctx);
    expect(routed.pattern).toBe('C');
    expect(routed.question_channel).toBe('chat');
    expect(routed.missing).toEqual([]);
  });

  test('an agent-reported tool keeps its agent source on a host with built-ins', () => {
    const ctx = detectRunContext({ UNHARNESSED_KERNEL_OWNER_PID: '1' }, { ghAuthenticated: true }, ['agent']);
    expect(ctx.fan_out).toEqual({ value: 'agent', source: 'agent' });
    expect(ctx.completion_events).toEqual({ value: true, source: 'derived' });
  });

  test('a headless Unharnessed run has no question channel and still has fan-out', () => {
    const ctx = detectRunContext({ UNHARNESSED_KERNEL_OWNER_PID: '1' }, { ghAuthenticated: true }, [], { surface: 'headless' });
    const routed = routeRunContext(ctx);
    expect(routed.question_channel).toBe('none');
    expect(routed.pattern).toBe('B');
    expect(routed.missing).toEqual([]);
  });

  test('hosts without built-ins still need a reported fan-out tool', () => {
    const ctx = detectRunContext({ CLAUDECODE: '1' }, { ghAuthenticated: true }, []);
    expect(ctx.fan_out).toEqual({ value: 'none', source: 'agent' });
    expect(routeRunContext(ctx).missing.some((m) => m.startsWith('fan-out:'))).toBe(true);
  });

  test('never auto-detects Pi from PI_CODING_AGENT_DIR, but accepts --host pi', () => {
    expect(detectHost({ PI_CODING_AGENT_DIR: '/home/u/.pi/agent' })).toBe('unknown');
    expect(detectRunContext({}, { ghAuthenticated: true }, [], { host: 'pi' }).host).toEqual({ value: 'pi', source: 'agent' });
  });

  test('routes explicit grokbot, pi and generic hosts with native fan-out to pattern C', () => {
    for (const host of ['grokbot', 'pi', 'generic'] as const) {
      const ctx = detectRunContext({}, { ghAuthenticated: true }, ['agent', 'background-agents', 'ask-question'], { host });
      expect(ctx.host).toEqual({ value: host, source: 'agent' });
      expect(ctx.surface).toEqual({ value: 'local', source: 'env' });
      const routed = routeRunContext(ctx);
      expect(routed.pattern).toBe('C');
      expect(routed.missing).toEqual([]);
    }
  });
});

describe('linked git worktree detection and state_store routing', () => {
  test('routes a linked git worktree on a local host to state_store: branch while keeping persistent_disk: true', () => {
    const ctx = detectRunContext({ CLAUDECODE: '1' }, { ghAuthenticated: true, linkedWorktree: true }, [
      'agent',
      'background-agents',
      'ask-user-question',
    ]);
    expect(ctx.persistent_disk).toEqual({ value: true, source: 'derived' });
    expect(ctx.linked_worktree).toEqual({ value: true, source: 'probe' });
    const routed = routeRunContext(ctx);
    expect(routed.state_store).toBe('branch');
    expect(routed.warnings.some((w) => w.includes('linked git worktree') && w.includes('blackhole/state'))).toBe(true);
  });

  test('supports explicit stateStore override to branch on a local non-worktree host', () => {
    const ctx = detectRunContext({ CLAUDECODE: '1' }, { ghAuthenticated: true, linkedWorktree: false }, ['agent']);
    const routed = routeRunContext(ctx, { stateStore: 'branch' });
    expect(ctx.persistent_disk.value).toBe(true);
    expect(routed.state_store).toBe('branch');
    expect(routed.warnings.some((w) => w.includes('overridden to branch'))).toBe(true);
  });

  test('detectLinkedWorktree distinguishes a main checkout from a linked git worktree', () => {
    withTempDir('run-context-wt-', (dir) => {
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

      expect(detectLinkedWorktree(repo)).toBe(false);
      expect(detectLinkedWorktree(wt)).toBe(true);
      expect(detectLinkedWorktree(dir)).toBe(false);
    });
  });
});

describe('git worktree add capability (sandboxed checkouts)', () => {
  const tools: AgentTool[] = ['agent', 'background-agents', 'ask-user-question'];
  const initRepo = (repo: string) => {
    fs.mkdirSync(repo, { recursive: true });
    runGit(repo, ['init', '--quiet', '-b', 'main']);
  };

  test('a blocked worktree probe on a host without Agent worktree isolation caps the route at one worker and names the V-BRANCH-02 deviation', () => {
    const ctx = detectRunContext({ CURSOR_AGENT: '1' }, { ghAuthenticated: true, worktreeAdd: false }, tools);
    expect(ctx.worktree_add).toEqual({ value: false, source: 'probe' });
    expect(ctx.agent_isolation).toEqual({ value: false, source: 'derived' });
    const routed = routeRunContext(ctx);
    expect(routed.worker_cap).toBe(1);
    expect(routed.worker_isolation).toBeUndefined();
    const warning = routed.warnings.find((w) => w.startsWith('worktrees:'));
    expect(warning).toContain('git worktree add');
    expect(warning).toContain('V-BRANCH-02');
  });

  test('a blocked worktree probe where the Agent tool can isolate workers routes them to Agent worktrees, uncapped', () => {
    const ctx = detectRunContext({ CLAUDECODE: '1' }, { ghAuthenticated: true, worktreeAdd: false }, tools);
    expect(ctx.agent_isolation).toEqual({ value: true, source: 'derived' });
    const routed = routeRunContext(ctx);
    expect(routed.worker_cap).toBeUndefined();
    expect(routed.worker_isolation).toBe('agent-worktree');
    const warning = routed.warnings.find((w) => w.startsWith('worktrees:'));
    expect(warning).toContain('git worktree add');
    expect(warning).toContain('phase-implement.md § Blocked worktrees');
    expect(warning).not.toContain('V-BRANCH-02');
  });

  test('Agent worktree isolation needs the Agent tool, the measured path: a Claude host that reports only Workflow keeps the cap', () => {
    const ctx = detectRunContext({ CLAUDECODE: '1' }, { ghAuthenticated: true, worktreeAdd: false }, ['workflow', 'background-agents', 'ask-user-question']);
    expect(ctx.agent_isolation?.value).toBe(false);
    expect(routeRunContext(ctx).worker_cap).toBe(1);
  });

  test('a working or unprobed worktree add leaves the route uncapped and silent', () => {
    for (const worktreeAdd of [true, undefined]) {
      const routed = routeRunContext(detectRunContext({ CLAUDECODE: '1' }, { ghAuthenticated: true, worktreeAdd }, tools));
      expect(routed.worker_cap).toBeUndefined();
      expect(routed.worker_isolation).toBeUndefined();
      expect(routed.warnings.some((w) => w.startsWith('worktrees:'))).toBe(false);
    }
  });

  test('detectWorktreeAdd is true in a writable checkout and leaves .git/worktrees as it found it', () => {
    withTempDir('run-context-wta-', (dir) => {
      initRepo(dir);
      const admin = path.join(dir, '.git', 'worktrees');
      expect(fs.existsSync(admin)).toBe(false);
      expect(detectWorktreeAdd(dir)).toBe(true);
      expect(fs.existsSync(admin)).toBe(false);
      fs.mkdirSync(admin);
      fs.writeFileSync(path.join(admin, 'keep'), '');
      expect(detectWorktreeAdd(dir)).toBe(true);
      expect(fs.readdirSync(admin)).toEqual(['keep']);
    });
  });

  test('detectWorktreeAdd is false outside a git repository', () => {
    withTempDir('run-context-wtno-', (dir) => expect(detectWorktreeAdd(dir)).toBe(false));
  });

  // Root ignores directory modes and Windows has no read-only directory mode, so the case only holds elsewhere.
  test.skipIf(IS_WINDOWS || process.getuid?.() === 0)('detectWorktreeAdd is false when the git admin dir is read-only', () => {
    withTempDir('run-context-wtro-', (dir) => {
      initRepo(dir);
      const gitDir = path.join(dir, '.git');
      fs.chmodSync(gitDir, 0o555);
      try {
        expect(detectWorktreeAdd(dir)).toBe(false);
      } finally {
        fs.chmodSync(gitDir, 0o755);
      }
    });
  });

  test('readRecordedWorkerCap reads route.worker_cap from run-context.json, else null', () => {
    withTempDir('run-context-cap-', (dir) => {
      expect(readRecordedWorkerCap(dir)).toBeNull();
      const file = path.join(dir, 'run-context.json');
      fs.writeFileSync(file, JSON.stringify({ route: { pattern: 'C' } }));
      expect(readRecordedWorkerCap(dir)).toBeNull();
      fs.writeFileSync(file, JSON.stringify({ route: { worker_cap: 1 } }));
      expect(readRecordedWorkerCap(dir)).toBe(1);
      fs.writeFileSync(file, JSON.stringify({ route: { worker_cap: 0 } }));
      expect(readRecordedWorkerCap(dir)).toBeNull();
      fs.writeFileSync(file, '{not json');
      expect(() => readRecordedWorkerCap(dir)).toThrow('run-context.json');
    });
  });

  test('workerCapOf reads route.worker_cap from a parsed run-context record, else null', () => {
    expect(workerCapOf({ route: { worker_cap: 1 } })).toBe(1);
    for (const record of [null, undefined, 'x', [], {}, { route: null }, { route: { worker_cap: 0 } }, { route: { worker_cap: 1.5 } }, { route: { worker_cap: '1' } }]) {
      expect(workerCapOf(record)).toBeNull();
    }
  });

  test('capWorkersByRoute lowers workers to the cap with a reason, and never raises them', () => {
    expect(capWorkersByRoute(3, 1)).toEqual({ workers: 1, reason: expect.stringContaining('git worktree add') });
    expect(capWorkersByRoute(1, 1)).toEqual({ workers: 1, reason: null });
    expect(capWorkersByRoute(0, 1)).toEqual({ workers: 0, reason: null });
    expect(capWorkersByRoute(3, null)).toEqual({ workers: 3, reason: null });
  });
});
