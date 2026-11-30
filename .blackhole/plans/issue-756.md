---
issue: #756
plan_base_commit: 23a4038f
track: standard
task_type: bugfix
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
---

# Plan - Issue #756

## Objective
`scripts/lib/test-fixtures.ts` shells out to `git` via `spawnSync` at 11 call sites across
`withTempGitRepo`, `withLinkedWorktree`, and `withRemoteTrackedWorktree`, and never inspects
`status` or `error` on any of them. When a git step fails (as it did in CI for #747 — "Author
identity unknown" on `git commit --allow-empty`), the fixture proceeds against a repo that isn't
in the state the test believes, and the real cause surfaces as an unrelated downstream assertion
failure (or a raw `ENOENT` from `fs.realpathSync` on a worktree that was never created). Add one
shared, throwing status/error check for setup/action calls and one shared, non-throwing
warn-only check for cleanup calls in `finally` blocks, and route all 11 call sites through one
or the other.

**Scope correction (verified against the issue body, not assumed exhaustive)**: the issue's
Summary names only `withTempGitRepo` (1 call) and `withLinkedWorktree` (3 calls) — 4 sites. Grep
of the file shows a third fixture, `withRemoteTrackedWorktree` (lines 187-219), with **7 more**
unchecked `spawnSync` calls (bare-remote init, remote add, initial push, worktree add with
`-b`, the `push()` closure invoked from test bodies, and its own `finally` worktree-remove). The
issue's own AC #1 ("**every** `spawnSync` git call... checks the result") already covers these by
its literal wording, so this plan treats all 11 as in scope — not just the 4 named as examples.

## Touch-Paths
- `scripts/lib/test-fixtures.ts` — add `runGit` (throwing) and `warnGitCleanup` (non-throwing)
  helpers; route all 11 `spawnSync('git', ...)` call sites through one of the two
- `scripts/lib/test-fixtures.test.ts` — add the 3 new tests described below (this is the issue's
  own "its test" scope; `hooks-validate-bash.test.ts` / `hooks-validate-file.test.ts` are
  explicitly Out of scope per the issue body and are read-only regression surfaces here)

## Documentation Impact
None — `scripts/lib/test-fixtures.ts` is an internal `bun:test` fixture kit with no public API,
README, or companion-doc surface. No `ARCHITECTURE.md`/`DESIGN.md`/`documentation/` entry
references it.

## Critical Files
N/A — no pre-existing sensitive touchpoint (database client, auth config, secrets) is touched.
Both Touch-Paths files are test infrastructure.

## Codebase Conventions
| Convention | Where established | How this plan follows it |
|---|---|---|
| `runGit(cwd, args): void` — `spawnSync('git', args, { cwd })`, throw `` `git ${args.join(' ')} failed in ${cwd}: ${stderr}` `` on `status !== 0` | `scripts/hooks-validate-bash.test.ts:726-736` (pre-existing, used by its own worktree-removal-guard regression tests since #532) | Reuse the identical helper name, signature shape, and message wording (V-INT-01) for the new `runGit` in `test-fixtures.ts` — this is not a new pattern, it is the established one, previously undiscovered by `test-fixtures.ts`'s own call sites. Two deltas, both required by issue AC #2 and #4 and absent from the existing local copy: (a) pass `encoding: 'utf-8'` so `stderr` is a string (existing copy calls `.stderr?.toString()` on a Buffer instead — functionally equivalent but this plan's version avoids the optional-chaining `.toString()` since `encoding` makes `stderr` a string outright), and (b) check `result.error` first (spawn-itself failure, e.g. `git` not on PATH) before checking `status` — the existing local copy has no `error` check at all |
| Fixture helpers live in `scripts/lib/test-fixtures.ts`, consumed by `hooks-validate-bash.test.ts` / `hooks-validate-file.test.ts` / `test-fixtures.test.ts` | File header comment, `scripts/lib/test-fixtures.ts:21-23` | New helpers are exported from the same file, alongside the fixtures that use them — no new file |

**Out-of-scope duplication note (not actioned by this plan)**: `hooks-validate-bash.test.ts`'s
local `runGit` (5 lines, under the 10-line `V-DRY-01` BLOCK threshold — `V-DRY-02` WARN
territory at most) becomes a near-duplicate of the new exported `runGit` once this plan lands.
Touching that file is explicitly Out of scope per the issue body ("the tests that were failing —
they were correct throughout"). Left as-is; a follow-up issue to have it `import { runGit } from
'./lib/test-fixtures.ts'` instead is a reasonable small dedup but is not this issue's job
(`V-KISS-01`/`V-SCOPE-01`).

## Execution Strategy & Stop Conditions
- All 59 existing call sites of `withTempGitRepo`/`withLinkedWorktree`/`withRemoteTrackedWorktree`
  across `hooks-validate-bash.test.ts` and `hooks-validate-file.test.ts` were checked (grep,
  Step 3): none has an assertion or comment that depends on a git setup step failing silently —
  every usage assumes the fixture succeeded. If Task 4's full-suite run surfaces a *new* failure
  in either file after this change lands, that failure is by construction a previously-silent git
  setup failure now made visible — **do not loosen the check to make it pass**; diagnose the git
  cause (missing identity, missing binary, locked ref) and fix the actual environment/test
  problem. If a specific failure is proven to be unrelated flakiness (not a real git-setup
  defect), halt and escalate to the user with the specific evidence rather than papering over it
  with a broader catch.
- Cleanup calls (`git worktree remove --force` in both `finally` blocks, lines 175 and 215) MUST
  use `warnGitCleanup`, never `runGit` — throwing from a `finally` block replaces any real
  in-flight test failure with the cleanup failure, hiding the actual cause (issue AC #3). If
  implementation accidentally routes a cleanup call through the throwing helper, that is a stop
  condition: revert to the warn-only helper before proceeding.
- The mutation-check integration test (Task 2c below) depends on sandboxing `process.env` for the
  duration of one `bun:test` case (clearing `GIT_AUTHOR_*`/`GIT_COMMITTER_*`/`EMAIL`, pointing
  `HOME`/`XDG_CONFIG_HOME` at a fresh empty temp dir, setting `GIT_CONFIG_NOSYSTEM=1`), restored
  in a `finally`. This was verified deterministic in a throwaway repro (`git commit` fails with
  "Author identity unknown" / exit 128) before this plan was written. If it proves non-deterministic
  across the CI matrix during implementation, fall back to the simpler non-repo-`cwd` trigger
  already used in Task 2a for the integration-level assertion instead — but Task 2a/2b (the direct
  `runGit` unit tests) ship regardless, since they alone already satisfy AC #1/#2 mechanically.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run `bun test` at the repo root to confirm the current suite
  is green before touching any file. — **AC**: baseline pass/fail counts quoted in the completion
  evidence; zero pre-existing failures in `test-fixtures.test.ts`, `hooks-validate-bash.test.ts`,
  `hooks-validate-file.test.ts`.
- [ ] **Write Failing Tests — direct helper coverage (2a/2b)**: In `test-fixtures.test.ts`, add
  `describe('runGit', ...)` with two cases: (2a) a non-repo `cwd` (e.g. a fresh `withTempDir`
  directory, no `git init`) with args `['commit', '--allow-empty', '-m', 'x']` throws an `Error`
  whose message contains `git commit` and the captured stderr text (`not a git repository`);
  (2b) a `cwd` that does not exist on disk with any git args throws an `Error` whose message
  contains the git subcommand and the spawn error (`ENOENT`). — **AC**: both tests reference
  `runGit` exported from `./test-fixtures.ts`; both fail to even compile/import against current
  `main` (the export does not exist yet), which is the expected pre-implementation failure for
  new code.
- [ ] **Write Failing Tests — discriminating mutation-check (2c)**: In `test-fixtures.test.ts`,
  add one test that sandboxes `process.env` (clear `GIT_AUTHOR_NAME`/`GIT_AUTHOR_EMAIL`/
  `GIT_COMMITTER_NAME`/`GIT_COMMITTER_EMAIL`/`EMAIL`, set `HOME`/`XDG_CONFIG_HOME` to a fresh
  empty temp dir, set `GIT_CONFIG_NOSYSTEM=1`) around a call to `withLinkedWorktree`, restoring
  `process.env` in `finally` regardless of outcome, and asserts the call rejects with a message
  naming `git commit` and containing `Author identity unknown` (or `empty ident`, git-version
  dependent — assert on the git-attribution substring "git commit", not the literal git wording,
  per the Execution Strategy fallback note). — **AC**: this test FAILS against current `main`
  today (verify by running it before Task 3 — a failure is not merely "does not exist" but a
  cascade: the swallowed `git commit` failure causes `git worktree add` to also fail silently,
  and the test currently blows up on an unrelated `fs.realpathSync` `ENOENT`, not on a git
  message) and PASSES once Task 3 lands (rejects immediately at the commit step with the git
  error). Quote both the pre-fix failure text and the post-fix pass in the completion evidence —
  this is the mutation-check both directions this plan is accountable for.
- [ ] **Implement Minimal Logic**: In `scripts/lib/test-fixtures.ts`, add `export const runGit =
  (cwd: string, args: string[]): void => { ... }` (checks `result.error` first, then
  `result.status !== 0`, both throwing — see Codebase Conventions for exact message shape) and a
  sibling non-exported `warnGitCleanup = (cwd: string, args: string[]): void => { ... }` (same
  spawn, `console.error` on failure, never throws). Route the 9 setup/action call sites (lines
  141, 167, 171, 193, 196, 197, 198, 203-207, 209 on current `main`) through `runGit`, and the 2
  `finally`-block `git worktree remove --force` call sites (lines 175, 215) through
  `warnGitCleanup`. Changes restricted strictly to the Touch-Paths. — **AC**: `grep -n
  "spawnSync(" scripts/lib/test-fixtures.ts` returns only the two helper definitions — zero
  direct unchecked `spawnSync('git', ...)` call sites remain in the file; all three tests from
  Tasks 2a-2c now pass.
- [ ] **Verify Integrity**: Run `bun test` (full suite) and `bun run verify` (lint/typecheck/
  checks). — **AC**: full suite green including all 59 pre-existing
  `hooks-validate-bash.test.ts`/`hooks-validate-file.test.ts` call sites of the three fixtures,
  lint/typecheck clean, both quoted in the completion evidence with counts.
- [ ] **Scout comment pass**: Add exactly one comment at the `warnGitCleanup` definition site
  stating why cleanup failures warn instead of throw (masking an in-flight test error) —
  canonical site only, per this repo's comment discipline (`V-DOC-05`): do not restate the
  rationale at both call sites (lines ~175, ~215); reference the helper by name there instead. —
  **AC**: exactly one explanatory comment exists, at the definition; the two call sites are bare
  one-line calls with no repeated rationale.

## Sprint Contract
- Baseline verified green before any edit (Task 1).
- `runGit`/`warnGitCleanup` exist, are used by all 11 git call sites in `test-fixtures.ts`, and
  zero unchecked `spawnSync('git', ...)` calls remain in that file (Task 3 AC).
- The mutation-check test (2c) demonstrably fails pre-fix (cascading unrelated `ENOENT`, not a
  git message) and passes post-fix (immediate, git-attributed rejection) — both states quoted in
  evidence (Task 2c AC).
- Full suite + `bun run verify` green post-change, with the 59 pre-existing fixture-consumer call
  sites unaffected (Task 5 AC).
- Any newly-surfaced failure in those 59 call sites is diagnosed and fixed at the git-setup root
  cause, never masked by loosening the new check (Execution Strategy).
- Tasks without a narrower AC above (none) default to: all tests and linters pass.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
