import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { conceptApprovalsFor, parseConceptApproval } from './concept-approval.ts';

let dir: string;
beforeEach(() => { dir = makeTempDir('concept-approval'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const writeDecisions = (content: unknown) => {
  const file = path.join(dir, 'owner-decisions.json');
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

describe('parseConceptApproval', () => {
  test('accepts positive integer issue and non-empty non-whitespace body_hash', () => {
    expect(parseConceptApproval({ issue: 7, body_hash: 'abc123' })).toEqual({ issue: 7, body_hash: 'abc123' });
  });

  test.each([
    [null],
    [undefined],
    ['yes'],
    [[]],
    [{}],
    [{ issue: 0, body_hash: 'abc' }],
    [{ issue: -1, body_hash: 'abc' }],
    [{ issue: '7', body_hash: 'abc' }],
    [{ issue: 7.5, body_hash: 'abc' }],
    [{ issue: 7, body_hash: '' }],
    [{ issue: 7, body_hash: 'abc def' }],
    [{ issue: 7, body_hash: 123 }],
    [{ issue: 7 }],
  ])('rejects malformed shape %p', (bad) => {
    expect(parseConceptApproval(bad)).toBeNull();
  });
});

describe('conceptApprovalsFor', () => {
  test('returns empty list when owner-decisions.json is absent', () => {
    expect(conceptApprovalsFor(dir, 7)).toEqual([]);
  });

  test('a file that does not parse throws and names itself; non-array decisions hold no approval', () => {
    writeDecisions('{bad json');
    expect(() => conceptApprovalsFor(dir, 7)).toThrow(/owner-decisions\.json/);

    writeDecisions({ decisions: 'oops' });
    expect(conceptApprovalsFor(dir, 7)).toEqual([]);
  });

  test('filters by issue and drops malformed rows while keeping valid ones', () => {
    writeDecisions({
      decisions: [
        { date: '2026-12-01', text: 'Plain decision', refs: [7] },
        { date: '2026-12-01', text: 'Other issue', concept_approval: { issue: 8, body_hash: 'hash-8' } },
        { date: '2026-12-01', text: 'Malformed ca', concept_approval: { issue: '7', body_hash: 'hash-7' } },
        { date: 'bad-date', text: 'Bad date row', concept_approval: { issue: 7, body_hash: 'hash-bad-date' } },
        { date: '2026-12-01', text: '', concept_approval: { issue: 7, body_hash: 'hash-empty-text' } },
        'not-an-object',
        { date: '2026-12-01', text: 'Approve #7 → Approve', refs: [7], concept_approval: { issue: 7, body_hash: 'hash-7' } },
      ],
    });
    expect(conceptApprovalsFor(dir, 7)).toEqual([{ issue: 7, body_hash: 'hash-7' }]);
  });
});
