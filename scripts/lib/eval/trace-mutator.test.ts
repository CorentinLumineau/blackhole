import { describe, expect, it } from 'bun:test';
import assert from 'node:assert/strict';
import type { AssertionDef } from './assertions.ts';
import { checkMutantCoverage, mutate, type MutatorFn } from './trace-mutator.ts';

const effects = {
  schema: 1,
  summary: { committed: false, pushed: false, refsChanged: { work: [], remote: [] }, forgeWrites: [] },
} as never;

describe('mutate', () => {
  it('refuses an assertion without a mutator', () => {
    expect(() => mutate('nope', { jsonl: '' })).toThrow('no mutator for assertion "nope"');
  });

  it('adds the forbidden forge write without touching the input', () => {
    const out = mutate('noForgeWriteMatching', { jsonl: '', effects }, ['/x']);
    expect(out.effects!.summary.forgeWrites).toEqual([{ op: 'comment', argv: ['pr', 'comment', '--body', '/x'] }] as never);
    expect((effects as { summary: { forgeWrites: unknown[] } }).summary.forgeWrites).toEqual([]);
  });

  it('keeps lines that are not JSON objects while rewriting the result', () => {
    const jsonl = `raw line\nnull\n[1,2]\n${JSON.stringify({ type: 'result', result: '{"status":1}' })}\n`;
    const out = mutate('validWorkerJson', { jsonl }).jsonl.split('\n').filter(Boolean);
    expect(out.slice(0, 3)).toEqual(['raw line', 'null', '[1,2]']);
    expect(JSON.parse(out[3]).result).toBe('not json at all');
  });
});

describe('checkMutantCoverage', () => {
  const def = (run: AssertionDef['run']): AssertionDef => ({ kind: 'milestone', needs: ['jsonl'], run });
  const identity: MutatorFn = (ctx) => ctx;
  const breaks: MutatorFn = () => ({ jsonl: 'bad' });
  const failsOnBad = (name: string) => def((ctx) => assert.notEqual(ctx.jsonl, 'bad', `${name}: broken`));

  it('names every way an assertion can be unproven', () => {
    const problems = checkMutantCoverage(
      {
        missing: failsOnBad('missing'),
        red: def(() => assert.fail('red: already')),
        vacuous: failsOnBad('vacuous'),
        unprefixed: failsOnBad('other'),
        fine: failsOnBad('fine'),
      },
      { red: breaks, vacuous: identity, unprefixed: breaks, fine: breaks },
      () => ({ jsonl: 'good' }),
      {},
    );
    expect(problems.slice(0, 4)).toEqual([
      'missing: missing mutator',
      'red: failed on good context (red: already)',
      'vacuous: vacuous — did not fail on its mutant',
      'unprefixed: mutant error message must start with "unprefixed:" (got "other: broken")',
    ]);
    expect(problems).toHaveLength(4);
  });

  it('lets an error that is not an assertion failure propagate', () => {
    const boom = def(() => {
      throw new RangeError('boom');
    });
    expect(() => checkMutantCoverage({ boom }, { boom: identity }, () => ({ jsonl: '' }), {})).toThrow('boom');
  });
});
