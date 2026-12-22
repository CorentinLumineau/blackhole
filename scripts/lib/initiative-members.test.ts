import { describe, expect, test } from 'bun:test';
import type { Initiative } from './campaign-status/types.ts';
import { manifestOf } from './improvement-loop/fixture.ts';
import { initiativeMembers } from './initiative-members.ts';

const milestone = (issues: number[], dropped: Array<{ issue: number; reason: string; at: string }> = []) => ({ id: 'M1', issues, status: 'pending', dropped });
const ini = (m: ReturnType<typeof milestone>): Initiative => ({ topic: 't', status: 'active', milestones: [m] }) as Initiative;

describe('initiativeMembers', () => {
  test('an entry names its own initiative first, then the loop its title names, then its milestone', () => {
    const issues = { '1': {}, '2': { initiative: 'b' }, '3': { title: '[Kaizen] loop debt' }, '4': { title: 'free' } };
    const loops = [{ manifest: manifestOf({ initiative: { id: 'b', milestone: 'M1' } }), entries: [] }];
    expect(initiativeMembers(issues, { a: ini(milestone([1, 2, 3])), b: ini(milestone([9])) }, loops)).toEqual(new Map([['1', 'a'], ['2', 'b'], ['3', 'b']]));
  });

  test('an ended drain gives way to any other milestone that lists the issue, in either key order', () => {
    const drain = (status: string) => ini({ ...milestone([1, 2]), status, drain: { prs: [10] } } as ReturnType<typeof milestone>);
    const b = ini(milestone([1]));
    const expected = new Map([['1', 'b'], ['2', 'a']]);
    expect(initiativeMembers({ '1': {}, '2': {} }, { b, a: drain('closed') })).toEqual(expected);
    expect(initiativeMembers({ '1': {}, '2': {} }, { a: drain('closed'), b })).toEqual(expected);
    expect(initiativeMembers({ '1': {} }, { b, a: drain('pending') })).toEqual(new Map([['1', 'a']]));
  });

  test('an issue that moved out of its milestone is no member, one another lane holds still is', () => {
    const at = '2026-12-22T09:00:00Z';
    const a = ini(milestone([1, 2], [{ issue: 1, reason: 'moved', at }, { issue: 2, reason: 'claimed-elsewhere', at }]));
    expect(initiativeMembers({ '1': {}, '2': {} }, { a })).toEqual(new Map([['2', 'a']]));
  });
});
