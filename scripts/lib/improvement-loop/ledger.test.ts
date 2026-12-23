import { describe, expect, test } from 'bun:test';
import { entryOf } from './fixture.ts';
import { appendedEntries, type LedgerEntry, withdrawLastKept } from './ledger.ts';

const line = (over: Partial<LedgerEntry> = {}) => `${JSON.stringify(entryOf(over))}\n`;
const OLD = line({ verdict: 'discarded', after: 9 });

describe('appendedEntries', () => {
  test('returns only the added lines, from a new file or onto history', () => {
    expect(appendedEntries('', line(), 'debt')).toEqual({ entries: [entryOf()], errors: [] });
    expect(appendedEntries(OLD, OLD + line(), 'debt').entries).toEqual([entryOf()]);
    expect(appendedEntries(OLD.trimEnd(), OLD + line(), 'debt').entries).toEqual([entryOf()]);
    expect(appendedEntries(OLD, OLD, 'debt')).toEqual({ entries: [], errors: [] });
  });

  test.each([
    ['an edited line', OLD.replace('discarded', 'kept') + line()],
    ['a removed line', line()],
    ['a line inserted first', line() + OLD],
    ['a deleted file', ''],
    ['an old line extended in place', `${OLD.trimEnd()} \n`],
  ])('refuses %s', (_, head) => {
    expect(appendedEntries(OLD, head, 'debt')).toEqual({ entries: [], errors: ['debt: ledger history was rewritten; only append lines'] });
  });

  test('a discarded attempt may lack its result, a kept one may not', () => {
    const none = { after: null, delta: null };
    expect(appendedEntries('', line({ ...none, verdict: 'discarded' }), 'debt').errors).toEqual([]);
    const refused = ['debt:1: only a discarded attempt may lack both after and delta'];
    expect(appendedEntries('', line({ ...none, verdict: 'kept' } as never), 'debt').errors).toEqual(refused);
    expect(appendedEntries('', line({ delta: null, verdict: 'discarded' }), 'debt').errors).toEqual(refused);
  });

  test('names the line and the field of a malformed entry', () => {
    const { errors } = appendedEntries(OLD, `${OLD}{\n${line({ verdict: 'great' as never })}${line({ delta: 3 })}${line({ loop: 'other' })}`, 'debt');
    expect(errors).toEqual([
      'debt:2: not JSON',
      'debt:3: missing or invalid verdict',
      'debt:4: delta is not after - before',
      'debt:5: loop other belongs in its own ledger',
    ]);
  });
});

describe('withdrawLastKept', () => {
  test('marks only the last kept appended line discarded', () => {
    const first = line({ verdict: 'kept' });
    const last = line({ verdict: 'discarded', after: 9 });
    const result = withdrawLastKept(OLD, OLD + first + last, 'debt');
    expect(result?.entry).toEqual(entryOf({ verdict: 'kept' }));
    expect(result?.text).toBe(OLD + line({ verdict: 'discarded' }) + last);
  });

  test('has nothing to withdraw when no kept line was appended', () => {
    expect(withdrawLastKept(OLD, OLD + OLD, 'debt')).toBeNull();
  });

  test('refuses rewritten history and a kept line it did not write itself', () => {
    expect(() => withdrawLastKept(OLD, line(), 'debt')).toThrow('history was rewritten');
    const spaced = `${JSON.stringify(entryOf({ verdict: 'kept' }), null, 1).replace(/\n\s*/g, ' ')}\n`;
    expect(() => withdrawLastKept('', spaced, 'debt')).toThrow('not written by this tool');
  });
});
