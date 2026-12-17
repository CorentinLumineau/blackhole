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
  const blank = { attribution: { commit: '', pr: '', sessionUrl: false } };

  test('the harness default, with no file setting it, leaves all three parts on', () => {
    expect(attributionLinesOn([null, {}, { model: 'x' }])).toEqual(['commit', 'pr', 'sessionUrl']);
  });

  test('blank strings and sessionUrl: false turn each part off; attribution: false turns all three off', () => {
    expect(attributionLinesOn([null, blank])).toEqual([]);
    expect(attributionLinesOn([{ attribution: { commit: '', pr: '' } }])).toEqual(['sessionUrl']);
    expect(attributionLinesOn([{ attribution: false }, { attribution: { commit: 'x' } }])).toEqual([]);
    expect(attributionLinesOn([{ attribution: { pr: 'Made by a bot' } }, null])).toEqual(['commit', 'pr', 'sessionUrl']);
  });

  test('the first file that sets attribution decides every part, a deliberate over-warning on a split chain', () => {
    expect(attributionLinesOn([{ attribution: { commit: '' } }, blank])).toEqual(['pr', 'sessionUrl']);
  });

  test('includeCoAuthoredBy: false turns commit and pr off only while attribution sets neither', () => {
    expect(attributionLinesOn([null, { includeCoAuthoredBy: false }])).toEqual(['sessionUrl']);
    expect(attributionLinesOn([{ attribution: { sessionUrl: false }, includeCoAuthoredBy: false }])).toEqual([]);
    expect(attributionLinesOn([{ attribution: { commit: '' }, includeCoAuthoredBy: false }])).toEqual(['pr', 'sessionUrl']);
    expect(attributionLinesOn([{ includeCoAuthoredBy: true }, blank])).toEqual([]);
  });
});
