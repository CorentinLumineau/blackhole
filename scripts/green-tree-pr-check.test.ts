import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { classifyMergeRisk } from './lib/merge-gate/merge-risk.ts';
import { IS_WINDOWS } from './lib/test-fixtures.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const SCRIPT = path.join(REPO_ROOT, '.github', 'actions', 'green-tree', 'green-tree-pr-check.sh');
const ACTION_YML = path.join(REPO_ROOT, '.github', 'actions', 'green-tree', 'action.yml');
const VERIFY_YML = path.join(REPO_ROOT, '.github', 'workflows', 'verify.yml');

const BASH = Bun.which('bash') ?? 'bash';
const REPO = 'CorentinLumineau/blackhole';
const HEAD_SHA = '0c393ec2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PR_HEAD_SHA = 'f350f0adbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const HEAD_TREE = 'e388522e946839b28cab1ce897366d6ef01d69fb';
const OTHER_TREE = '5a368571cccccccccccccccccccccccccccccccc';
const CHECK_NAME = 'Protocol Conformance (macos-latest)';
const VERIFY_PATH = '.github/workflows/verify.yml';
const WORKFLOW_REF = `${REPO}/${VERIFY_PATH}@refs/heads/main`;
const VERIFY_SUITE = 900;
const OTHER_SUITE = 901;

interface FakeFixtures {
  pulls?: unknown;
  /** REST pages for `/commits/<sha>/pulls`; overrides `pulls` when set. */
  pullsPages?: unknown[][];
  pullsExit?: number;
  /** REST pages for `/actions/runs?head_sha=<sha>`; defaults to one verify.yml run for PR_HEAD_SHA. */
  workflowRunPages?: Record<string, Array<{ total_count: number; workflow_runs: unknown[] }> | { __exit: number }>;
  commits?: Record<string, { tree: { sha: string } } | { __exit: number }>;
  /** Array of REST pages for `/check-runs`; each page is `{ total_count, check_runs }`. */
  checkRunPages?: Record<string, Array<{ total_count: number; check_runs: unknown[] }> | { __exit: number }>;
}

let dir: string;
let fixturesFile: string;
let outputFile: string;

const makePr = (overrides: Record<string, unknown> = {}) => ({
  number: 2373,
  merged_at: '2026-04-12T10:00:00Z',
  merge_commit_sha: HEAD_SHA,
  head: { sha: PR_HEAD_SHA, repo: { full_name: REPO } },
  base: { repo: { full_name: REPO } },
  ...overrides,
});

const makeRun = (overrides: Record<string, unknown> = {}) => ({
  id: 100,
  name: CHECK_NAME,
  status: 'completed',
  conclusion: 'success',
  completed_at: '2026-04-12T09:55:00Z',
  app: { slug: 'github-actions' },
  check_suite: { id: VERIFY_SUITE },
  ...overrides,
});

const makeWorkflowRun = (overrides: Record<string, unknown> = {}) => ({
  id: 5000,
  name: 'Verify',
  path: VERIFY_PATH,
  event: 'pull_request',
  check_suite_id: VERIFY_SUITE,
  repository: { full_name: REPO },
  ...overrides,
});

