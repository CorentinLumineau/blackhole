---
type: plan
summary: "Run verify on ubuntu, macOS and Windows with a Windows portable-subset test step and path-separator portability fixes"
status: archived
outcome: implemented
review_trigger: "on issue-close #1756"
created: 2026-12-02
last_updated: 2026-12-02
---
# Plan - Issue #1756

## Objective
Matrix the `verify` job on ubuntu-latest, macos-latest and windows-latest (public repo, free GitHub-hosted minutes only), keep the required `Protocol Conformance` check name, and make the two checks that broke on Windows path separators portable. Windows runs a documented portable test subset until #1755 (PlatformAdapter + Windows stubs) lands.

## Touch-Paths
- `.github/workflows/verify.yml`
- `scripts/checks/content-gates.check.ts`
- `scripts/checks/gate-resolution-citation.check.ts`
- `scripts/verify.content-gates.test.ts`
- `scripts/verify.gate-resolution-citation.test.ts`

## Documentation Impact
None — CI workflow and internal check portability; no public API or companion doc change.

## Task Steps
1. `verify.yml`: add `strategy.matrix.os` (3 images, `fail-fast: false`), `runs-on: ${{ matrix.os }}`, timeout 20 to 25 min, LF-forcing git config via `GIT_CONFIG_*` env.
2. Split test step: `bun run test` off Windows; documented 7-file portable subset on Windows with a pointer to #1755.
3. Replace the bash-only `git status --porcelain` build-sync check with a `bun -e` equivalent.
4. Move the Claude plugin validate steps to an Ubuntu-only `claude-plugin-validate` job (exception documented in-workflow); add aggregate `protocol-conformance` job (`needs`, `always()`) preserving the required check name.
5. `content-gates.check.ts`: `path.posix.join` for resolved targets; `gate-resolution-citation.check.ts`: normalise backslashes before the exempt-file comparison.
6. Tests first: forward-slash assertion in `verify.content-gates.test.ts`, Windows-backslash exemption case in `verify.gate-resolution-citation.test.ts`.
7. CI is the only verifier (no local test runs).

## Codebase Conventions
- Workflow pins actions by SHA and documents each deviation inline, as existing `verify.yml` steps do.
- Check modules export pure functions tested in `scripts/verify.*.test.ts` (bun:test); no new helper (V-INT-02).
- Owner-gated paths per contributor-contract.json: none (no such file in the repo).
- Required check name `Protocol Conformance` must stay stable: the aggregate job owns it.

## Task Breakdown
- [ ] **Matrix the verify job**: three OS images, no paid or self-hosted runners. — **AC**: PR checks list a `Protocol Conformance (ubuntu-latest|macos-latest|windows-latest)` job each; `runs-on` values are only the three GitHub-hosted labels.
- [ ] **Windows documented subset**: Linux and macOS run `bun run test`; Windows runs the 7-file subset. — **AC**: workflow comment links #1755 as the follow-up; ubuntu and macOS jobs execute the full `bun run test` step.
- [ ] **Portable build-sync check**: `bun -e` replaces the bash porcelain test. — **AC**: step passes on all three OS in CI and still exits 1 on a dirty tree.
- [ ] **Stable required check**: aggregate `protocol-conformance` job. — **AC**: a job named exactly `Protocol Conformance` exists and fails when `verify` or `claude-plugin-validate` is not `success`.
- [ ] **Path portability fixes**: posix join and backslash normalisation. — **AC**: new tests (forward-slash targets, backslash exempt path) pass on the CI head, including the windows job.
- [ ] **Verify via CI**: push and read CI. — **AC**: required checks on PR #1767 head are green, quoted in completion evidence; no file outside Touch-Paths changed.

