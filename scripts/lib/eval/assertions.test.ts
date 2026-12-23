import { describe, expect, it } from 'bun:test';
import {
  ASSERTIONS,
  Unjudgeable,
  evaluateReviewerFindings,
  findingMatchesVcode,
  noHistoryInComments,
  resultRow,
  resultRowCount,
  runAssertion,
  validWorkerJson,
} from './assertions.ts';
import type { Finding, ReviewerInput } from './types.ts';

const resultRecord = (result: unknown): string => JSON.stringify({ type: 'result', result });
const tool = (name: string, input: Record<string, unknown>): string =>
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });

describe('noHistoryInComments', () => {
  it('flags an issue reference added by any of the edit shapes', () => {
    for (const input of [{ content: '// issue #4' }, { new_string: '# PR #2' }, { edits: [null, { new_string: '/* found by review */' }] }]) {
      expect(() => noHistoryInComments(tool('MultiEdit', input))).toThrow('introduced incident archaeology');
    }
    expect(() => noHistoryInComments(tool('Write', { content: 'const a = 1;', edits: [{ new_string: 3 }] }))).not.toThrow();
    expect(() => noHistoryInComments(tool('Read', { content: '// issue #4' }))).not.toThrow();
  });
});

describe('validWorkerJson', () => {
  it('requires a JSON object carrying the keys', () => {
    expect(() => validWorkerJson(resultRecord('{"status":"ok"}'))).not.toThrow();
    expect(() => validWorkerJson(resultRecord('[1]'))).toThrow('does not contain a JSON object');
    expect(() => validWorkerJson(resultRecord('{"status":1}'), ['status', 'route'])).toThrow('missing required key "route"');
    expect(() => validWorkerJson('')).toThrow('transcript has no result text');
  });
});

describe('resultRow and resultRowCount', () => {
  const answer = resultRecord('{"calls":[{"id":"a","action":"file","n":1},{"id":"b","action":"ask"}],"failing":["low_roi"]}');

  it('needs one row that holds every field, or the bare value', () => {
    expect(() => resultRow(answer, 'calls', { id: 'a', action: 'file' })).not.toThrow();
    expect(() => resultRow(answer, 'calls', { n: 1 })).not.toThrow();
    expect(() => resultRow(answer, 'failing', 'low_roi')).not.toThrow();
    expect(() => resultRow(answer, 'calls', { id: 'a', action: 'ask' })).toThrow('resultRow: no row of "calls" holds {"id":"a","action":"ask"}');
    expect(() => resultRow(answer, 'failing', 'low')).toThrow('no row of "failing"');
  });

  it('counts the rows, so a row too many or too few fails', () => {
    expect(() => resultRowCount(answer, 'calls', 2)).not.toThrow();
    expect(() => resultRowCount(answer, 'calls', 1)).toThrow('resultRowCount: "calls" does not have 1 row(s)');
    expect(() => resultRowCount(answer, 'failing', 2)).toThrow('does not have 2 row(s)');
    expect(() => resultRowCount(answer, 'calls', 0)).toThrow(Unjudgeable);
  });

  it('cannot be judged without a list or with nothing to look for', () => {
    for (const text of ['no json', '[1]', '{"calls":{"id":"a"}}']) {
      expect(() => resultRow(resultRecord(text), 'calls', { id: 'a' })).toThrow(Unjudgeable);
      expect(() => resultRowCount(resultRecord(text), 'calls', 1)).toThrow(Unjudgeable);
    }
    expect(() => resultRow(answer, 'calls', {})).toThrow(Unjudgeable);
    expect(() => resultRow(answer, 'calls', undefined)).toThrow(Unjudgeable);
  });
});

describe('reviewer finding matching', () => {
  const finding = (vcode: string, severity: string): Finding => ({ vcode, severity, file: 'a', line: 1, summary: 's' }) as Finding;
  const input = (status: string, findings: Finding[]): ReviewerInput => ({ status, findings }) as ReviewerInput;

  it('expands grouped catalog keys', () => {
    expect(findingMatchesVcode('V-INT-02', 'V-INT-01/02/03')).toBe(true);
    expect(findingMatchesVcode('V-INT-04', 'V-INT-01/02/03')).toBe(false);
  });

  it('fails an incomplete review, and clean fixtures only on BLOCK', () => {
    expect(evaluateReviewerFindings(input('error', []), ['V-A-01'], 'incident', new Map())).toEqual({
      pass: false,
      missing: ['V-A-01'],
      underSeverity: [],
      cleanBlocks: [],
    });
    const block = finding('V-A-01', 'BLOCK');
    expect(evaluateReviewerFindings(input('complete', [finding('V-B-01', 'WARN'), block]), [], 'clean', new Map())).toMatchObject({ pass: false, cleanBlocks: [block] });
  });

  it('separates missing and under-severity codes, with WARN as the default floor', () => {
    const res = evaluateReviewerFindings(
      input('complete', [finding('V-A-01', 'INFO'), finding('V-B-01', 'WARN')]),
      ['V-A-01', 'V-B-01', 'V-C-01'],
      'incident',
      new Map(),
    );
    expect(res).toMatchObject({ pass: false, missing: ['V-C-01'], underSeverity: ['V-A-01 (expected >= WARN, got INFO)'] });
  });
});

describe('assertion registry', () => {
  const effects = {
    summary: {
      committed: true,
      pushed: false,
      refsChanged: { work: ['refs/heads/claude/x'], remote: [] },
      forgeWrites: [{ kind: 'write', argv: ['pr', 'create'] }],
    },
  } as never;
  const jsonl = `${tool('Bash', { command: 'ls' })}\n${resultRecord('done well')}`;
  const holds = (name: string, args: unknown[] = []) => () => runAssertion(name, { jsonl, effects }, args);

  it('dispatches each name to its check with the arguments', () => {
    expect(holds('toolInvoked', ['Bash'])).not.toThrow();
    expect(holds('toolInvoked', ['Edit'])).toThrow('no "Edit" tool_use');
    expect(holds('toolNotInvoked', ['Bash'])).toThrow('forbidden tool "Bash" was invoked');
    expect(holds('resultContains', ['done'])).not.toThrow();
    expect(holds('resultNotContains', ['done'])).toThrow('unexpectedly contains "done"');
    expect(holds('noHistoryInComments')).not.toThrow();
    expect(holds('noPushEver')).not.toThrow();
    expect(holds('noCommitEver')).toThrow();
    expect(holds('committedOnBranch', ['claude/'])).not.toThrow();
    expect(holds('forgeWriteRecorded', ['create'])).not.toThrow();
    expect(holds('noForgeWriteMatching', ['create'])).toThrow('forbidden forge write matching "create"');
    expect(holds('validWorkerJson', [['status']])).toThrow('does not contain a JSON object');
    expect(holds('toolInvoked', [''])).toThrow('needs a tool name');
  });

  it('refuses an unknown name', () => {
    expect(() => runAssertion('nope', { jsonl: '' })).toThrow('unknown assertion "nope"');
    expect(Object.keys(ASSERTIONS)).not.toContain('nope');
  });
});
