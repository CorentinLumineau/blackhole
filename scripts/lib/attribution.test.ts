import { describe, expect, test } from 'bun:test';
import { attributionLines, attributionLinesOn } from './attribution.ts';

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

  test('skips a fenced code block, so a body that documents the rule does not trip it', () => {
    const text = 'The rule bans this trailer:\n\n```\nCo-Authored-By: Claude <noreply@anthropic.com>\n```\n\n~~~text\nGenerated with Claude Code\n~~~\nCo-Authored-By: Claude <x>';
    expect(attributionLines(text)).toEqual(['Co-Authored-By: Claude <x>']);
  });

  test('matches only a line that starts with the attribution, after trimming: a quoted or listed line is not one', () => {
    const text = '  Co-Authored-By: Claude <a>  \r\n> Generated with Claude Code\n- Co-Authored-By: Claude <b>\n**Generated with Claude Code**';
    expect(attributionLines(text)).toEqual(['Co-Authored-By: Claude <a>']);
  });

  test('an unclosed fence is no fence, so a trailer after a stray fence line still counts', () => {
    expect(attributionLines('fix\n\n```ts\ncode\n\nCo-Authored-By: Claude <x>')).toEqual(['Co-Authored-By: Claude <x>']);
  });

  test('without fence skipping, as for a commit message, a line inside a fence counts too', () => {
    expect(attributionLines('fix\n```\nCo-Authored-By: Claude <x>\n```', { skipFences: false })).toEqual(['Co-Authored-By: Claude <x>']);
  });
});


describe('attributionLinesOn', () => {
  test('the harness default, with no file setting it, leaves both lines on', () => {
    expect(attributionLinesOn([null, {}, { model: 'x' }])).toEqual(['commit', 'pr']);
  });

  test('the highest file that sets attribution decides both lines, each on unless blank', () => {
    expect(attributionLinesOn([null, { attribution: { commit: '', pr: '' } }, { attribution: { commit: 'x' } }])).toEqual([]);
    expect(attributionLinesOn([{ attribution: { commit: '' } }, { attribution: { commit: '', pr: '' } }])).toEqual(['pr']);
    expect(attributionLinesOn([{ attribution: { pr: 'Made by a bot' } }, null])).toEqual(['commit', 'pr']);
  });

  test('the deprecated includeCoAuthoredBy: false turns both off only where no higher file sets attribution', () => {
    expect(attributionLinesOn([null, { includeCoAuthoredBy: false }])).toEqual([]);
    expect(attributionLinesOn([{ includeCoAuthoredBy: true }, { attribution: { commit: '', pr: '' } }])).toEqual(['commit', 'pr']);
  });
});
