---
type: plan
summary: "Cut CI runner queue: hosted runners for secret-scan/pr-lint, skip macmini Verify on docs-only, skip steps for an already-green identical tree"
status: archived
outcome: implemented
review_trigger: "on issue-close #2338"
created: 2026-12-14
last_updated: 2026-12-14
---

# Plan - Issue #2338

## Objective
Cut CI queue time: run `secret-scan` and `pr-lint` on `ubuntu-latest` for every PR, skip the self-hosted `macmini` `verify-macos` job on docs-only changes, and skip the heavy steps of a Verify job whose identical code tree already passed. Required checks (`Protocol Conformance`, `secret-scan`, `pr-lint`) must still report a status on every PR. Priority 72 (gain 9, effort 3), clears the filing knee.

Note: the queue's `touch_paths` (`.github/workflows/ci.yml`) is stale; no such file exists. Real targets are the three workflows named in the issue plus the test that pins them.

## Touch-Paths
- `.github/workflows/verify.yml`
- `.github/workflows/secret-scan.yml`
- `.github/workflows/pr-lint.yml`
- `scripts/verify.plugin-validate-ci.test.ts` (pins runner expressions for the two workflows and the aggregate shape; must change with them)

## Documentation Impact
None - CI-internal change; the runner-routing comments in the three workflow headers are updated in place.

## Threat screen (route.security_review_required=true)
1. Auth/authz touched? No. 2. User data read/written? No. 3. Endpoint added/modified? No. Screen passed; Quick Track stays. Residual notes for the reviewer: (a) `secret-scan` moves to a GitHub-hosted runner with `contents: read` only, which is the lower-privilege runner already used for forks; (b) the green-tree marker cache must be written only by jobs on trusted refs (push, or same-repo PR), never from fork PRs, so a fork cannot plant a "green" marker; (c) `secret-scan` and `pr-lint` are never tree-skipped (they judge the PR range and metadata, not the tree).

## Task Steps
1. `secret-scan.yml` / `pr-lint.yml`: set `runs-on: ubuntu-latest`; drop the `fromJSON` trust expression and update the "Runner:" header comments. Keep job names (`secret-scan`, `pr-lint`) unchanged so required checks match.
2. `verify.yml`, new job `detect` (ubuntu-latest, `timeout-minutes: 5`, no checkout beyond a shallow fetch needed for diff): compute `docs_only` = every changed file vs the PR base (or push `before`) matches `documentation/**` or a root `*.md`; `src/**/*.md` build inputs and `.blackhole/` are NOT docs-only. Output `docs_only`. Fail-safe: on any error or unknown base, output `docs_only=false`.
3. `verify-macos`: add `needs: [detect]` and `if: ${{ !startsWith(github.ref, 'refs/tags/') && needs.detect.outputs.docs_only != 'true' }}`. It stays out of the aggregate's `needs` (non-required), so a skip is harmless. The hosted ubuntu/windows `verify` legs still run on docs-only PRs (doc-health checks live there).
4. Identical-tree skip, step-level so each job still reports `success` (job-level skip would make the aggregate `needs.*.result` check fail and could hide required checks): in `verify`, `verify-macos`, and `claude-plugin-validate`, after checkout add an `actions/cache/restore` step (SHA-pinned, `lookup-only: true`) keyed `green-<job>-<matrix.os>-<git rev-parse HEAD^{tree}>`; gate install/test/build/verify/install:verify steps on `steps.<id>.outputs.cache-hit != 'true'`; final step `actions/cache/save` runs only when the job succeeded and the event is trusted (`push` or same-repo PR). Keep the existing aggregate `needs: [verify, claude-plugin-validate]` unchanged.
5. Update `scripts/verify.plugin-validate-ci.test.ts`: `pr-lint`/`secret-scan` resolve to `['ubuntu-latest']` for all four event fixtures; `verify-macos` unchanged; assert `verify-macos` is gated on `detect`'s `docs_only`; assert the aggregate still lists only `verify, claude-plugin-validate`, keeps `always()`, and `bun install` lines keep `--ignore-scripts`; assert the save step is gated on trusted events.
6. Post-merge (not machine-verifiable in the PR): one week after merge, measure `Verify` wall p90 (`gh run list --workflow verify.yml --json ...`) and post it on #2338 (target under 20 min). Record as a follow-up note in the PR body; do not close #2338 on a missing measurement without that comment.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run `bun test scripts/verify.plugin-validate-ci.test.ts` only (CI-first rule; no full suite locally). - **AC**: baseline pass count quoted.
- [ ] **Write failing tests**: update the runner-resolution and aggregate/gating assertions in `scripts/verify.plugin-validate-ci.test.ts` (step 5). - **AC**: `bun test scripts/verify.plugin-validate-ci.test.ts` fails on the new `ubuntu-latest` and `docs_only` assertions before the workflow edits.
- [ ] **Edit `secret-scan.yml` and `pr-lint.yml`** (step 1). - **AC**: `grep -c "macmini" .github/workflows/secret-scan.yml .github/workflows/pr-lint.yml` prints 0 for both, and the test's four-event fixtures all resolve to `ubuntu-latest`.
- [ ] **Edit `verify.yml`** (steps 2-4). - **AC**: `verify-macos` carries `needs: [detect]` and the `docs_only` condition; `protocol-conformance` `needs:` line is byte-identical to before; every new `uses:` is pinned to a 40-char SHA (`grep -E "uses: .*@[0-9a-f]{40}"` matches each); `actionlint` (if present) or `bun -e` YAML parse exits 0.
- [ ] **Verify Integrity**: focused spec green, then push and read the CI run on the pushed head. - **AC**: `bun test scripts/verify.plugin-validate-ci.test.ts` passes; CI jobs `Protocol Conformance`, `secret-scan`, `pr-lint` all report `success` on a code PR and on a docs-only PR (verify-macos `skipped` on the docs-only one); a re-run on the identical tree shows the heavy steps skipped and the job still `success`.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema/API change)
- ADVISORY: `ac_sweep_scope` - the `grep -c "macmini"` sweep is scoped to `.github/workflows/secret-scan.yml` and `.github/workflows/pr-lint.yml`; no exemptions (`verify.yml` keeps `macmini` for `verify-macos` by design).
