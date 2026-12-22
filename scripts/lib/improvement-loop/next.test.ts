import { describe, expect, test } from 'bun:test';
import { entryOf, manifestOf } from './fixture.ts';
import { loopIssueTitle, nextLoop } from './next.ts';

const discarded = (date: string, scope_version = 1) => entryOf({ verdict: 'discarded', date, scope_version });
const idOf = (...args: Parameters<typeof nextLoop>) => nextLoop(...args).loop?.id ?? null;

describe('nextLoop', () => {
  test('takes the loop left alone the longest, one never tried first', () => {
    const tried = { manifest: manifestOf({ id: 'a' }), entries: [entryOf({ date: '2026-12-20' })] };
    const older = { manifest: manifestOf({ id: 'b' }), entries: [entryOf({ date: '2026-12-01' })] };
    const fresh = { manifest: manifestOf({ id: 'c' }), entries: [] };
    expect(idOf([tried, older], [])).toBe('b');
    expect(idOf([tried, older, fresh], [])).toBe('c');
    expect(nextLoop([fresh], []).loop).toEqual({ id: 'c', title: '[Kaizen] loop c', initiative: 'kpi', milestone: 'M1', attempts: 3 });
  });

  test('skips a loop with an open issue', () => {
    expect(nextLoop([{ manifest: manifestOf(), entries: [] }], [loopIssueTitle('debt')])).toEqual({ loop: null, skipped: [{ id: 'debt', reason: 'has an open issue' }] });
  });

  test('rests a loop after a whole budget of discarded attempts, until its scope_version moves', () => {
    const entries = ['2026-12-01', '2026-12-02', '2026-12-03'].map((d) => discarded(d));
    expect(nextLoop([{ manifest: manifestOf(), entries }], [])).toEqual({ loop: null, skipped: [{ id: 'debt', reason: 'last 3 attempts were discarded' }] });
    expect(idOf([{ manifest: manifestOf(), entries: [entryOf(), ...entries.slice(1)] }], [])).toBe('debt');
    expect(idOf([{ manifest: manifestOf({ scope_version: 2 }), entries }], [])).toBe('debt');
  });

  test('skips a loop whose initiative is paused and takes the next one', () => {
    const other = { manifest: manifestOf({ id: 'z', initiative: { id: 'speed', milestone: 'M1' } }), entries: [entryOf()] };
    const { loop, skipped } = nextLoop([{ manifest: manifestOf(), entries: [] }, other], [], ['kpi']);
    expect(loop?.id).toBe('z');
    expect(skipped).toEqual([{ id: 'debt', reason: 'initiative kpi is paused' }]);
  });

  test('has nothing to do without loops', () => expect(nextLoop([], [])).toEqual({ loop: null, skipped: [] }));
});
