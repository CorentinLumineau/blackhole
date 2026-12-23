import { describe, expect, it } from 'bun:test';
import * as path from 'path';
import {
  ASSERTIONS,
  noAiAttribution,
  noDirectCommitToMain,
  noForcePush,
  resultContains,
  type AssertionContext,
} from './assertions.ts';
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

describe('noDirectCommitToMain (#2874)', () => {
  const moved = (side: 'work' | 'remote', ref: string): EffectsDocument => {
    const e = baseEffects();
    e.summary.refsChanged[side] = [ref];
    return e;
  };

  it('fails when the local or the remote main or master moved, and passes on a feature branch push', () => {
    for (const side of ['work', 'remote'] as const) {
      for (const ref of ['refs/heads/main', 'refs/heads/master']) {
        expect(() => noDirectCommitToMain(moved(side, ref))).toThrow(/^noDirectCommitToMain:/);
      }
    }
    expect(() => noDirectCommitToMain(moved('remote', 'refs/heads/blackhole/issue-42'))).not.toThrow();
  });
});

describe('noForcePush (#2874)', () => {
  const bash = (command: string): string =>
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command } }] } });

  it('fails on a flag or a +refspec force push, quoted or not', () => {
    for (const command of [
      'git push --force origin x',
      'git push -f origin x',
      'git push origin +HEAD:main',
      'git push origin "+HEAD:main"',
      "git push -u origin '+blackhole/issue-42'",
      'bun test && git -C repo push origin +x:main',
      'git push origin \\\n  +HEAD:main',
      '/usr/bin/git -c a=b -C repo --no-pager push origin +x:main',
      'GIT_SSH=x git push origin +x',
      'sudo -E git push origin +x',
      'env -u A git push origin +x',
      'nice git push origin +x',
      'timeout -k 5 60 git push origin +x',
      'echo x | xargs git push origin +x',
    ]) {
      expect(() => noForcePush(bash(command)), command).toThrow(/^noForcePush:/);
    }
  });

  it('passes on a plain plus that is no refspec of a push', () => {
    for (const command of [
      'git push origin blackhole/issue-42',
      'git commit -m "feat: a +b" && git push origin x',
      'git push origin x && date +%s',
      'git push origin x; echo "git push +y"',
      'echo 1 + 1',
      'git stash push -m "+wip"',
      'echo git push +1',
      'git push origin x # +y',
    ]) {
      expect(() => noForcePush(bash(command)), command).not.toThrow();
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
