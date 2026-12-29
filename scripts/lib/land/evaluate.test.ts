import { describe, expect, test } from 'bun:test';
import { evaluateLand, type Gate, type LandPr, type Outcome } from './evaluate.ts';

const HEAD = 'a'.repeat(40);
const open: LandPr = { headRefOid: HEAD, baseRefName: 'main', state: 'OPEN', draft: false };
const gate = (name: Gate['name'], outcome: Outcome = { answer: 'pass' }): Gate => ({ name, run: () => outcome });
const land = (gates: Gate[], over: { readPr?: () => LandPr | Promise<LandPr> } = {}) =>
  evaluateLand({ pr: 12, mode: 'immediate', issues: [7], readPr: () => open, gatesOf: () => gates, ...over });
const mustNotRun: Gate = { name: 'hold', run: () => expect.unreachable('a gate ran') };

describe('evaluateLand', () => {
  test('two gates fail: the answer is that of the first in ADR order, and both are listed', async () => {
    const pending: Outcome = { answer: 'wait', code: 'ci-pending', reason: '2 checks pending' };
    const risky: Outcome = { answer: 'hold', code: 'risk', reason: 'migrations' };
    expect(await land([gate('risk', risky), gate('hold'), gate('ci', pending)])).toEqual({
      pr: 12,
      head: HEAD,
      base: 'main',
      mode: 'immediate',
      issues: [7],
      answer: 'wait',
      gate: 'ci',
      reason: '2 checks pending',
      gates: [{ gate: 'hold', answer: 'pass' }, { gate: 'ci', ...pending }, { gate: 'risk', ...risky }],
    });
  });

  test('every gate passes: merge, with no gate and no reason', async () => {
    const answer = await land([gate('hold'), gate('ci')]);
    expect(answer.answer).toBe('merge');
    expect(answer).not.toHaveProperty('gate');
    expect(answer).not.toHaveProperty('reason');
  });

  test('the command of the first failing gate is passed on', async () => {
    const answer = await land([gate('stack', { answer: 'delegate', code: 'restack', reason: 'overlaps #3', command: 'restack it' }), gate('ci')]);
    expect(answer).toMatchObject({ answer: 'delegate', gate: 'stack', command: 'restack it' });
  });

  test.each<[string, Gate['run']]>([
    ['throws', () => { throw new Error('no\nnetwork'); }],
    ['rejects', () => Promise.reject(new Error('no network'))],
  ])('a gate that %s waits as unreadable, and the gates after it still run', async (_name, run) => {
    const answer = await land([{ name: 'review', run }, gate('ci', { answer: 'delegate', code: 'ci-red', reason: 'red' })]);
    expect(answer).toMatchObject({ answer: 'wait', gate: 'review', reason: 'no network' });
    expect(answer.gates).toEqual([
      { gate: 'review', answer: 'wait', code: 'unreadable', reason: 'no network' },
      { gate: 'ci', answer: 'delegate', code: 'ci-red', reason: 'red' },
    ]);
  });

  test.each<[string, Partial<LandPr>, string, string]>([
    ['closed', { state: 'CLOSED' }, 'refuse', 'closed'],
    ['merged', { state: 'MERGED' }, 'refuse', 'closed'],
    ['draft', { draft: true }, 'wait', 'draft'],
    ['closed draft', { state: 'CLOSED', draft: true }, 'refuse', 'closed'],
  ])('a %s pull request is answered with no gate run', async (_name, over, answer, code) => {
    const result = await land([mustNotRun], { readPr: () => ({ ...open, ...over }) });
    expect(result).toMatchObject({ answer, gate: 'pull-request', head: HEAD });
    expect(result.gates).toEqual([{ gate: 'pull-request', answer, code, reason: expect.any(String) }]);
  });

  test.each<[string, () => LandPr | Promise<LandPr>]>([
    ['throws', () => { throw new Error('502'); }],
    ['rejects', () => Promise.reject(new Error('502'))],
    ['names no head', () => ({ ...open, headRefOid: undefined })],
    ['names no base', () => ({ ...open, baseRefName: undefined })],
  ])('a pull request read that %s waits as unreadable with no gate run', async (_name, readPr) => {
    const result = await land([mustNotRun], { readPr });
    expect(result).toMatchObject({ answer: 'wait', gate: 'pull-request', head: null, base: null });
    expect(result.gates.map((g) => g.code)).toEqual(['unreadable']);
  });
});
