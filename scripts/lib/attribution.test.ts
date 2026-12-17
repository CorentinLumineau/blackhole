import { describe, expect, test } from 'bun:test';
import { attributionLines } from './attribution.ts';

describe('attributionLines', () => {
  test('finds each AI attribution line Claude Code writes, whatever its case or link form', () => {
    const text = [
      'Fix the parser.',
      '',
      '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
      'Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>',
      'co-authored-by: claude <noreply@anthropic.com>',
      'Claude-Session: https://claude.ai/code/session_x',
      'Generated with Claude Code',
    ].join('\n');
    expect(attributionLines(text)).toEqual([
      '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
      'Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>',
      'co-authored-by: claude <noreply@anthropic.com>',
      'Claude-Session: https://claude.ai/code/session_x',
      'Generated with Claude Code',
    ]);
  });

  test('leaves prose that only mentions Claude Code, and a human co-author', () => {
    const text = 'Runs under Claude Code.\nCo-Authored-By: Dana <dana@example.com>\nThe rule bans `Generated with Claude Code` lines.';
    expect(attributionLines(text)).toEqual([]);
  });
});
