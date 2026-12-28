import { describe, expect, test } from 'bun:test';
import * as path from 'path';
import type { Corpus } from './corpus-guard.ts';
import { isSafeRef, loadCorpus, loadPatterns, matchingIds, replay, replayCorpus, verdict } from './hook-replay.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const patterns = loadPatterns(ROOT);
const { records } = loadCorpus(ROOT) as Corpus;

// The mutant for the falsifiability case: one entry loses its flags, so a case-variant path stops matching.
const withoutFlags = (id: string) => patterns.map((p) => (p.id === id ? { id: p.id, pattern: p.pattern } : p));
const FLIPPED = 'env-deny-nested-upper';
const LISTED = `Hook-verdict: ${FLIPPED} deny->allow - the flag was dropped on purpose`;

describe('verdict', () => {
  test('a deny record is decided by its own pattern, an allow record by every pattern', () => {
    const deny = records.find((r) => r.id === 'env-deny-plain')!;
    const allow = records.find((r) => r.id === 'env-allow-envrc')!;
    expect(matchingIds(deny.path, patterns)).toContain('env');
    expect(verdict(deny, patterns)).toBe('deny');
    expect(verdict(allow, patterns)).toBe('allow');
    expect(verdict({ ...allow, path: deny.path }, patterns)).toBe('deny');
    expect(verdict(deny, patterns.filter((p) => p.id !== 'env'))).toBe('allow');
  });
});

