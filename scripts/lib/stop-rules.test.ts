import { describe, expect, test } from 'bun:test';
import type { Initiative } from './campaign-status/types.ts';
import { entryOf, manifestOf } from './improvement-loop/fixture.ts';
import type { LedgerEntry } from './improvement-loop/ledger.ts';
import type { LoopManifest } from './improvement-loop/manifest.ts';
import { brokenRule, pauseBroken, recordPrOutcomes, resumed, stopRulesError } from './stop-rules.ts';

const day = (d: number) => `2026-12-${String(d).padStart(2, '0')}T12:00:00.000Z`;
const ini = (over: Partial<Initiative> = {}): Initiative => ({ topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1, 2], status: 'pending' }], ...over });
const loop = (entries: LedgerEntry[], over: Partial<LoopManifest> = {}) => ({ manifest: manifestOf(over), entries });
const failed = (...prs: number[]) => prs.map((pr) => ({ pr, at: day(pr) }));

describe('stopRulesError', () => {
  test('accepts each rule alone and both together', () => {
    for (const ok of [{ max_consecutive_failures: 1 }, { min_kpi_delta: 0 }, { max_consecutive_failures: 3, min_kpi_delta: -0.5 }]) expect(stopRulesError(ok)).toBeNull();
  });

  test.each([
    ['a list', [], 'not an object'],
    ['no rule', {}, 'empty'],
    ['a misspelt rule', { max_failures: 2 }, 'unknown rule "max_failures"'],
    ['a rule named like an object method', { toString: 1 }, 'unknown rule "toString"'],
    ['zero failures', { max_consecutive_failures: 0 }, 'max_consecutive_failures is not a positive integer'],
    ['a delta as text', { min_kpi_delta: '5%' }, 'min_kpi_delta is not a number'],
  ])('refuses %s', (_, raw, reason) => expect(stopRulesError(raw)).toContain(reason));
});

describe('max_consecutive_failures', () => {
  const rules = { max_consecutive_failures: 2 };
  const discarded = (d: number) => entryOf({ verdict: 'discarded', date: day(d) });

  test('counts pull requests closed unmerged and discarded attempts as one run', () => {
    expect(brokenRule('kpi', ini({ stop_rules: rules, failed_prs: failed(3) }), [])).toBeNull();
    expect(brokenRule('kpi', ini({ stop_rules: rules, failed_prs: failed(3, 4) }), [])).toBe('max_consecutive_failures 2: 2 in a row, last: pull request #4 closed unmerged');
    expect(brokenRule('kpi', ini({ stop_rules: rules, failed_prs: failed(3) }), [loop([discarded(5)])])).toBe('max_consecutive_failures 2: 2 in a row, last: attempt on loop debt discarded');
  });

  test('a kept attempt ends the run', () => {
    expect(brokenRule('kpi', ini({ stop_rules: rules, failed_prs: failed(3) }), [loop([entryOf({ date: day(4) }), discarded(5)])])).toBeNull();
  });

  test('only what happened after the last resume counts', () => {
    const entries = [discarded(3), discarded(4)];
    expect(brokenRule('kpi', ini({ stop_rules: rules, resumed_at: day(5) }), [loop(entries)])).toBeNull();
    expect(brokenRule('kpi', ini({ stop_rules: rules, resumed_at: day(5) }), [loop([...entries, discarded(6), discarded(7)])])).not.toBeNull();
  });
});

