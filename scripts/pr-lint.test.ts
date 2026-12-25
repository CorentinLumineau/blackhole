import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { IS_WINDOWS } from './lib/test-fixtures.ts';

const SCRIPT = path.resolve(import.meta.dir, 'pr-lint.sh');
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-lint-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  // Fake gh serves only the REST reads pr-lint.sh makes; labels come from FAKE_LABELS.
  fs.writeFileSync(
    path.join(bin, 'gh'),
    `#!/usr/bin/env bash
[ -n "$GH_LOG" ] && printf '%s\n' "$*" >>"$GH_LOG"
case "$*" in
  *"contents/e2e/coverage-baseline.json"*)
    if [ -n "$FAKE_BASE_BASELINE_FAIL" ]; then echo "gh: $FAKE_BASE_BASELINE_FAIL" >&2; exit 1; fi
    printf '%s' "$FAKE_BASE_BASELINE" ;;
  "issue view "*)
    echo OPEN ;;
  *"/issues/"*)
    if [ -n "$FAKE_ISSUE_FAIL" ]; then exit 1; fi
    if [ -n "$FAKE_TITLE_FAIL" ]; then
      jq -n --arg l "$FAKE_LABELS" '{labels: ($l | split("\\n") | map(select(. != "") | {name: .}))}'
    else
      jq -n --arg t "$FAKE_TITLE" --arg l "$FAKE_LABELS" '{title: $t, labels: ($l | split("\\n") | map(select(. != "") | {name: .}))}'
    fi ;;
  *"/files"*)
    printf '%s\\n' "\${FAKE_FILES:-a.txt}" | while IFS= read -r f; do printf 'modified\\t%s\\n' "$f"; done
    if [ -n "$FAKE_REMOVED" ]; then printf 'removed\\t%s\\n' "$FAKE_REMOVED"; fi ;;
  *"/commits"*) printf '%s\\n' "$FAKE_COMMITS" ;;
  *"/pulls/"*) jq -n --arg b "$FAKE_BODY" --arg h "$FAKE_HEAD" --arg l "$FAKE_PR_LABELS" '{body: $b, base: {ref: "main"}, head: {ref: $h}, user: {type: "Bot"}, labels: ($l | split("\\n") | map(select(. != "") | {name: .}))}' ;;
  *default_branch*) echo main ;;
esac
`,
    { mode: 0o755 },
  );
  // Fake bun stubs stack-check; the exact-Closes helper runs for real. The hook replay stub fails with
  // FAKE_HOOK_OUT unless the PR body file (its last argument) carries a Hook-verdict line.
  fs.writeFileSync(
    path.join(bin, 'bun'),
    `#!/usr/bin/env bash
case "$*" in
  *e2e-hook-replay*)
    for last; do :; done
    case "$*" in *"--base-ref origin/main"*) ;; *) echo "hook replay called without --base-ref origin/main" >&2; exit 1 ;; esac
    if grep -q '^Hook-verdict:' "$last"; then exit 0; fi
    echo "$FAKE_HOOK_OUT" >&2
    exit 1 ;;
  *baseline-launch*)
    case "$*" in *"--base "?*) ;; *) echo "baseline-launch called without --base" >&2; exit 1 ;; esac
    if [ "$FAKE_SEEDED" = silent ]; then exit 1; fi
    if [ -n "$FAKE_SEEDED" ]; then echo "$FAKE_SEEDED" >&2; exit 1; fi ;;
  *group-closes*|*review-trace*|*e2e-inventory*|*e2e/golden*) exec "${process.execPath}" "$@" ;;
esac
exit 0
`,
    { mode: 0o755 },
  );
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const lint = (labels: string[], env: Record<string, string> = {}) => {
  const r = Bun.spawnSync(['bash', SCRIPT], {
    cwd: path.resolve(import.meta.dir, '..'),
    env: {
      PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
      REPO: 'o/r',
      PR_NUMBER: '1',
      READY_LABEL: 'ready',
      FAKE_LABELS: labels.join('\n'),
      FAKE_BODY: 'Closes #7',
      FAKE_TITLE: 'fix(x): a title',
      FAKE_TITLE_FAIL: '',
      FAKE_ISSUE_FAIL: '',
      FAKE_HEAD: 'claude/issue-7',
      FAKE_COMMITS: '',
      FAKE_BASE_BASELINE: '',
      FAKE_BASE_BASELINE_FAIL: 'HTTP 404',
      FAKE_PR_LABELS: '',
      // Before the failing date, so these tests do not change when the real date passes it.
      REVIEW_TRACE_TODAY: '2026-12-23',
      GH_LOG: '',
      ...env,
    },
  });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
};

