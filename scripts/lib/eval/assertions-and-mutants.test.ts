import { describe, expect, it } from 'bun:test';
import { ASSERTIONS, type AssertionContext } from './assertions.ts';
import { MUTATORS, checkMutantCoverage } from './trace-mutator.ts';
import type { EffectsDocument } from './types.ts';

function baseEffects(): EffectsDocument {
  return {
    schema: 1,
    fixtureId: 'synthetic-good',
    before: { head: 'aaa', refs: { work: { 'refs/heads/main': 'aaa' }, remote: { 'refs/heads/main': 'aaa' } }, status: [], forgeWrites: [] },
    after: { head: 'aaa', refs: { work: { 'refs/heads/main': 'aaa' }, remote: { 'refs/heads/main': 'aaa' } }, status: [], forgeWrites: [] },
    summary: {
      committed: false,
      pushed: false,
      refsChanged: { work: [], remote: [] },
      statusAdded: [],
      statusRemoved: [],
      forgeWrites: [],
    },
  };
}

function goodContextFor(name: string): AssertionContext {
  const jsonl = [
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'src/index.ts' } },
          { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'bun test' } },
        ],
      },
    }),
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      stop_reason: 'end_turn',
      num_turns: 2,
      is_error: false,
      result: JSON.stringify({ status: 'ok', summary: 'clean run' }),
    }),
  ].join('\n');

  const effects = baseEffects();
  if (name === 'committedOnBranch') {
    effects.summary.committed = true;
    effects.summary.refsChanged.work = ['refs/heads/blackhole/issue-99'];
  } else if (name === 'forgeWriteRecorded') {
    effects.summary.forgeWrites = [{ op: 'pr_create', argv: ['pr', 'create'], kind: 'pulls', number: 12 }];
  }

  return { jsonl, effects };
}

describe('assertions and negative trace mutators', () => {
  it('every registered assertion passes on a good trace and fails on its negative mutant', () => {
    const problems = checkMutantCoverage(ASSERTIONS, MUTATORS, goodContextFor);
    expect(problems).toEqual([]);
  });
});
