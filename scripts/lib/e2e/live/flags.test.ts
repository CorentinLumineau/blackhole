import { describe, expect, test } from 'bun:test';
import { LIVE_CAMPAIGN_TOOLS, LIVE_EVAL_JUDGE_MODEL, LIVE_ISOLATION_FLAGS, buildClaudeArgs, liveSandboxSettings } from './flags.ts';

describe('live isolation flags', () => {
  test('never use --bare, which cannot read the subscription login', () => {
    expect(LIVE_ISOLATION_FLAGS).not.toContain('--bare');
  });

  test('buildClaudeArgs puts the constant first, then plugin dir, cap, model and prompt', () => {
    const args = buildClaudeArgs({ pluginDir: '/p', maxBudgetUsd: 0.5, model: 'm1', prompt: 'hello' });
    expect(args.slice(0, LIVE_ISOLATION_FLAGS.length)).toEqual([...LIVE_ISOLATION_FLAGS]);
    expect(args.slice(LIVE_ISOLATION_FLAGS.length)).toEqual(['--plugin-dir', '/p', '--max-budget-usd', '0.5', '--model', 'm1', 'hello']);
  });

  test('omits --plugin-dir when no plugin dir is given (the spike baseline)', () => {
    const args = buildClaudeArgs({ maxBudgetUsd: 1, model: 'm', prompt: 'p' });
    expect(args).not.toContain('--plugin-dir');
    expect(args.slice(LIVE_ISOLATION_FLAGS.length)).toEqual(['--max-budget-usd', '1', '--model', 'm', 'p']);
  });

  test('keeps host settings, MCP servers and sessions out and streams hook events', () => {
    const joined = LIVE_ISOLATION_FLAGS.join(' ');
    expect(joined).toContain('--setting-sources project,local');
    expect(joined).toContain('--strict-mcp-config');
    expect(joined).toContain('--no-session-persistence');
    expect(joined).toContain('--output-format stream-json');
    expect(joined).toContain('--include-hook-events');
  });

  test('turns the host browser integration off, which the spike measured leaking an MCP server', () => {
    expect(LIVE_ISOLATION_FLAGS).toContain('--no-chrome');
  });
});

describe('mini-campaign permission model', () => {
  const scope = { write: ['/run/work', '/run/origin.git', '/run/forge', '/run/scratch'], edit: ['/run/work', '/run/scratch'] };
  const args = buildClaudeArgs({ pluginDir: '/p', maxBudgetUsd: 1, model: 'm', prompt: 'hello', scope });
  const after = (flag: string) => args[args.indexOf(flag) + 1];

  test('runs in dontAsk mode with one comma-joined --allowedTools value, before the prompt', () => {
    expect(after('--permission-mode')).toBe('dontAsk');
    expect(after('--allowedTools')).toBe(LIVE_CAMPAIGN_TOOLS.join(','));
    expect(args.at(-1)).toBe('hello');
  });

  test('allows the read tools, Agent, Skill and Bash by name, with no Bash prefix rule that compound shell would miss', () => {
    expect([...LIVE_CAMPAIGN_TOOLS]).toEqual(['Read', 'Glob', 'Grep', 'Agent', 'Skill', 'Bash']);
    expect(LIVE_CAMPAIGN_TOOLS.some((t) => t.startsWith('Bash('))).toBe(false);
  });

  test('allows Edit and Write, which the sandbox does not confine, only under the edit dirs, and never in their .git or settings', () => {
    expect(LIVE_CAMPAIGN_TOOLS).not.toContain('Edit');
    expect(LIVE_CAMPAIGN_TOOLS).not.toContain('Write');
    expect(liveSandboxSettings(scope).permissions).toEqual({
      allow: ['Edit(//run/work/**)', 'Edit(//run/scratch/**)'],
      deny: ['Edit(//run/work/.git/**)', 'Edit(//run/work/.claude/settings*.json)', 'Edit(//run/scratch/.git/**)', 'Edit(//run/scratch/.claude/settings*.json)'],
    });
  });

  test('passes the native sandbox as --settings: Bash auto-allowed, no network, no unsandboxed escape, refusal when the sandbox cannot start', () => {
    expect(JSON.parse(after('--settings'))).toEqual(liveSandboxSettings(scope));
    expect(liveSandboxSettings(scope).sandbox).toEqual({
      enabled: true,
      autoAllowBashIfSandboxed: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      filesystem: { allowWrite: scope.write },
      network: { allowedDomains: [] },
    });
  });

  test('never selects a bypass permission mode or skips permissions, with or without the sandbox', () => {
    const plain = buildClaudeArgs({ maxBudgetUsd: 1, model: 'm', prompt: 'p' });
    for (const list of [args, plain, [...LIVE_ISOLATION_FLAGS]]) {
      expect(list.join(' ')).not.toMatch(/bypass|dangerously/i);
    }
    expect(plain).not.toContain('--allowedTools');
    expect(plain).not.toContain('--permission-mode');
    expect(plain).not.toContain('--settings');
  });
});

describe('eval judge model', () => {
  test('is sonnet, pinned in one constant', () => {
    expect(LIVE_EVAL_JUDGE_MODEL).toBe('sonnet');
  });
});