describe('replay', () => {
  test('identical base and head pass with no verdict change', () => {
    const result = replay({ records, headPatterns: patterns, basePatterns: patterns });
    expect(result.failures).toEqual([]);
    expect(result.changes).toEqual([]);
  });

  test('a head that drops one entry flag fails naming the flipped record', () => {
    const result = replay({ records, headPatterns: withoutFlags('env'), basePatterns: patterns });
    expect(result.changes).toEqual([{ id: FLIPPED, old: 'deny', new: 'allow' }]);
    expect(result.failures.length).toBeGreaterThan(0);
    expect(result.failures.every((f) => f.startsWith(`${FLIPPED}:`))).toBe(true);
  });

  test('the same change listed as a Hook-verdict passes', () => {
    expect(replay({ records, headPatterns: withoutFlags('env'), basePatterns: patterns, prBody: `Intro\n${LISTED}\n` }).failures).toEqual([]);
  });

  test('a line with a wrong id, a missing reason or an unchanged record still fails', () => {
    const head = withoutFlags('env');
    const run = (prBody: string) => replay({ records, headPatterns: head, basePatterns: patterns, prBody }).failures;
    expect(run('Hook-verdict: no-such-record deny->allow - why')).toContain('no-such-record: listed as a Hook-verdict but its verdict did not change');
    expect(run('Hook-verdict: env-deny-plain deny->allow - why')).toContain('env-deny-plain: listed as a Hook-verdict but its verdict did not change');
    const noReason = run(`Hook-verdict: ${FLIPPED} deny->allow`);
    expect(noReason.some((f) => f.startsWith('malformed line'))).toBe(true);
    expect(noReason.some((f) => f.startsWith(`${FLIPPED}: verdict changed deny->allow`))).toBe(true);
  });

  test('a line with the wrong direction fails and states the expected line', () => {
    const wrong = replay({ records, headPatterns: withoutFlags('env'), basePatterns: patterns, prBody: `Hook-verdict: ${FLIPPED} allow->deny - reversed` }).failures;
    expect(wrong).toContain(`${FLIPPED}: the Hook-verdict line says allow->deny but the verdict changed deny->allow; expected "Hook-verdict: ${FLIPPED} deny->allow - <reason>"`);
  });

  test('a pattern id with no allow record fails', () => {
    const without = records.filter((r) => !(r.pattern === 'pypirc' && r.expect === 'allow'));
    expect(replay({ records: without, headPatterns: patterns }).failures).toEqual(['pattern pypirc: no allow record in the corpus']);
  });

  test('a record naming a pattern id that does not exist fails', () => {
    const failures = replay({ records: [...records, { ...records[0], id: 'orphan-record', pattern: 'no-such-pattern', path: 'docs/notes', expect: 'allow' as const }], headPatterns: patterns }).failures;
    expect(failures).toEqual(['orphan-record: names pattern id "no-such-pattern", which is not in templates/hooks/pretooluse/patterns/file-patterns.json']);
  });

  test('a record whose expectation differs from head fails', () => {
    const edited = records.map((r) => (r.id === 'env-deny-plain' ? { ...r, expect: 'allow' as const } : r));
    expect(replay({ records: edited, headPatterns: patterns }).failures).toEqual(['env-deny-plain: expected allow (allow) at head, got deny']);
  });

  test('a removed record or a moved expectation is a change that needs a line', () => {
    const gone = { ...records[0], id: 'gone-record' };
    const baseRecords = records.map((r) => (r.id === 'env-allow-envrc' ? { ...r, expect: 'deny' as const } : r)).concat(gone);
    expect(replay({ records, headPatterns: patterns, baseRecords }).changes).toEqual([
      { id: 'env-allow-envrc', old: 'deny', new: 'allow' },
      { id: 'gone-record', old: 'deny', new: 'removed' },
    ]);
    const body = 'Hook-verdict: gone-record deny->removed - retired\nHook-verdict: env-allow-envrc deny->allow - now accepted';
    expect(replay({ records, headPatterns: patterns, baseRecords, prBody: body }).failures).toEqual([]);
    expect(replay({ records, headPatterns: patterns, baseRecords }).failures).toHaveLength(2);
  });

  test('a listed expectation edit that disagrees with head patterns still fails', () => {
    const denyToAllow = records.map((r) => (r.id === 'env-deny-plain' ? { ...r, expect: 'allow' as const } : r));
    expect(
      replay({
        records: denyToAllow,
        headPatterns: patterns,
        basePatterns: patterns,
        baseRecords: records,
        prBody: 'Hook-verdict: env-deny-plain deny->allow - mismatched edit',
      }).failures,
    ).toEqual(['env-deny-plain: expected allow (allow) at head, got deny']);

    const allowToDeny = records.map((r) => (r.id === 'env-suffixed-allow-example' ? { ...r, expect: 'deny' as const } : r));
    expect(
      replay({
        records: allowToDeny,
        headPatterns: patterns,
        basePatterns: patterns,
        baseRecords: records,
        prBody: 'Hook-verdict: env-suffixed-allow-example allow->deny - mismatched edit',
      }).failures,
    ).toEqual(['env-suffixed-allow-example: expected deny (deny) at head, got allow']);
  });

  test('a listed expectation edit that matches a head pattern change passes', () => {
    const updated = records.map((r) => (r.id === FLIPPED ? { ...r, expect: 'allow' as const } : r));
    expect(
      replay({
        records: updated,
        headPatterns: withoutFlags('env'),
        basePatterns: patterns,
        baseRecords: records,
        prBody: LISTED,
      }).failures,
    ).toEqual([]);
  });

  test('the output is one summary line, then one line per pattern id', () => {
    const { lines } = replay({ records, headPatterns: patterns });
    expect(lines[0]).toBe(`hook replay: ${records.length} records, ${patterns.length} pattern ids, head only`);
    expect(lines).toContain('  env: 2 deny, 1 allow');
    expect(lines).toContain('  allow-knowingly: 4');
    expect(lines).toHaveLength(patterns.length + 2);
  });
});

describe('replayCorpus', () => {
  test('a corpus that fails the scrubber stops before any replay', () => {
    const result = replayCorpus({ version: 1, records: [{ ...records[0], origin: 'recorded' }] }, { headPatterns: patterns });
    expect(result.failures).toEqual(['corpus: env-deny-plain: origin must be "synthetic"']);
    expect(result.lines).toEqual([]);
  });
});

describe('isSafeRef', () => {
  test('accepts a plain ref and refuses a leading dash, a colon and whitespace', () => {
    expect(isSafeRef('origin/main')).toBe(true);
    expect(isSafeRef('HEAD~1')).toBe(true);
    expect(isSafeRef('-x')).toBe(false);
    expect(isSafeRef('a:b')).toBe(false);
    expect(isSafeRef('a b')).toBe(false);
  });
});
