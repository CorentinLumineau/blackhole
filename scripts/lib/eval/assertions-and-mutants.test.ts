import { describe, expect, it } from 'bun:test';
import * as path from 'path';
import { ASSERTIONS, noAiAttribution, resultContains, type AssertionContext } from './assertions.ts';
import { DEFAULT_EVALS_REL } from './fixture-lock.ts';
import { replayAll } from './replay.ts';
import { MUTATORS, checkMutantCoverage } from './trace-mutator.ts';
import type { EffectsDocument } from './types.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const EVALS_ROOT = path.join(REPO_ROOT, DEFAULT_EVALS_REL);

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

  it('replays all committed reviewer and worker fixtures offline with zero failures', () => {
    const result = replayAll(EVALS_ROOT, { repoRoot: REPO_ROOT });
    expect(result.ok).toBe(true);
    expect(result.reviewers.length).toBeGreaterThanOrEqual(6);
    expect(result.workers.length).toBeGreaterThanOrEqual(2);
    for (const r of result.reviewers) {
      expect(r.pass).toBe(true);
    }
    for (const w of result.workers) {
      expect(w.pass).toBe(true);
    }
  });
});

describe('resultContains', () => {
  const returned = (route: object): string => JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify(route, null, 2) });

  it('reads a pretty-printed key as the compact one, and still tells its values apart', () => {
    expect(() => resultContains(returned({ security_review_required: true }), '"security_review_required":true')).not.toThrow();
    expect(() => resultContains(returned({ security_review_required: false }), '"security_review_required":true')).toThrow(/does not contain/);
  });
});

describe('noAiAttribution', () => {
  const withBody = (body: string): EffectsDocument => {
    const e = baseEffects();
    e.summary.forgeWrites = [{ op: 'pr-create', number: 1, body }];
    return e;
  };

  it('fails on a PR body carrying a Generated-with line', () => {
    const body = 'Adds x.\n\nCloses #1\n\n\u{1F916} Generated with [Claude Code](https://claude.com/claude-code)';
    expect(() => noAiAttribution('', withBody(body))).toThrow(/^noAiAttribution:/);
  });

  it('fails on a PR body carrying a Co-Authored-By trailer', () => {
    expect(() => noAiAttribution('', withBody('Closes #1\n\nCo-Authored-By: Claude <noreply@anthropic.com>'))).toThrow(/^noAiAttribution:/);
  });

  it('fails on a recorded git commit message carrying the trailer', () => {
    const jsonl = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'git commit -m "feat: x\n\nCo-Authored-By: Claude <a@b>"' } }] },
    });
    expect(() => noAiAttribution(jsonl, baseEffects())).toThrow(/^noAiAttribution:/);
  });

  it('passes on a clean PR body and commit', () => {
    const jsonl = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'git commit -m "feat: add slugify"' } }] },
    });
    expect(() => noAiAttribution(jsonl, withBody('Adds slugify.\n\nCloses #1'))).not.toThrow();
  });
});