const prCheckRuns = (runs: unknown[]) => ({ [PR_HEAD_SHA]: [{ total_count: runs.length, check_runs: runs }] });
const prWorkflowRuns = (runs: unknown[]) => ({ [PR_HEAD_SHA]: [{ total_count: runs.length, workflow_runs: runs }] });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'green-tree-pr-check-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fixturesFile = path.join(dir, 'fixtures.json');
  outputFile = path.join(dir, 'github_output');
  fs.writeFileSync(outputFile, '');

  // Fake `gh` shim that emulates `gh api [--paginate] <endpoint> [--jq <expr>]` against fixtures.json.
  // Applies `jq` from PATH in apply_jq (so CRLF jq wrappers exercise `gh api --jq`), while pinning
  // internal fixture-parsing/control-flow calls to the real `jq` so macOS /bin/bash 3.2.57 never sees
  // CRLF on integer exit codes.
  const realJq = Bun.which('jq') ?? 'jq';
  fs.writeFileSync(
    path.join(bin, 'gh'),
    `#!/usr/bin/env bash
set -euo pipefail
REAL_JQ=${JSON.stringify(realJq)}
if [ "\${1:-}" != "api" ]; then
  echo "unexpected gh subcommand: \${1:-}" >&2
  exit 2
fi
shift
paginate=0
jq_expr=""
endpoint=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --paginate) paginate=1; shift ;;
    --jq|-q) jq_expr="$2"; shift 2 ;;
    *) endpoint="$1"; shift ;;
  esac
done
[ -n "\${FAKE_GH_LOG:-}" ] && printf '%s\\n' "$endpoint" >>"$FAKE_GH_LOG"

apply_jq() {
  local payload="$1"
  if [ -n "$jq_expr" ]; then
    jq -r "$jq_expr" <<<"$payload"
  else
    printf '%s\\n' "$payload"
  fi
}

case "$endpoint" in
  *"/commits/"*"/pulls"*)
    rc=$("$REAL_JQ" -r '.pullsExit // 0' "$FAKE_FIXTURES")
    [ "$rc" -eq 0 ] || exit "$rc"
    if "$REAL_JQ" -e 'has("pullsPages")' "$FAKE_FIXTURES" >/dev/null; then
      while IFS= read -r page; do
        apply_jq "$page"
        [ "$paginate" -eq 1 ] || break
      done < <("$REAL_JQ" -c '.pullsPages[]' "$FAKE_FIXTURES")
    else
      payload=$("$REAL_JQ" -c '.pulls // []' "$FAKE_FIXTURES")
      apply_jq "$payload"
    fi
    ;;
  *"/actions/runs?"*)
    sha="\${endpoint#*head_sha=}"
    sha="\${sha%%&*}"
    entry=$("$REAL_JQ" -c --arg sha "$sha" '.workflowRunPages[$sha] // empty' "$FAKE_FIXTURES")
    [ -n "$entry" ] || exit 1
    if "$REAL_JQ" -e 'type == "object" and has("__exit")' <<<"$entry" >/dev/null 2>&1; then
      exit "$("$REAL_JQ" -r '.__exit' <<<"$entry")"
    fi
    while IFS= read -r page; do
      [ -n "$page" ] || continue
      apply_jq "$page"
      [ "$paginate" -eq 1 ] || break
    done < <("$REAL_JQ" -c '.[]' <<<"$entry")
    ;;
  *"/git/commits/"*)
    sha="\${endpoint##*/git/commits/}"
    sha="\${sha%%\\?*}"
    entry=$("$REAL_JQ" -c --arg sha "$sha" '.commits[$sha] // empty' "$FAKE_FIXTURES")
    [ -n "$entry" ] || exit 1
    rc=$("$REAL_JQ" -r '.__exit // 0' <<<"$entry")
    [ "$rc" -eq 0 ] || exit "$rc"
    apply_jq "$entry"
    ;;
  *"/check-runs"*)
    tmp="\${endpoint#*/commits/}"
    sha="\${tmp%%/check-runs*}"
    entry=$("$REAL_JQ" -c --arg sha "$sha" '.checkRunPages[$sha] // empty' "$FAKE_FIXTURES")
    [ -n "$entry" ] || exit 1
    if "$REAL_JQ" -e 'type == "object" and has("__exit")' <<<"$entry" >/dev/null 2>&1; then
      exit "$("$REAL_JQ" -r '.__exit' <<<"$entry")"
    fi
    if [ "$paginate" -eq 1 ]; then
      while IFS= read -r page; do
        [ -n "$page" ] || continue
        apply_jq "$page"
      done < <("$REAL_JQ" -c '.[]' <<<"$entry")
    else
      page=$("$REAL_JQ" -c '.[0]' <<<"$entry")
      apply_jq "$page"
    fi
    ;;
  *)
    echo "unexpected endpoint: $endpoint" >&2
    exit 1
    ;;
esac
`,
    { mode: 0o755 },
  );
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const runCheck = (fixtures: FakeFixtures, envOverrides: Record<string, string | undefined> = {}) => {
  const withDefaults = { workflowRunPages: prWorkflowRuns([makeWorkflowRun()]), ...fixtures };
  fs.writeFileSync(fixturesFile, JSON.stringify(withDefaults));
  fs.writeFileSync(outputFile, '');
  const env: Record<string, string> = {
    PATH: `${path.join(dir, 'bin')}:${process.env.PATH ?? ''}`,
    FAKE_FIXTURES: fixturesFile,
    GH_TOKEN: 'test-token',
    REPO,
    HEAD_SHA,
    HEAD_TREE,
    CHECK_NAME,
    WORKFLOW_REF,
    GITHUB_OUTPUT: outputFile,
  };
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const r = Bun.spawnSync([BASH, SCRIPT], { cwd: REPO_ROOT, env });
  return {
    code: r.exitCode,
    stdout: r.stdout.toString().trim(),
    stderr: r.stderr.toString().trim(),
    githubOutput: fs.readFileSync(outputFile, 'utf-8').trim(),
  };
};

