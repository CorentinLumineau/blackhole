import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { IS_WINDOWS } from './lib/test-fixtures.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const SCRIPT = path.resolve(import.meta.dir, 'green-tree-pr-check.sh');
const ACTION_YML = path.join(REPO_ROOT, '.github', 'actions', 'green-tree', 'action.yml');
const VERIFY_YML = path.join(REPO_ROOT, '.github', 'workflows', 'verify.yml');

const REPO = 'CorentinLumineau/blackhole';
const HEAD_SHA = '0c393ec2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PR_HEAD_SHA = 'f350f0adbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const HEAD_TREE = 'e388522e946839b28cab1ce897366d6ef01d69fb';
const OTHER_TREE = '5a368571cccccccccccccccccccccccccccccccc';
const CHECK_NAME = 'Protocol Conformance (macos-latest)';

interface FakeFixtures {
  pulls?: unknown;
  pullsExit?: number;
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
  ...overrides,
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'green-tree-pr-check-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fixturesFile = path.join(dir, 'fixtures.json');
  outputFile = path.join(dir, 'github_output');
  fs.writeFileSync(outputFile, '');

  // Fake `gh` shim that emulates `gh api [--paginate] <endpoint> [--jq <expr>]` against fixtures.json.
  // Applies real `jq` per page when `--jq` is passed, mirroring GitHub CLI pagination behavior.
  fs.writeFileSync(
    path.join(bin, 'gh'),
    `#!/usr/bin/env bash
set -euo pipefail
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
    rc=$(jq -r '.pullsExit // 0' "$FAKE_FIXTURES")
    [ "$rc" -eq 0 ] || exit "$rc"
    payload=$(jq -c '.pulls // []' "$FAKE_FIXTURES")
    apply_jq "$payload"
    ;;
  *"/git/commits/"*)
    sha="\${endpoint##*/git/commits/}"
    sha="\${sha%%\\?*}"
    entry=$(jq -c --arg sha "$sha" '.commits[$sha] // empty' "$FAKE_FIXTURES")
    [ -n "$entry" ] || exit 1
    rc=$(jq -r '.__exit // 0' <<<"$entry")
    [ "$rc" -eq 0 ] || exit "$rc"
    apply_jq "$entry"
    ;;
  *"/check-runs"*)
    tmp="\${endpoint#*/commits/}"
    sha="\${tmp%%/check-runs*}"
    entry=$(jq -c --arg sha "$sha" '.checkRunPages[$sha] // empty' "$FAKE_FIXTURES")
    [ -n "$entry" ] || exit 1
    if jq -e 'type == "object" and has("__exit")' <<<"$entry" >/dev/null 2>&1; then
      exit "$(jq -r '.__exit' <<<"$entry")"
    fi
    if [ "$paginate" -eq 1 ]; then
      while IFS= read -r page; do
        [ -n "$page" ] || continue
        apply_jq "$page"
      done < <(jq -c '.[]' <<<"$entry")
    else
      page=$(jq -c '.[0]' <<<"$entry")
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
  fs.writeFileSync(fixturesFile, JSON.stringify(fixtures));
  fs.writeFileSync(outputFile, '');
  const env: Record<string, string> = {
    PATH: `${path.join(dir, 'bin')}:${process.env.PATH ?? ''}`,
    FAKE_FIXTURES: fixturesFile,
    GH_TOKEN: 'test-token',
    REPO,
    HEAD_SHA,
    HEAD_TREE,
    CHECK_NAME,
    GITHUB_OUTPUT: outputFile,
  };
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const r = Bun.spawnSync(['bash', SCRIPT], { cwd: REPO_ROOT, env });
  return {
    code: r.exitCode,
    stdout: r.stdout.toString().trim(),
    stderr: r.stderr.toString().trim(),
    githubOutput: fs.readFileSync(outputFile, 'utf-8').trim(),
  };
};

// POSIX-only: spawns bash with #!/usr/bin/env bash stubs to execute scripts/green-tree-pr-check.sh.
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
    expect(r.stderr).toContain(`green-tree: hit via PR #2373 (${PR_HEAD_SHA}) check '${CHECK_NAME}' for tree ${HEAD_TREE}`);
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
    expect(actionYaml).toContain('token:');
    expect(actionYaml).toContain("inputs.mode == 'check' && steps.restore.outputs.cache-hit != 'true' && github.event_name == 'push' && inputs.check_name != '' && inputs.token != ''");
    expect(actionYaml).toContain('bash scripts/green-tree-pr-check.sh');
    expect(actionYaml).toContain("value: ${{ (steps.restore.outputs.cache-hit == 'true' || steps.pr_check.outputs.hit == 'true') && 'true' || 'false' }}");
  });

  test.each([
    ['verify', 'Protocol Conformance (${{ matrix.os }})'],
    ['verify-macos', 'Protocol Conformance (macos-latest)'],
    ['claude-plugin-validate', 'Claude Plugin Validate (ubuntu-latest)'],
  ])('%s passes its exact job name as check_name, passes github.token, and declares read-only permissions', (job, expectedCheckName) => {
    const block = jobBlock(job);
    expect(block).toContain(`name: ${expectedCheckName}`);
    expect(block).toContain(`check_name: ${expectedCheckName}`);
    expect(block).toContain('token: ${{ github.token }}');
    expect(block).toMatch(/^ {4}permissions:\n {6}contents: read\n {6}checks: read\n {6}pull-requests: read$/m);
  });
});
