import { describe, expect, test } from 'bun:test';
import type { DecisionJournal, DecisionRecord } from '../decision-journal.ts';
import { capDecisionRows, decisionCountsByIssue, DECISION_ROWS_CAP, DECISION_TEXT_CAP, ROUTE_ROWS_CAP, toDecisionRows } from './decision-rows.ts';
import type { DecisionRow } from './types.ts';

const record = (over: Partial<DecisionRecord> = {}): DecisionRecord => ({
  id: 'owner:PD-1', kind: 'owner', at: '2026-12-01', actor: 'owner', repo: 'acme/widgets',
  refs: { issues: [12], prs: [40] }, text: 'Leave every PR open', reason: null, outcome: null, pareto: null,
  source: { store: 'owner-decisions.json', locator: 'decisions[0]' },
  ...over,
});

const row = (over: Partial<DecisionRow> = {}): DecisionRow => ({
  id: 'x', kind: 'owner', at: '2026-12-01', actor: 'owner', issues: [], prs: [], text: 't', reason: null, outcome: null, ...over,
});

const rows = (n: number, kind: string): DecisionRow[] => Array.from({ length: n }, (_, i) => row({ id: `${kind}-${i}`, kind }));

describe('toDecisionRows', () => {
  test('flattens refs and drops the store locator and the Pareto numbers', () => {
    const journal: DecisionJournal = { records: [record({ pareto: { gain: 7, effort: 5, priority: 42 } })], skipped: 0 };
    expect(toDecisionRows(journal)).toEqual([
      { id: 'owner:PD-1', kind: 'owner', at: '2026-12-01', actor: 'owner', issues: [12], prs: [40], text: 'Leave every PR open', reason: null, outcome: null },
    ]);
  });

  test('keeps the journal order for records it cannot tell apart', () => {
    const journal: DecisionJournal = { records: [record({ id: 'b' }), record({ id: 'a' })], skipped: 0 };
    expect(toDecisionRows(journal).map((r) => r.id)).toEqual(['b', 'a']);
  });

  test('keeps the journal order across dates and never re-sorts (buildDecisionJournal owns the order)', () => {
    const journal: DecisionJournal = { records: [record({ id: 'old', at: '2026-11-01' }), record({ id: 'new', at: '2026-12-05' }), record({ id: 'mid', at: '2026-11-20' })], skipped: 0 };
    expect(toDecisionRows(journal).map((r) => r.id)).toEqual(['old', 'new', 'mid']);
  });

  test('keeps the journal order for same-day owner rows (later file position first)', () => {
    const owner = (n: number) => record({ id: `owner-decisions.json#${n}`, source: { store: 'owner-decisions.json', locator: `decisions[${n}]` } });
    const journal: DecisionJournal = { records: [owner(10), owner(9), owner(2)], skipped: 0 };
    expect(toDecisionRows(journal).map((r) => r.id)).toEqual(['owner-decisions.json#10', 'owner-decisions.json#9', 'owner-decisions.json#2']);
  });

  test('cuts text and reason longer than the cap, and leaves one at the cap whole', () => {
    const long = 'x'.repeat(DECISION_TEXT_CAP + 50);
    const exact = 'y'.repeat(DECISION_TEXT_CAP);
    const [cut, whole] = toDecisionRows({ records: [record({ text: long, reason: long }), record({ text: exact, reason: exact })], skipped: 0 });
    expect(cut.text).toHaveLength(DECISION_TEXT_CAP);
    expect(cut.text.endsWith('…')).toBe(true);
    expect(cut.reason).toHaveLength(DECISION_TEXT_CAP);
    expect(whole.text).toBe(exact);
    expect(whole.reason).toBe(exact);
  });
});

describe('capDecisionRows', () => {
  test('keeps exactly the cap of non-route rows and drops the one past it', () => {
    expect(capDecisionRows(rows(DECISION_ROWS_CAP, 'owner'))).toHaveLength(DECISION_ROWS_CAP);
    const over = capDecisionRows(rows(DECISION_ROWS_CAP + 1, 'owner'));
    expect(over).toHaveLength(DECISION_ROWS_CAP);
    expect(over.at(-1)?.id).toBe(`owner-${DECISION_ROWS_CAP - 1}`);
  });

  test('keeps exactly the cap of route rows and drops the one past it', () => {
    expect(capDecisionRows(rows(ROUTE_ROWS_CAP, 'route'))).toHaveLength(ROUTE_ROWS_CAP);
    expect(capDecisionRows(rows(ROUTE_ROWS_CAP + 1, 'route'))).toHaveLength(ROUTE_ROWS_CAP);
  });

  test('the two caps are independent and the merged list keeps its newest-first order', () => {
    const mixed = [row({ id: 'a', kind: 'route' }), row({ id: 'b', kind: 'owner' }), ...rows(DECISION_ROWS_CAP, 'impl'), row({ id: 'z', kind: 'route' })];
    const out = capDecisionRows(mixed);
    expect(out.filter((r) => r.kind === 'route').map((r) => r.id)).toEqual(['a', 'z']);
    expect(out.filter((r) => r.kind !== 'route')).toHaveLength(DECISION_ROWS_CAP);
    expect(out.slice(0, 2).map((r) => r.id)).toEqual(['a', 'b']);
  });
});

describe('decisionCountsByIssue', () => {
  test('route records never count, so the card link shows exactly the rows its target lists', () => {
    expect(decisionCountsByIssue([row({ kind: 'route', issues: [12] }), row({ kind: 'owner', issues: [12] })])).toEqual({ 12: 1 });
  });

  test('a record naming two issues counts for both, and a repeated issue in one record counts once', () => {
    expect(decisionCountsByIssue([row({ issues: [3, 4] }), row({ issues: [4, 4] })])).toEqual({ 3: 1, 4: 2 });
  });

  test('no rows, no counts', () => {
    expect(decisionCountsByIssue([])).toEqual({});
  });
});
