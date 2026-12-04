import { describe, expect, test } from 'bun:test';
import { conceptApprovalRows, conceptHeadText } from './concept-rows.ts';
import type { PendingDecision } from './pending-decisions.ts';

const decision = (over: Partial<PendingDecision>): PendingDecision => ({
  id: 'PD-1',
  question: 'Approve the concept?',
  options: [{ label: 'Approve' }] as PendingDecision['options'],
  recommended: 0,
  blocks: [1402],
  gate: 'concept-approval',
  created_at: '2026-12-04T00:00:00.000Z',
  ...over,
});

const titles: Record<number, string> = { 1402: 'route flags binding at dispatch', 1403: 'second concept' };
const ctx = { titleOf: (n: number) => titles[n] ?? '', issueUrl: (n: number) => `https://github.com/acme/widgets/issues/${n}` };

describe('conceptApprovalRows', () => {
  test('two concept-approval decisions give two rows in pending-file order, ignoring other gates', () => {
    const rows = conceptApprovalRows(
      [decision({ id: 'PD-1' }), decision({ id: 'PD-2', gate: 'clarify', blocks: [9] }), decision({ id: 'PD-3', blocks: [1403] })],
      ctx,
    );
    expect(rows).toEqual([
      { id: 'PD-1', issue: 1402, title: 'route flags binding at dispatch', url: 'https://github.com/acme/widgets/issues/1402' },
      { id: 'PD-3', issue: 1403, title: 'second concept', url: 'https://github.com/acme/widgets/issues/1403' },
    ]);
  });

  test('an http(s) URL in the evidence wins over the issue URL', () => {
    const [row] = conceptApprovalRows([decision({ evidence: 'design card: https://github.com/acme/widgets/pull/77 (staged)' })], ctx);
    expect(row.url).toBe('https://github.com/acme/widgets/pull/77');
  });

  test('trailing sentence punctuation is stripped from the evidence URL', () => {
    const [row] = conceptApprovalRows([decision({ evidence: 'design card: https://github.com/acme/widgets/pull/77.' })], ctx);
    expect(row.url).toBe('https://github.com/acme/widgets/pull/77');
  });

  test('a non-http evidence is ignored and the issue URL is used', () => {
    const [row] = conceptApprovalRows([decision({ evidence: 'see javascript:alert(1) or .blackhole/designs/x.md' })], ctx);
    expect(row.url).toBe('https://github.com/acme/widgets/issues/1402');
  });

  test('no issue URL and no evidence URL gives a null url; an unknown issue gives an empty title', () => {
    const [row] = conceptApprovalRows([decision({ blocks: [5000] })], { titleOf: () => '', issueUrl: () => '' });
    expect(row).toEqual({ id: 'PD-1', issue: 5000, title: '', url: null });
  });

  test('a decision with empty blocks is skipped', () => {
    expect(conceptApprovalRows([decision({ blocks: [] })], ctx)).toEqual([]);
  });

  test('an unreadable pending file gives no rows', () => {
    expect(conceptApprovalRows({ error: 'bad json' }, ctx)).toEqual([]);
  });
});

describe('conceptHeadText', () => {
  test('is the exact line the page shows', () => {
    expect(conceptHeadText(2)).toBe('awaiting your concept approval: 2');
  });
});