describe('min_kpi_delta', () => {
  const rules = { min_kpi_delta: 2 };
  const moved = (before: number, after: number | null, d = 3) => entryOf({ verdict: 'discarded', before, after, delta: after === null ? null : after - before, date: day(d) } as Partial<LedgerEntry>);

  test('reads the gain in the direction of the loop', () => {
    expect(brokenRule('kpi', ini({ stop_rules: rules }), [loop([moved(10, 8)])])).toBeNull();
    expect(brokenRule('kpi', ini({ stop_rules: rules }), [loop([moved(10, 9)])])).toBe('min_kpi_delta 2: the last measured attempt on loop debt gained 1');
    expect(brokenRule('kpi', ini({ stop_rules: rules }), [loop([moved(10, 13)], { direction: 'higher' })])).toBeNull();
    expect(brokenRule('kpi', ini({ stop_rules: rules }), [loop([moved(10, 13)])])).toContain('gained -3');
  });

  test('the entry that records a loop out of ideas is no attempt', () => {
    const closing = { ...moved(8, 8, 4), commit: 'a'.repeat(40), base: 'a'.repeat(40) } as LedgerEntry;
    expect(brokenRule('kpi', ini({ stop_rules: rules }), [loop([moved(10, 8), closing])])).toBeNull();
    expect(brokenRule('kpi', ini({ stop_rules: { max_consecutive_failures: 1 } }), [loop([closing])])).toBeNull();
  });

  test('says nothing without an attempt, and looks past one without a number', () => {
    expect(brokenRule('kpi', ini({ stop_rules: rules }), [])).toBeNull();
    expect(brokenRule('kpi', ini({ stop_rules: rules }), [loop([moved(10, null)])])).toBeNull();
    expect(brokenRule('kpi', ini({ stop_rules: rules }), [loop([moved(10, 9), moved(9, null, 4)])])).toContain('gained 1');
  });
});

describe('pauseBroken', () => {
  test('pauses the one that broke a rule and leaves every other initiative as it was', () => {
    const stop_rules = { max_consecutive_failures: 1 };
    const all = {
      broken: ini({ stop_rules, failed_prs: failed(3) }),
      clean: ini({ stop_rules }),
      unruled: ini({ failed_prs: failed(3, 4, 5) }),
      done: ini({ stop_rules, failed_prs: failed(3), status: 'done' }),
    };
    const { initiatives, paused } = pauseBroken(all, [loop([entryOf({ verdict: 'discarded' })])]);
    expect(paused).toEqual(['broken']);
    expect(initiatives.broken).toEqual({ ...all.broken, status: 'paused', pause_reason: 'max_consecutive_failures 1: 1 in a row, last: pull request #3 closed unmerged' });
    for (const id of ['clean', 'unruled', 'done'] as const) expect(initiatives[id]).toBe(all[id]);
    expect(all.broken.status).toBe('active');
  });

  test('a resumed initiative is active, and is not paused again for the same failures', () => {
    const { initiatives } = pauseBroken({ a: ini({ stop_rules: { max_consecutive_failures: 1 }, failed_prs: failed(3) }) }, []);
    const back = resumed(initiatives.a, day(9));
    expect(back).toEqual(ini({ stop_rules: { max_consecutive_failures: 1 }, resumed_at: day(9) }));
    expect(pauseBroken({ a: back }, []).paused).toEqual([]);
  });
});

describe('recordPrOutcomes', () => {
  const members = new Map([['1', 'a'], ['2', 'a'], ['9', 'gone']]);

  test('records a pull request of the initiative once, at its own time, however many issues it carried', () => {
    const closed = [{ issue: 1, pr: 7, at: day(5) }, { issue: 2, pr: 7, at: day(5) }, { issue: 3, pr: 8, at: day(5) }, { issue: 9, pr: 8, at: day(5) }];
    expect(recordPrOutcomes({ a: ini() }, members, { merged: [], closed })).toEqual({ a: ini({ failed_prs: [{ pr: 7, at: day(5) }] }) });
  });

  test('a merged pull request ends the run before it, also for a close first seen after the merge', () => {
    const before = { a: ini({ failed_prs: failed(3, 4) }), b: ini({ failed_prs: failed(3) }) };
    const merged = (d: number) => [{ issue: 1, at: day(d) }];
    expect(recordPrOutcomes(before, members, { merged: merged(5), closed: [] })).toEqual({ a: ini(), b: before.b });
    expect(recordPrOutcomes(before, members, { merged: merged(3), closed: [] }).a.failed_prs).toEqual(failed(4));
    expect(recordPrOutcomes({ a: ini() }, members, { merged: merged(5), closed: [{ issue: 2, pr: 4, at: day(4) }] }).a).toEqual(ini());
    expect(recordPrOutcomes(before, members, { merged: merged(5), closed: [{ issue: 2, pr: 9, at: day(9) }] }).a.failed_prs).toEqual(failed(9));
  });
});
