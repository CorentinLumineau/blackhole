import { describe, expect, test } from 'bun:test';
import { LIVE_ISOLATION_FLAGS, buildClaudeArgs } from './flags.ts';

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
});
