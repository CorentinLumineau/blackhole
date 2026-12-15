import { describe, expect, test } from 'bun:test';
import { LIVE_CAMPAIGN_TOOLS, LIVE_EVAL_JUDGE_MODEL, LIVE_ISOLATION_FLAGS, buildClaudeArgs } from './flags.ts';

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

describe('mini-campaign tool allowlist', () => {
  const args = buildClaudeArgs({ pluginDir: '/p', maxBudgetUsd: 1, model: 'm', prompt: 'hello', allowedTools: LIVE_CAMPAIGN_TOOLS });
  const after = (flag: string) => args[args.indexOf(flag) + 1];

  test('runs in dontAsk mode with one comma-joined --allowedTools value, before the prompt', () => {
    expect(after('--permission-mode')).toBe('dontAsk');
    expect(after('--allowedTools')).toBe(LIVE_CAMPAIGN_TOOLS.join(','));
    expect(args.at(-1)).toBe('hello');
  });

  test('allows only what a campaign needs: file tools, Agent, and Bash limited to git, gh and bun', () => {
    expect([...LIVE_CAMPAIGN_TOOLS]).toEqual(['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Agent', 'Skill', 'Bash(git *)', 'Bash(gh *)', 'Bash(bun *)']);
  });

  test('never selects a bypass permission mode or skips permissions, with or without an allowlist', () => {
    const plain = buildClaudeArgs({ maxBudgetUsd: 1, model: 'm', prompt: 'p' });
    for (const list of [args, plain, [...LIVE_ISOLATION_FLAGS]]) {
      expect(list.join(' ')).not.toMatch(/bypass|dangerously/i);
    }
    expect(plain).not.toContain('--allowedTools');
    expect(plain).not.toContain('--permission-mode');
  });
});

describe('eval judge model', () => {
  test('is sonnet, pinned in one constant', () => {
    expect(LIVE_EVAL_JUDGE_MODEL).toBe('sonnet');
  });
});