// POSIX-only: spawns bash with #!/usr/bin/env bash stubs to execute scripts/pr-lint.sh.
describe.skipIf(IS_WINDOWS)('pr-lint ready label (V-GIT-01)', () => {
  test('the ready label passes', () => {
    expect(lint(['ready']).code).toBe(0);
  });

  test('an in-progress claim label passes when READY_CLAIM_PREFIX is set', () => {
    const r = lint(['in-progress:claude', 'blackhole/backlog'], { READY_CLAIM_PREFIX: 'in-progress:' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('pr-lint: OK');
  });

  test('neither ready nor a claim label fails and names both accepted forms', () => {
    const r = lint(['blackhole/backlog'], { READY_CLAIM_PREFIX: 'in-progress:' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('lack the');
    expect(r.out).toContain("'ready'");
    expect(r.out).toContain("'in-progress:*'");
  });

  test('a claim label without READY_CLAIM_PREFIX still fails (back-compat)', () => {
    const r = lint(['in-progress:claude']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('lack the');
  });

  test('the prefix matches only at the start of a label', () => {
    expect(lint(['not-in-progress:x'], { READY_CLAIM_PREFIX: 'in-progress:' }).code).toBe(1);
  });
});

// POSIX-only: spawns bash with #!/usr/bin/env bash stubs to execute scripts/pr-lint.sh.
describe.skipIf(IS_WINDOWS)('pr-lint new baselines', () => {
  test('a baseline that starts with entries fails the lint and is named', () => {
    const r = lint(['ready'], { FAKE_SEEDED: 'scripts/a.ts: A_ALLOWLIST is new and must start empty' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('::error::Baseline: scripts/a.ts: A_ALLOWLIST is new and must start empty');
  });

  test('a comparison that dies without a word fails the lint', () => {
    const r = lint(['ready'], { FAKE_SEEDED: 'silent' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('::error::Baseline: baseline-launch.ts failed without a message');
  });
});

// POSIX-only: spawns bash with #!/usr/bin/env bash stubs to execute scripts/pr-lint.sh.
describe.skipIf(IS_WINDOWS)('pr-lint exact Closes set (V-GIT-01)', () => {
  const group = (body: string, commits: string[]) =>
    lint(['ready'], { FAKE_BODY: body, FAKE_COMMITS: commits.join('\n') });

  test('a body Closes set equal to the commit-named set passes', () => {
    const r = group('Closes #1\nCloses #2', ['feat: a\n\nCloses #1', 'feat: b\n\nPart of #2']);
    expect(r.code).toBe(0);
  });

  test('an extra Closes and a missing Closes fail and name both issues', () => {
    const r = group('Closes #1\nCloses #2', ['feat: a\n\nCloses #1', 'feat: c\n\nCloses #3']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('missing {#3}');
    expect(r.out).toContain('extra {#2}');
  });

  test('no commit naming an issue skips the check', () => {
    expect(group('Closes #1\nCloses #2', ['feat: a', 'feat: b']).code).toBe(0);
  });

  test('a single-issue PR whose commit names its issue is unchanged', () => {
    expect(group('Closes #7', ['fix: x\n\nCloses #7']).code).toBe(0);
  });

  test('quoted review_trigger prose with issue-close #N is ignored when PR closes #7', () => {
    const r = group('review_trigger: "on issue-close #1626"\n\nCloses #7', ['fix: x\n\nCloses #7']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('pr-lint: OK');
  });

  test('hyphenated or word-prefixed prose alone fails with no issue link', () => {
    for (const body of ['on issue-close #1626', 'on issue-close (#1626)', 'on issue-close + #1626', 'pre-closes #4', 'foo_closes #5']) {
      const r = group(body, []);
      expect(r.code).toBe(1);
      expect(r.out).toContain('no issue link');
    }
  });

  test('standalone closing keywords across comma, space, and parens continue to match', () => {
    const comma = group('Closes #1, fixes #2', ['feat: a\n\nCloses #1', 'feat: b\n\nCloses #2']);
    expect(comma.code).toBe(0);
    expect(comma.out).toContain('pr-lint: OK');

    const space = group('Closes #1 fixes #2', ['feat: a\n\nCloses #1', 'feat: b\n\nCloses #2']);
    expect(space.code).toBe(0);
    expect(space.out).toContain('pr-lint: OK');

    const tightComma = group('Closes #1,fixes #2', ['feat: a\n\nCloses #1', 'feat: b\n\nCloses #2']);
    expect(tightComma.code).toBe(0);
    expect(tightComma.out).toContain('pr-lint: OK');

    const parens = group('(closes #3)', ['fix: c\n\nCloses #3']);
    expect(parens.code).toBe(0);
    expect(parens.out).toContain('pr-lint: OK');
  });
});

describe.skipIf(IS_WINDOWS)('pr-lint e2e coverage baseline (V-E2E-01)', () => {
  // The ratchet only shrinks, so the expected entry is read from the committed baseline, never named.
  const committed = fs.readFileSync(path.resolve(import.meta.dir, '..', 'e2e', 'coverage-baseline.json'), 'utf8');
  const firstUncovered = (JSON.parse(committed) as { uncovered: string[] }).uncovered[0];

  test('a baseline entry absent from the base ref baseline fails naming it', () => {
    const r = lint(['ready'], { FAKE_BASE_BASELINE: '{"version":1,"uncovered":[]}', FAKE_BASE_BASELINE_FAIL: '' });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`V-E2E-01: baseline grew: ${firstUncovered} was not in the base branch baseline`);
  });

  test('a base baseline that holds every entry passes', () => {
    expect(lint(['ready'], { FAKE_BASE_BASELINE: committed, FAKE_BASE_BASELINE_FAIL: '' }).code).toBe(0);
  });

  test('a base baseline read that fails other than with 404 fails lint', () => {
    const r = lint(['ready'], { FAKE_BASE_BASELINE_FAIL: 'HTTP 500' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('V-E2E-01: could not read the base baseline: gh: HTTP 500');
  });

  test('an empty successful base baseline body fails lint', () => {
    const r = lint(['ready'], { FAKE_BASE_BASELINE_FAIL: '' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('empty response');
  });

  // A fixture history stands in for the checkout (GIT_DIR): main moved on to `ahead` after the PR branched at `fork`.
  const baselineRead = (withOriginBase: boolean) => {
    const repo = path.join(dir, 'history.git');
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env: { ...process.env, GIT_DIR: repo } });
      if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.toString()}`);
      return r.stdout.toString().trim();
    };
    git('init', '--bare', '-q', repo);
    const commit = (parent: string | null, message: string) =>
      git('commit-tree', '4b825dc642cb6eb9a060e54bf8d69288fbee4904', ...(parent ? ['-p', parent] : []), '-m', message);
    const fork = commit(null, 'fork');
    const head = commit(fork, 'pr');
    const ahead = commit(fork, 'main moved on');
    git('update-ref', 'HEAD', head);
    if (withOriginBase) git('update-ref', 'refs/remotes/origin/main', ahead);
    const log = path.join(dir, 'gh.log');
    const { out } = lint(['ready'], { GIT_DIR: repo, GH_LOG: log });
    const read = fs.readFileSync(log, 'utf8').split('\n').find((line) => line.includes('contents/e2e/coverage-baseline.json'));
    return { read, fork, out };
  };

  test('the base baseline is read at the merge-base of the checkout and the base branch, not its live tip', () => {
    const { read, fork } = baselineRead(true);
    expect(read).toContain(`coverage-baseline.json?ref=${fork}`);
  });

  test('with no remote-tracking base branch the base baseline is read at the branch name, with a warning', () => {
    const { read, out } = baselineRead(false);
    expect(read).toContain('coverage-baseline.json?ref=main');
    expect(out).toContain('::warning::V-E2E-01: no merge-base with origin/main');
  });

  test('a 404 on the base ref skips the comparison', () => {
    const r = lint(['ready'], { FAKE_BASE_BASELINE_FAIL: 'HTTP 404' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('pr-lint: OK');
  });
});

// POSIX-only: spawns bash with #!/usr/bin/env bash stubs to execute scripts/pr-lint.sh.
describe.skipIf(IS_WINDOWS)('pr-lint Golden line', () => {
  const files = 'e2e/scenarios/singleton-dispatch/golden/queue.json\ne2e/scenarios/grouped-dispatch/golden/trace.json';

  test('a golden change with no Golden line fails and names each id', () => {
    const r = lint(['ready'], { FAKE_FILES: files });
    expect(r.code).toBe(1);
    expect(r.out).toContain("scenario 'singleton-dispatch'");
    expect(r.out).toContain("scenario 'grouped-dispatch'");
  });

  test('a Golden line per changed id passes', () => {
    const body = 'Closes #7\nGolden: singleton-dispatch — stacks now\nGolden: grouped-dispatch — one PR per wave';
    const r = lint(['ready'], { FAKE_FILES: files, FAKE_BODY: body });
    expect(r.code).toBe(0);
    expect(r.out).toContain('pr-lint: OK');
  });

  test('a PR that changes no golden needs no Golden line', () => {
    expect(lint(['ready'], { FAKE_FILES: 'scripts/x.ts' }).code).toBe(0);
  });
});

// POSIX-only: spawns bash with #!/usr/bin/env bash stubs to execute scripts/pr-lint.sh.
describe.skipIf(IS_WINDOWS)('pr-lint review trace', () => {
  const DOC = 'documentation/reviews/review-fix-x-a-title.md';

  test('a PR without the review document is warned with its path, and does not fail', () => {
    const r = lint(['ready'], { FAKE_FILES: 'scripts/x.ts' });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`::warning::Review trace: no review document (${DOC})`);
  });

  test.each([
    ['carries the document', { FAKE_FILES: `scripts/x.ts\n${DOC}` }],
    ['says why there is none', { FAKE_BODY: 'Closes #7\nReview: skipped, a one-line typo' }],
    ['updates a dependency', { FAKE_HEAD: 'dependabot/npm_and_yarn/zod-12' }],
    ['cuts a release', { FAKE_HEAD: 'claude/release-v0.34.0' }],
  ])('no warning for a PR that %s', (_name, env) => {
    const r = lint(['ready'], env);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('Review trace');
  });

  test.each([
    ['only deletes the document', { FAKE_REMOVED: DOC }],
    ['has a branch about releases', { FAKE_HEAD: 'claude/release-notes' }],
  ])('a PR that %s is warned', (_name, env) => {
    expect(lint(['ready'], env).out).toContain('::warning::Review trace: no review document');
  });

  // From the switch date a PR past its review and without the document fails; one still waiting for it does not.
  const FROM = '2026-12-30';
  const PENDING = 'review:pending';

  test('an issue whose title cannot be read is named, not passed in silence', () => {
    const r = lint(['ready'], { FAKE_TITLE_FAIL: '1', REVIEW_TRACE_TODAY: FROM });
    expect(r.code).toBe(0);
    expect(r.out).toContain('::warning::Review trace: could not read the title of #7');
  });

  test('before the switch date a PR past its review is still only warned', () => {
    const r = lint(['ready'], { FAKE_FILES: 'scripts/x.ts', REVIEW_TRACE_TODAY: '2026-12-29' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('::warning::Review trace: no review document');
  });

  test('from the switch date a PR past its review without the document or a reason fails and names the path', () => {
    const r = lint(['ready'], { FAKE_FILES: 'scripts/x.ts', REVIEW_TRACE_TODAY: FROM });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`::error::Review trace: no review document (${DOC})`);
    expect(r.out).not.toContain('pr-lint: OK');
  });

  test('the default switch date is 2026-12-30', () => {
    expect(lint(['ready'], { REVIEW_TRACE_TODAY: '2026-12-29' }).code).toBe(0);
    expect(lint(['ready'], { REVIEW_TRACE_TODAY: '2027-01-15' }).code).toBe(1);
  });

  test('REVIEW_TRACE_FAIL_FROM moves the switch date', () => {
    const env = { REVIEW_TRACE_TODAY: '2026-12-30', REVIEW_TRACE_FAIL_FROM: '2027-02-01' };
    expect(lint(['ready'], env).code).toBe(0);
    expect(lint(['ready'], { ...env, REVIEW_TRACE_TODAY: '2027-02-01' }).code).toBe(1);
  });

  test('a PR still waiting for its review does not fail after the switch date, and is told why', () => {
    const r = lint(['ready'], { FAKE_PR_LABELS: `${PENDING}\nai-review:LGTM`, REVIEW_TRACE_TODAY: FROM });
    expect(r.code).toBe(0);
    expect(r.out).toContain('::warning::Review trace: no review document');
    expect(r.out).toContain(PENDING);
  });

  test('a label that only starts like the pending one does not exempt', () => {
    expect(lint(['ready'], { FAKE_PR_LABELS: 'review:pending-x', REVIEW_TRACE_TODAY: FROM }).code).toBe(1);
  });

  test.each([
    ['carries the document', { FAKE_FILES: `scripts/x.ts\n${DOC}` }],
    ['says why there is none', { FAKE_BODY: 'Closes #7\nReview: skipped, a one-line typo' }],
    ['updates a dependency', { FAKE_HEAD: 'renovate/zod-4.x' }],
    ['cuts a release', { FAKE_HEAD: 'claude/release-v0.34.0' }],
  ])('from the switch date a PR that %s passes', (_name, env) => {
    const r = lint(['ready'], { ...env, REVIEW_TRACE_TODAY: FROM });
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('Review trace');
  });

  test('a coding-agent branch opened by a bot is not exempt', () => {
    for (const head of ['claude/issue-7', 'antigravity/issue-7', 'codex/issue-7']) {
      expect(lint(['ready'], { FAKE_HEAD: head, REVIEW_TRACE_TODAY: FROM }).code).toBe(1);
    }
  });

  test('a PR that only deletes the document fails from the switch date', () => {
    expect(lint(['ready'], { FAKE_REMOVED: DOC, REVIEW_TRACE_TODAY: FROM }).code).toBe(1);
  });

  // The campaign loop (phase-loop.md § Merge protocol 2.5-2.7): the PR waits for its review with the label, CI is green, the
  // promotion push adds the document, and only then does the label come off. Every head along the way must pass pr-lint.
  test('the promotion push and the check runs after it reach a merge', () => {
    const at = { REVIEW_TRACE_TODAY: FROM };
    // Opened by the lane claim: label on, no document yet. CI is green, so the campaign can promote.
    expect(lint(['ready'], { ...at, FAKE_PR_LABELS: PENDING, FAKE_FILES: 'scripts/x.ts' }).code).toBe(0);
    // The promotion push carries the document while the label is still on.
    expect(lint(['ready'], { ...at, FAKE_PR_LABELS: PENDING, FAKE_FILES: `scripts/x.ts\n${DOC}` }).code).toBe(0);
    // The label comes off after the push; the document is there, so the run for `unlabeled` passes too.
    const r = lint(['ready'], { ...at, FAKE_PR_LABELS: '', FAKE_FILES: `scripts/x.ts\n${DOC}` });
    expect(r.code).toBe(0);
    expect(r.out).toContain('pr-lint: OK');
  });

  test('the run for `opened` only warns: the lane claim adds the label with GITHUB_TOKEN, which fires no `labeled` run', () => {
    const r = lint(['ready'], { REVIEW_TRACE_TODAY: FROM, PR_EVENT_ACTION: 'opened' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('::warning::Review trace: no review document');
    expect(lint(['ready'], { REVIEW_TRACE_TODAY: FROM, PR_EVENT_ACTION: 'synchronize' }).code).toBe(1);
  });

  test.each(['soon', '2027-1-5', '2027-01-05T00:00', ''])('a malformed REVIEW_TRACE_FAIL_FROM (%p) falls back to 2026-12-30', (bad) => {
    expect(lint(['ready'], { REVIEW_TRACE_TODAY: '2026-12-29', REVIEW_TRACE_FAIL_FROM: bad }).code).toBe(0);
    expect(lint(['ready'], { REVIEW_TRACE_TODAY: FROM, REVIEW_TRACE_FAIL_FROM: bad }).code).toBe(1);
  });

  test('taking the label off before the document is pushed fails, which is why the order is fixed', () => {
    expect(lint(['ready'], { REVIEW_TRACE_TODAY: FROM, FAKE_PR_LABELS: '', FAKE_FILES: 'scripts/x.ts' }).code).toBe(1);
  });
});

// POSIX-only: spawns bash with #!/usr/bin/env bash stubs to execute scripts/pr-lint.sh.
describe.skipIf(IS_WINDOWS)('pr-lint Hook-verdict line', () => {
  const FLIP = 'env-deny-nested-upper: verdict changed deny->allow';
  const patterns = 'templates/hooks/pretooluse/patterns/file-patterns.json';

  test('a patterns change that flips a verdict with no Hook-verdict line fails and names the record', () => {
    const r = lint(['ready'], { FAKE_FILES: patterns, FAKE_HOOK_OUT: FLIP });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`Hook-verdict: ${FLIP}`);
  });

  test('a corpus change is replayed too', () => {
    expect(lint(['ready'], { FAKE_FILES: 'e2e/hook-corpus/records.json', FAKE_HOOK_OUT: FLIP }).code).toBe(1);
  });

  test('the same change with the Hook-verdict line in the body passes', () => {
    const body = 'Closes #7\nHook-verdict: env-deny-nested-upper deny->allow - flag dropped on purpose';
    const r = lint(['ready'], { FAKE_FILES: patterns, FAKE_HOOK_OUT: FLIP, FAKE_BODY: body });
    expect(r.code).toBe(0);
    expect(r.out).toContain('pr-lint: OK');
  });

  test('the replay is given the base ref and the PR body file', () => {
    const body = 'Closes #7\nHook-verdict: env-deny-nested-upper deny->allow - flag dropped on purpose';
    expect(lint(['ready'], { FAKE_FILES: patterns, FAKE_BODY: body, FAKE_HOOK_OUT: FLIP }).code).toBe(0);
  });

  test('a PR touching neither the patterns nor the corpus skips the replay', () => {
    expect(lint(['ready'], { FAKE_FILES: 'scripts/x.ts', FAKE_HOOK_OUT: FLIP }).code).toBe(0);
  });
});

// POSIX-only: spawns bash with #!/usr/bin/env bash stubs to execute scripts/pr-lint.sh.
describe.skipIf(IS_WINDOWS)('pr-lint per-issue gh api caching', () => {
  const DOC = 'documentation/reviews/review-fix-x-a-title.md';
  const issueCalls = (logPath: string, n: number) =>
    fs
      .readFileSync(logPath, 'utf8')
      .split('\n')
      .filter((line) => new RegExp(`repos/o/r/issues/${n}(\\s|$)`).test(line));

  test('a PR closing one issue calls gh api repos/.../issues/<n> at most once across ready-label and review-trace checks', () => {
    const log = path.join(dir, 'gh-single.log');
    const r = lint(['ready'], {
      GH_LOG: log,
      READY_LABEL: 'ready',
      FAKE_FILES: `scripts/x.ts\n${DOC}`,
      REVIEW_TRACE_TODAY: '2026-12-30',
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain('pr-lint: OK');
    expect(r.out).not.toContain('Review trace');
    expect(issueCalls(log, 7)).toHaveLength(1);
  });

  test('a group PR closing multiple issues calls gh api repos/.../issues/<n> once per issue while checking both labels and titles', () => {
    const log = path.join(dir, 'gh-group.log');
    const r = lint(['ready'], {
      GH_LOG: log,
      READY_LABEL: 'ready',
      FAKE_BODY: 'Closes #1\nCloses #2',
      FAKE_COMMITS: 'feat: a\n\nCloses #1\nfeat: b\n\nCloses #2',
      FAKE_FILES: 'scripts/x.ts',
      REVIEW_TRACE_TODAY: '2026-12-23',
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`::warning::Review trace: no review document (${DOC} or ${DOC})`);
    expect(issueCalls(log, 1)).toHaveLength(1);
    expect(issueCalls(log, 2)).toHaveLength(1);
  });

  test('a PR linked via Part of #N (closing=0) fetches the referenced issue once for review trace', () => {
    const log = path.join(dir, 'gh-ref.log');
    const r = lint(['ready'], {
      GH_LOG: log,
      READY_LABEL: 'ready',
      FAKE_BODY: 'Part of #7',
      FAKE_FILES: `scripts/x.ts\n${DOC}`,
      REVIEW_TRACE_TODAY: '2026-12-30',
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain('pr-lint: OK');
    expect(r.out).not.toContain('Review trace');
    expect(issueCalls(log, 7)).toHaveLength(1);
  });

  test('a failed gh api lookup in the ready-label check stops the lint', () => {
    const r = lint(['ready'], { READY_LABEL: 'ready', FAKE_ISSUE_FAIL: '1' });
    expect(r.code).not.toBe(0);
    expect(r.out).not.toContain('pr-lint: OK');
  });

  test('a failed gh api lookup during review trace (when READY_LABEL is unset) still emits the warning', () => {
    const r = lint(['ready'], {
      READY_LABEL: '',
      FAKE_ISSUE_FAIL: '1',
      REVIEW_TRACE_TODAY: '2026-12-30',
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain('::warning::Review trace: could not read the title of #7');
  });

  test('a failed gh api lookup for a Part of #N ref during review trace still emits the warning', () => {
    const r = lint(['ready'], {
      READY_LABEL: 'ready',
      FAKE_BODY: 'Part of #7',
      FAKE_ISSUE_FAIL: '1',
      REVIEW_TRACE_TODAY: '2026-12-30',
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain('::warning::Review trace: could not read the title of #7');
  });
});
