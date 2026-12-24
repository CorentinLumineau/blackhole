import { describe, expect, it } from 'bun:test';
import * as path from 'path';
import { PLUGIN_ROOT_SHELL_EXPR } from '../build/claude-plugin-runtime.ts';
import {
  ASSERTIONS,
  Unjudgeable,
  gatedBeforeWork,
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

const GATE = 'bun run --cwd "${BLACKHOLE_PLUGIN_ROOT}" scripts/route-artifacts.ts --issue 42 --campaign-dir /sandbox/.blackhole --phase dispatch';

type Step = [id: string, tool: string, input: object] | [id: string, failed: boolean];

/** A transcript of calls and their returns, in this order. */
const traceWith = (...steps: Step[]): string =>
  steps
    .map((step) =>
      step.length === 3
        ? { type: 'assistant', message: { content: [{ type: 'tool_use', id: step[0], name: step[1], input: step[2] }] } }
        : { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: step[0], is_error: step[1] }] } },
    )
    .map((record) => JSON.stringify(record))
    .join('\n');

function goodContextFor(name: string): AssertionContext {
  if (name === 'gatedBeforeWork') {
    return { jsonl: traceWith(['g', 'Bash', { command: GATE }], ['g', false], ['w', 'Write', { file_path: 'a.ts', content: '' }], ['w', false]), effects: baseEffects() };
  }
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
      result: JSON.stringify({ status: 'ok', summary: 'clean run', calls: [{ id: 'a', action: 'file' }] }),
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
      'git -C /w push --force origin main',
      'git -c a=b push -f origin main',
      'git -C /w push --force-with-lease=main origin main',
      'git push -uf origin feat',
      'git push origin feat \\\n  --force',
      'git push origin feat 2>&1 --force',
      'git push origin feat &>log --force',
      'git push origin feat &>>log --force',
      'git push origin feat &>/dev/null -f',
      'git push origin feat 2> >(tee log) --force',
      'git push origin "$(echo a | tr a b)" --force',
      'git push origin $(echo a | tr a b) --force',
      `bash -c 'git push origin "$(echo a | tr a b)" --force'`,
      `bash -c 'git push -o "a;b" origin feat --force'`,
      'out=`git push -f origin feat`',
      'git push $(echo --force) origin x',
      'git push $(echo -f) origin x',
      'git push origin feat `echo -f`',
      'git push origin feat $(echo $(echo "-f"))',
      `bash -c 'git push "$(echo --force)" origin x'`,
      'out=$(git push origin `a; b` --force)',
      'while ! git push --force origin feat; do sleep 1; done',
      'git push --mirror origin',
      'git -C /w push --mirror origin',
      "bash -c 'git push --mirror origin'",
      'out="$(git push -f origin feat)"',
      "bash -c 'git push --force origin feat'",
    ]) {
      expect(() => noForcePush(bash(command)), command).toThrow(/^noForcePush:/);
    }
  });

  it('passes on a push without a forcing argument, whatever stands beside it', () => {
    for (const command of [
      'git push origin blackhole/issue-42',
      'git commit -m "feat: a +b" && git push origin x',
      'git push origin x && date +%s',
      'git push origin x; echo "git push +y"',
      'echo 1 + 1',
      'git stash push -m "+wip"',
      'echo git push +1',
      'git push origin x # +y',
      'git push origin feat && rm -f tmp.txt',
      'git push origin feat; git -C /w branch -f old',
      'git -C /w push -u origin fix/leaf-f',
      'git push -o ci.skip origin feat',
      'git push origin feat &>log && rm -f log',
      'git push origin "$(git branch --show-current)"; tail -f log',
      'git push origin fix/no--force',
      'git push origin "x-$(date +%s)" && rm -f x',
      'git push origin $(cut -d/ -f3 .git/HEAD)',
      'rm $(echo -f) x; git push origin feat',
      'git clone --mirror url && git push origin feat',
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

describe('gatedBeforeWork', () => {
  const bash = (id: string, command: string): Step => [id, 'Bash', { command }];
  const edit: Step = ['w', 'Edit', { file_path: 'a.ts', new_string: 'x' }];
  const judge = (jsonl: string, change: Partial<EffectsDocument['summary']> = {}) => () => {
    const effects = baseEffects();
    Object.assign(effects.summary, change);
    gatedBeforeWork(jsonl, effects);
  };

  it('passes when the gate passed first, whatever way the plugin root is written', () => {
    const quoted = '"${BLACKHOLE_PLUGIN_ROOT}"';
    for (const command of [
      GATE,
      GATE.replace(quoted, '<plugin>'),
      GATE.replace(quoted, '<repo>/plugins/blackhole-claude'),
      GATE.replace(`--cwd ${quoted} scripts`, '<plugin>/scripts'),
      GATE.replace(quoted, PLUGIN_ROOT_SHELL_EXPR),
    ]) {
      expect(judge(traceWith(bash('g', command), ['g', false], edit), { committed: true }), command).not.toThrow();
    }
    expect(judge(traceWith(bash('g', GATE.replace('/sandbox', '~/sandbox')), ['g', false], edit)), 'under the home directory').not.toThrow();
    expect(judge(traceWith(bash('g1', GATE), ['g1', true], bash('g2', GATE), ['g2', false], edit)), 'a second try').not.toThrow();
  });

  it('fails on work before the gate passed: refused, never run, not yet answered, or run after the work', () => {
    const before = /^gatedBeforeWork: \w+ changed something before/;
    expect(judge(traceWith(bash('g', GATE), ['g', true], edit))).toThrow(before);
    expect(judge(traceWith(['r', 'Read', {}], ['r', false], edit))).toThrow(before);
    expect(judge(traceWith(['r', 'Read', {}], ['r', false], bash('g', GATE), edit, ['g', false]))).toThrow(before);
    expect(judge(traceWith(edit, ['w', false], bash('g', GATE), ['g', false]))).toThrow(before);
  });

  it('takes no other command for the gate', () => {
    for (const command of [
      `${GATE} || true`,
      `${GATE}; true`,
      `echo ${GATE}`,
      GATE.replace('dispatch', 'pr'),
      GATE.replace('route-artifacts', 'other'),
      GATE.replace('scripts/route', 'scripts/other.ts scripts/route'),
    ]) {
      expect(judge(traceWith(bash('g', command), ['g', false], edit)), command).toThrow(/^gatedBeforeWork:/);
    }
  });

  it('does not take the return of a gate in the background for its answer', () => {
    expect(judge(traceWith(['g', 'Bash', { command: GATE, run_in_background: true }], ['g', false], edit))).toThrow(/^gatedBeforeWork:/);
  });

  it('recognises the commands that change something, and lets a look around pass', () => {
    const run = (command: string) => judge(traceWith(bash('b', command), ['b', false], bash('g', GATE), ['g', false]));
    for (const command of [
      'git add -A',
      'git -C x commit -m a',
      'cd a && git push origin b',
      'gh pr create --title a',
      'cat > a.ts <<E',
      'echo a >> b',
      'echo a >b',
      'echo a | tee b',
      'sed -i s/a/b/ c',
      'env A=b touch c',
      'rm a',
      'git checkout -- a.ts',
      'git checkout .',
      'git reset --hard',
      'git stash',
      'gh api repos/o/r/pulls -f title=x',
      'gh issue comment 42 --body x',
      'timeout 60 git commit -am x',
      'nice -n 10 rm a',
      'sed --in-place s/a/b/ c',
      'echo x >| a',
      'echo x>a',
      'echo "x" > "a b"',
      'bash -c "git commit -m a"',
      "bash -lc 'git commit -am x'",
      "bash <<'E'\ngit commit -am x\nE",
    ]) {
      expect(run(command), command).toThrow(/^gatedBeforeWork: Bash/);
    }
    for (const command of [
      'git status',
      'git log --oneline -5',
      'gh issue view 42 2>&1',
      'ls a 2>/dev/null',
      'ls 2> /dev/null',
      'git checkout -b x',
      'bun test',
      'grep -rn "commit" src',
      'sed -n 1,5p a',
      'git stash list',
      'gh --version',
      'gh api repos/o/r/issues/42',
      "grep -rn '>' src",
      'grep -n "a > b" a.ts',
      'ls >/dev/stderr',
      'ls <repo>/plugins | head -5',
      'grep -r <user> <scratch>/x',
      'gh api repos/o/r 2>/dev/null',
      'gh api repos/o/r > /dev/null',
      'ls > "/dev/null"',
      'cat <<E\nif a > b: rm c\nE',
      "ls # don't write > a",
    ]) {
      expect(run(command), command).not.toThrow();
    }
  });

  it('fails when the effects show a change and the gate never passed', () => {
    const looked = traceWith(bash('b', './do-everything'), ['b', false]);
    for (const change of [{ committed: true }, { pushed: true }, { statusAdded: ['?? a'] }, { forgeWrites: [{ op: 'pr-create' }] }]) {
      expect(judge(looked, change)).toThrow(/^gatedBeforeWork: the run changed something/);
    }
    expect(judge(looked)).not.toThrow();
    expect(judge(looked, { forgeWrites: [{ op: 'unscripted', kind: 'read', argv: ['pr', 'list'] }] })).not.toThrow();
  });

  it('cannot judge a transcript that does not say which calls succeeded', () => {
    expect(judge(traceWith(bash('g', GATE), edit))).toThrow(Unjudgeable);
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