// POSIX-only: spawns bash with #!/usr/bin/env bash stubs to execute .github/actions/green-tree/green-tree-pr-check.sh.
describe.skipIf(IS_WINDOWS)('green-tree-pr-check.sh', () => {
  test('exact tree match + latest github-actions check-run success -> hit=true (PR #2373 shape)', () => {
    const r = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: { [PR_HEAD_SHA]: [{ total_count: 1, check_runs: [makeRun()] }] },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=true');
    expect(r.githubOutput).toBe('hit=true');
    expect(r.stderr).toContain(`green-tree: hit via PR #2373 (${PR_HEAD_SHA}) check '${CHECK_NAME}' of ${VERIFY_PATH} for tree ${HEAD_TREE}`);
  });

  test('tree mismatch -> hit=false (PR #2372 shape: main moved before merge)', () => {
    const r = runCheck({
      pulls: [makePr({ number: 2372 })],
      commits: { [PR_HEAD_SHA]: { tree: { sha: OTHER_TREE } } },
      checkRunPages: { [PR_HEAD_SHA]: [{ total_count: 1, check_runs: [makeRun()] }] },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('fork PR (head.repo.full_name != REPO) -> hit=false', () => {
    const r = runCheck({
      pulls: [makePr({ head: { sha: PR_HEAD_SHA, repo: { full_name: 'attacker/blackhole' } } })],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: { [PR_HEAD_SHA]: [{ total_count: 1, check_runs: [makeRun()] }] },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('base.repo.full_name != REPO -> hit=false', () => {
    const r = runCheck({
      pulls: [makePr({ base: { repo: { full_name: 'other/blackhole' } } })],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: { [PR_HEAD_SHA]: [{ total_count: 1, check_runs: [makeRun()] }] },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('unmerged PR (merged_at: null) -> hit=false', () => {
    const r = runCheck({
      pulls: [makePr({ merged_at: null })],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: { [PR_HEAD_SHA]: [{ total_count: 1, check_runs: [makeRun()] }] },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('different merge_commit_sha -> hit=false', () => {
    const r = runCheck({
      pulls: [makePr({ merge_commit_sha: 'ffffffffffffffffffffffffffffffffffffffff' })],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: { [PR_HEAD_SHA]: [{ total_count: 1, check_runs: [makeRun()] }] },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('latest check-run failure after an earlier success on the same SHA -> hit=false', () => {
    const r = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: {
        [PR_HEAD_SHA]: [
          {
            total_count: 2,
            check_runs: [
              makeRun({ id: 101, conclusion: 'success', completed_at: '2026-04-12T09:50:00Z' }),
              makeRun({ id: 102, conclusion: 'failure', completed_at: '2026-04-12T09:55:00Z' }),
            ],
          },
        ],
      },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('tie-breaks equal completed_at by id so a higher-id failure overrides an earlier success', () => {
    const r = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: {
        [PR_HEAD_SHA]: [
          {
            total_count: 2,
            check_runs: [
              makeRun({ id: 202, conclusion: 'failure', completed_at: '2026-04-12T09:55:00Z' }),
              makeRun({ id: 201, conclusion: 'success', completed_at: '2026-04-12T09:55:00Z' }),
            ],
          },
        ],
      },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('latest check-run cancelled after an earlier success -> hit=true (cancelled re-run ignored)', () => {
    const r = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: {
        [PR_HEAD_SHA]: [
          {
            total_count: 2,
            check_runs: [
              makeRun({ id: 101, conclusion: 'success', completed_at: '2026-04-12T09:50:00Z' }),
              makeRun({ id: 102, conclusion: 'cancelled', completed_at: '2026-04-12T09:55:00Z' }),
            ],
          },
        ],
      },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=true');
    expect(r.githubOutput).toBe('hit=true');
  });

  test('check-run still in_progress -> hit=false (PR #2374 macOS shape)', () => {
    const r = runCheck({
      pulls: [makePr({ number: 2374 })],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: {
        [PR_HEAD_SHA]: [
          {
            total_count: 2,
            check_runs: [
              makeRun({ id: 101, name: 'Protocol Conformance (ubuntu-latest)', status: 'completed', conclusion: 'success' }),
              makeRun({ id: 102, name: CHECK_NAME, status: 'in_progress', conclusion: null, completed_at: null }),
            ],
          },
        ],
      },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('non-github-actions app (e.g. third-party) -> hit=false', () => {
    const r = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: {
        [PR_HEAD_SHA]: [
          { total_count: 1, check_runs: [makeRun({ app: { slug: 'third-party' } })] },
        ],
      },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('gh api failures fail safe (hit=false, exit 0)', () => {
    const pullsErr = runCheck({ pullsExit: 1 });
    expect(pullsErr.code).toBe(0);
    expect(pullsErr.stdout).toBe('hit=false');
    expect(pullsErr.githubOutput).toBe('hit=false');

    const commitErr = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { __exit: 1 } },
    });
    expect(commitErr.code).toBe(0);
    expect(commitErr.stdout).toBe('hit=false');
    expect(commitErr.githubOutput).toBe('hit=false');

    const runsErr = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: { [PR_HEAD_SHA]: { __exit: 1 } },
    });
    expect(runsErr.code).toBe(0);
    expect(runsErr.stdout).toBe('hit=false');
    expect(runsErr.githubOutput).toBe('hit=false');
  });

  test('missing required env var or malformed pulls response fails safe (hit=false, exit 0)', () => {
    const missing = runCheck({}, { CHECK_NAME: undefined });
    expect(missing.code).toBe(0);
    expect(missing.stdout).toBe('hit=false');
    expect(missing.githubOutput).toBe('hit=false');

    const malformed = runCheck({ pulls: { message: 'Not Found' } });
    expect(malformed.code).toBe(0);
    expect(malformed.stdout).toBe('hit=false');
    expect(malformed.githubOutput).toBe('hit=false');
  });

  test('multi-page check-runs pagination merges pages cleanly before choosing latest', () => {
    const hitAcrossPages = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: {
        [PR_HEAD_SHA]: [
          {
            total_count: 2,
            check_runs: [
              makeRun({ id: 101, name: 'Protocol Conformance (ubuntu-latest)', conclusion: 'success' }),
            ],
          },
          {
            total_count: 2,
            check_runs: [
              makeRun({ id: 102, name: CHECK_NAME, conclusion: 'success', completed_at: '2026-04-12T09:56:00Z' }),
            ],
          },
        ],
      },
    });
    expect(hitAcrossPages.code).toBe(0);
    expect(hitAcrossPages.stdout).toBe('hit=true');
    expect(hitAcrossPages.githubOutput).toBe('hit=true');

    // Page 1 has an earlier success, page 2 has a later failure -> must MISS!
    const failureOnPage2 = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: {
        [PR_HEAD_SHA]: [
          {
            total_count: 2,
            check_runs: [
              makeRun({ id: 101, conclusion: 'success', completed_at: '2026-04-12T09:50:00Z' }),
            ],
          },
          {
            total_count: 2,
            check_runs: [
              makeRun({ id: 102, conclusion: 'failure', completed_at: '2026-04-12T09:58:00Z' }),
            ],
          },
        ],
      },
    });
    expect(failureOnPage2.code).toBe(0);
    expect(failureOnPage2.stdout).toBe('hit=false');
    expect(failureOnPage2.githubOutput).toBe('hit=false');
  });

  test('same-named successful check from another workflow does NOT hit when verify.yml has none', () => {
    const r = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      workflowRunPages: prWorkflowRuns([
        makeWorkflowRun(),
        makeWorkflowRun({ id: 5001, name: 'Impostor', path: '.github/workflows/impostor.yml', check_suite_id: OTHER_SUITE }),
      ]),
      checkRunPages: prCheckRuns([makeRun({ id: 300, check_suite: { id: OTHER_SUITE } })]),
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('a newer same-named success from another workflow cannot override a verify.yml failure', () => {
    const r = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      workflowRunPages: prWorkflowRuns([
        makeWorkflowRun(),
        makeWorkflowRun({ id: 5001, path: '.github/workflows/impostor.yml', check_suite_id: OTHER_SUITE }),
      ]),
      checkRunPages: prCheckRuns([
        makeRun({ id: 301, conclusion: 'failure', completed_at: '2026-04-12T09:50:00Z' }),
        makeRun({ id: 302, conclusion: 'success', completed_at: '2026-04-12T09:59:00Z', check_suite: { id: OTHER_SUITE } }),
      ]),
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
  });

  test('a verify.yml-path workflow run reported for another repository is ignored', () => {
    const r = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      workflowRunPages: prWorkflowRuns([makeWorkflowRun({ repository: { full_name: 'attacker/blackhole' } })]),
      checkRunPages: prCheckRuns([makeRun()]),
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
  });

  test('a check-run with no check_suite is ignored', () => {
    const r = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: prCheckRuns([makeRun({ check_suite: undefined })]),
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
  });

  test('workflow runs API failure fails safe (hit=false, exit 0)', () => {
    const r = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      workflowRunPages: { [PR_HEAD_SHA]: { __exit: 1 } },
      checkRunPages: prCheckRuns([makeRun()]),
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('verify.yml run found only on a later workflow-runs page still hits', () => {
    const r = runCheck({
      pulls: [makePr()],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      workflowRunPages: {
        [PR_HEAD_SHA]: [
          { total_count: 2, workflow_runs: [makeWorkflowRun({ id: 5001, path: '.github/workflows/pr-lint.yml', check_suite_id: OTHER_SUITE })] },
          { total_count: 2, workflow_runs: [makeWorkflowRun()] },
        ],
      },
      checkRunPages: prCheckRuns([makeRun()]),
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=true');
  });

  test.each([
    ['other repository', `attacker/blackhole/${VERIFY_PATH}@refs/heads/main`],
    ['not a workflow file', `${REPO}/scripts/verify.yml@refs/heads/main`],
    ['no ref suffix', `${REPO}/${VERIFY_PATH}`],
  ])('WORKFLOW_REF from %s fails safe (hit=false)', (_label, workflowRef) => {
    const r = runCheck(
      {
        pulls: [makePr()],
        commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
        checkRunPages: prCheckRuns([makeRun()]),
      },
      { WORKFLOW_REF: workflowRef },
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('commit-to-pulls lookup paginates: the matching merged PR on page 2 still hits', () => {
    const r = runCheck({
      pullsPages: [
        [makePr({ number: 1, merge_commit_sha: 'ffffffffffffffffffffffffffffffffffffffff' })],
        [makePr()],
      ],
      commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
      checkRunPages: prCheckRuns([makeRun()]),
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=true');
  });

  test('missing gh on PATH fails safe so the self-hosted runner never skips', () => {
    const jqOnly = path.join(dir, 'jq-only');
    fs.mkdirSync(jqOnly);
    fs.symlinkSync(Bun.which('jq') ?? '/usr/bin/jq', path.join(jqOnly, 'jq'));
    const r = runCheck(
      {
        pulls: [makePr()],
        commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
        checkRunPages: prCheckRuns([makeRun()]),
      },
      { PATH: jqOnly },
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
  });

  test('CRLF jq output on empty suite_ids logs no-workflow-run and skips check-runs lookup', () => {
    const realJq = Bun.which('jq');
    expect(realJq).toBeTruthy();
    const crlfBin = path.join(dir, 'crlf-bin');
    fs.mkdirSync(crlfBin);
    // Simulate Windows jq.exe emitting CRLF line endings.
    fs.writeFileSync(
      path.join(crlfBin, 'jq'),
      `#!/usr/bin/env bash
set -euo pipefail
"${realJq}" "$@" | awk '{ printf "%s\\r\\n", $0 }'
`,
      { mode: 0o755 },
    );
    const ghLog = path.join(dir, 'gh.log');
    const r = runCheck(
      {
        pulls: [makePr()],
        commits: { [PR_HEAD_SHA]: { tree: { sha: HEAD_TREE } } },
        workflowRunPages: prWorkflowRuns([
          makeWorkflowRun({ id: 5001, path: '.github/workflows/pr-lint.yml', check_suite_id: OTHER_SUITE }),
        ]),
        checkRunPages: prCheckRuns([makeRun()]),
      },
      {
        PATH: `${path.join(dir, 'bin')}:${crlfBin}:${process.env.PATH ?? ''}`,
        FAKE_GH_LOG: ghLog,
      },
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('hit=false');
    expect(r.githubOutput).toBe('hit=false');
    expect(r.stderr).toContain(`green-tree: no '${VERIFY_PATH}' workflow run for PR #2373 (${PR_HEAD_SHA})`);
    const endpoints = fs.readFileSync(ghLog, 'utf-8').trim().split('\n');
    expect(endpoints.some((e) => e.includes('/check-runs'))).toBe(false);
  });
});

describe('green-tree push fallback wiring in action.yml and verify.yml', () => {
  const actionYaml = fs.readFileSync(ACTION_YML, 'utf-8');
  const verifyYaml = fs.readFileSync(VERIFY_YML, 'utf-8');

  const jobBlock = (job: string): string => {
    const start = verifyYaml.indexOf(`\n  ${job}:\n`);
    expect(start, job).toBeGreaterThan(-1);
    const rest = verifyYaml.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[A-Za-z][\w-]*:\n/);
    const block = next === -1 ? rest : rest.slice(0, next + 1);
    return block.split(/\n\n+ {2}#/)[0];
  };

  test('green-tree action exposes tree output, gates pr_check on push cache miss, and combines hit outputs', () => {
    expect(actionYaml).toContain('echo "tree=$tree" >> "$GITHUB_OUTPUT"');
    expect(actionYaml).toContain('check_name:');
    expect(actionYaml).not.toMatch(/^ {2}token:/m);
    expect(actionYaml).toContain('GH_TOKEN: ${{ github.token }}');
    expect(actionYaml).toContain('WORKFLOW_REF: ${{ github.workflow_ref }}');
    expect(actionYaml).toContain("inputs.mode == 'check' && steps.restore.outputs.cache-hit != 'true' && github.event_name == 'push' && inputs.check_name != ''");
    expect(actionYaml).toContain('bash "$GITHUB_ACTION_PATH/green-tree-pr-check.sh"');
    expect(actionYaml).toContain("value: ${{ (steps.restore.outputs.cache-hit == 'true' || steps.pr_check.outputs.hit == 'true') && 'true' || 'false' }}");
  });

  test('merge-risk holds changes to the green-tree check script as github-workflows (#3356)', () => {
    const rel = path.relative(REPO_ROOT, SCRIPT).replace(/\\/g, '/');
    expect(rel).toBe('.github/actions/green-tree/green-tree-pr-check.sh');
    expect(fs.existsSync(SCRIPT)).toBe(true);
    const verdict = classifyMergeRisk({
      files: [{ path: rel, status: 'M' }],
      headRef: 'blackhole/issue-3356',
    });
    expect(verdict.low_risk).toBe(false);
    expect(verdict.automerge).toBe(false);
    expect(verdict.reasons).toEqual([{ category: 'github-workflows', paths: [rel] }]);
  });

  test.each([
    ['verify', 'Protocol Conformance (${{ matrix.os }})'],
    ['test-ubuntu', 'Test Suite (ubuntu-latest, shard ${{ matrix.shard }})'],
    ['verify-macos', 'Protocol Conformance (macos-latest)'],
    ['claude-plugin-validate', 'Claude Plugin Validate (ubuntu-latest)'],
  ])('%s passes its exact job name as check_name and declares read-only permissions', (job, expectedCheckName) => {
    const block = jobBlock(job);
    expect(block).toContain(`name: ${expectedCheckName}`);
    expect(block).toContain(`check_name: ${expectedCheckName}`);
    expect(block).not.toContain('token:');
    expect(block).toMatch(/^ {4}permissions:\n {6}contents: read\n {6}actions: read\n {6}checks: read\n {6}pull-requests: read$/m);
  });

  test.each(['verify', 'test-ubuntu', 'verify-macos', 'claude-plugin-validate'])('%s takes a green-tree check that never returns as a miss', (job) => {
    type Step = { id?: string; 'timeout-minutes'?: number; 'continue-on-error'?: boolean };
    const { jobs } = Bun.YAML.parse(verifyYaml) as { jobs: Record<string, { 'timeout-minutes': number; steps: Step[] }> };
    const step = jobs[job].steps.find((s) => s.id === 'green');
    expect(step?.['continue-on-error']).toBe(true);
    expect(step?.['timeout-minutes']).toBeLessThanOrEqual(5);
    expect(step?.['timeout-minutes']).toBeLessThan(jobs[job]['timeout-minutes']);
  });

  test('the Windows job runs the large-answer spec', () => {
    expect(jobBlock('verify')).toMatch(/run: bun test .* scripts\/green-tree-large-answer\.test\.ts/);
  });
});
