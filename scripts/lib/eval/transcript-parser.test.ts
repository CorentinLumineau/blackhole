import { describe, expect, it } from 'bun:test';
import {
  extractJsonFromText,
  lastResult,
  parseReviewerInputFromTranscript,
  parseTranscriptString,
  textLength,
  textMarkdown,
} from './transcript-parser.ts';

const jsonl = (...records: unknown[]): string => records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n');
const assistant = (...content: unknown[]) => ({ type: 'assistant', message: { content } });
const result = (text: unknown) => ({ type: 'result', result: typeof text === 'string' ? text : JSON.stringify(text) });

describe('text block measures', () => {
  it('uses the text length, else a positive integer chars field', () => {
    expect(textLength({ text: 'abc', chars: 9 })).toBe(3);
    expect(textLength({ chars: 9 })).toBe(9);
    expect(textLength({ chars: -1 })).toBe(0);
    expect(textLength({ chars: 1.5 })).toBe(0);
  });

  it('detects markdown from the text, else from the recorded flag', () => {
    expect(textMarkdown({ text: '- item' })).toBe(true);
    expect(textMarkdown({ text: 'plain', markdown: true })).toBe(false);
    expect(textMarkdown({ markdown: true })).toBe(true);
    expect(textMarkdown({})).toBeNull();
  });
});

describe('parseTranscriptString', () => {
  it('keeps calls, returns and text, skipping noise and user prompts', () => {
    const trace = parseTranscriptString(
      jsonl(
        'not json',
        '7',
        assistant(null, { type: 'tool_use', name: 'Bash', input: ['x'] }, { type: 'text', chars: 4 }),
        { type: 'user', message: { content: [{ type: 'text', text: 'prompt' }, { type: 'tool_result', tool_use_id: 't1', is_error: true }] } },
      ),
    );
    expect(trace.toolCalls).toEqual([{ name: 'Bash', id: null, input: {} }]);
    expect(trace.events).toEqual([{ call: { name: 'Bash', id: null, input: {} } }, { returned: 't1', failed: true }]);
    expect(trace.blocks).toEqual([
      { type: 'tool_use', name: 'Bash', id: null },
      { type: 'text', chars: 4, markdown: null },
    ]);
  });

  it('takes the last result record', () => {
    expect(lastResult(jsonl(result('a'), '{broken', '', result('b')))?.result).toBe('b');
    expect(lastResult('')).toBeNull();
  });
});

describe('extractJsonFromText', () => {
  it('reads plain JSON, else the last fenced block that parses', () => {
    expect(extractJsonFromText(' {"a":1} ')).toEqual({ a: 1 });
    expect(extractJsonFromText('x\n```json\n{"a":1}\n```\ny\n```\n{oops\n```')).toEqual({ a: 1 });
    expect(extractJsonFromText('```\n{oops\n```')).toBeNull();
    expect(extractJsonFromText('  ')).toBeNull();
  });
});

describe('parseReviewerInputFromTranscript', () => {
  const finding = { vcode: 'V-SEC-01', severity: 'BLOCK', file: 'a.ts', line: 1, summary: 's' };

  it('returns a structurally valid input', () => {
    const input = { status: 'complete', findings: [finding] };
    expect(parseReviewerInputFromTranscript('f', jsonl(result(input)))).toEqual(input as never);
  });

  it.each([
    ['', 'transcript has no result record'],
    [jsonl(result(' ')), 'result record has no result text'],
    [jsonl(result('[1]')), 'does not contain a JSON ReviewerInput object'],
    [jsonl(result({ status: 'done', findings: [] })), 'status must be "complete" or "error"'],
    [jsonl(result({ status: 'error', findings: {} })), 'findings must be an array'],
    [jsonl(result({ status: 'complete', findings: [finding, 'x'] })), 'findings[1] is missing required Finding fields'],
    [jsonl(result({ status: 'complete', findings: [{ ...finding, line: '1' }] })), 'findings[0] is missing required Finding fields'],
  ])('refuses %j', (transcript, message) => {
    expect(() => parseReviewerInputFromTranscript('f', transcript)).toThrow(message);
  });
});
