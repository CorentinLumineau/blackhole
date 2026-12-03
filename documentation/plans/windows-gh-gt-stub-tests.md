---
type: plan
summary: "Run the gh/gt stub-driven tests on the Windows CI leg and harden their env"
status: archived
outcome: implemented
review_trigger: "on issue-close #1774"
created: 2026-12-03
last_updated: 2026-12-03
---
# Plan - Issue #1774

## Objective
Make the four `gh`/`gt` stub-driven tests (`scripts/backlog-hygiene.test.ts`, `scripts/pareto-score.test.ts`, `scripts/lib/ci-capacity-reader.test.ts`, `scripts/lib/forge-adapter/gt-stub-path.test.ts`) run on the `windows-latest` leg, or skip there with a stated reason, so the `writeBunCliStub` `.cmd` shim is exercised by CI rather than assumed. Priority 24 is below the V-PARETO-03 gate of 30 but the issue is already filed and labelled `blackhole/backlog`; it is a small, bounded change, so it proceeds.

Root cause (evidence): the Windows leg runs only a 7-file portable subset (`.github/workflows/verify.yml:80-83`), so none of the four files have ever run on Windows. Production `runGh`/`runGt` call `spawnSync('gh'|'gt', ...)` with no `shell` (`scripts/lib/forge-adapter/cli.ts:23`, `gt-cli.ts:13`); the `.cmd` shim from `scripts/lib/test-fixtures.ts:330-343` is only resolvable if Bun's spawn honours PATHEXT, which is unverified. Two test-env defects are certain on Windows: `ci-capacity-reader.test.ts:188` passes `env: { PATH }` only (drops `SystemRoot`, so `bun` and Windows system DLLs fail), and `gt-stub-path.test.ts:56` sets `PATH = dir` (drops `System32`).

## Touch-Paths
- `.github/workflows/verify.yml`
- `scripts/lib/test-fixtures.ts`
- `scripts/lib/ci-capacity-reader.test.ts`
- `scripts/lib/forge-adapter/gt-stub-path.test.ts`
- `scripts/backlog-hygiene.test.ts`
- `scripts/pareto-score.test.ts`

## Documentation Impact
None - test and CI-workflow portability only; no public API or companion doc change.

## Task Steps
1. Env hardening (certain defects). In `ci-capacity-reader.test.ts` change the two `env: { PATH: prependPath(bin) }` to `env: { ...process.env, PATH: prependPath(bin) }`. In `gt-stub-path.test.ts` `install()` set `process.env.PATH` to `dir` on POSIX and to `[dir, path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')].join(path.delimiter)` on Windows (use `IS_WINDOWS` from `test-fixtures.ts`), keeping the "only a stub gt, no tea" intent.
2. Add the four files to the Windows subset in `verify.yml` (paths: `scripts/backlog-hygiene.test.ts scripts/pareto-score.test.ts scripts/lib/ci-capacity-reader.test.ts scripts/lib/forge-adapter/gt-stub-path.test.ts`), and update the step's comment.
3. Push and read the `Protocol Conformance (windows-latest)` job log (CI verifies; no local run). If the four files pass, done.
4. Fallback only if a file fails on Windows because `spawnSync('gh'|'gt')` does not resolve `gh.cmd`: keep production untouched, and in `test-fixtures.ts` have `writeBunCliStub` on Windows ALSO emit an `.exe` only if achievable without a compile step; otherwise guard the affected tests with `test.skipIf(IS_WINDOWS)` carrying a one-line reason naming the unresolved `.cmd` lookup, and drop the skipped file from the Windows list only when it is wholly skipped. Never change `runGh`/`runGt` to `shell: true` (real `gh.exe` needs no shell; shell would widen injection surface).
5. Record the CI outcome (shim resolves, or the skip reason) in the PR body `## Proof`.

## Acceptance Criteria
- **AC**: `grep -c "ci-capacity-reader.test.ts" .github/workflows/verify.yml` returns 1 and the same holds for `backlog-hygiene.test.ts`, `pareto-score.test.ts`, `gt-stub-path.test.ts` (or each is wholly `skipIf(IS_WINDOWS)` with reason, per step 4).
- **AC**: `grep -n "env: { PATH" scripts/lib/ci-capacity-reader.test.ts` returns no line (all env objects spread `process.env`).
- **AC**: CI `Protocol Conformance (windows-latest)` conclusion is `success` on the PR head, quoting the job status.
- **AC**: `Protocol Conformance (ubuntu-latest)` and `(macos-latest)` remain `success` (no POSIX regression).

## Codebase Conventions
- Cross-platform helpers `IS_WINDOWS`, `prependPath`, `writeBunCliStub` live in `scripts/lib/test-fixtures.ts`; reuse them, add no new helper (V-INT-02).
- `scripts/lib/platform-adapter.test.ts:67-79` shows the existing shim usage (`shell: process.platform === 'win32'`).
- Comments: rationale once at the definition; no issue numbers in source comments (V-DOC-05/06).

## Touch-Paths Completeness Advisory
None.
