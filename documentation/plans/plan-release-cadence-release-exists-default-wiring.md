---
type: plan
summary: "Replace the always-false defaultReleaseExists stub so the release-cadence cut no-ops on an already-released prepare commit (issue #2102)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2102"
created: 2026-12-09
last_updated: 2026-12-09
---

# Plan - Issue #2102

## Objective
Stop the 2-hourly `release-cadence` cut from exiting 1 on a prepare-commit HEAD whose tag and GitHub Release both exist. Root cause (investigation `.blackhole/plans/issue-2102-investigation.md`, confidence 85): `defaultReleaseExists` (`scripts/release-cadence.ts:235`) is a stub returning `false`, so the `done` branch (`scripts/release-cadence.ts:561-584`) never reaches its `#1996` no-op and falls through to `Tag already exists. Refusing to retag.`. Replace the stub with a real `gh release view` check and cover the default wiring with a test. Pareto: Gain 8, Effort 3, Priority 64.

Decision on the open design question (tag exists, release not yet published, i.e. release.yml mid-publish): keep refusing (exit 1). Rationale: the refusal is the existing, tested fail-closed behavior (`scripts/release-cadence-recovery.test.ts:259`); the publish window is minutes against a 2-hour cron, and a release.yml that never publishes should stay loud. The `tag-without-release` branch (`release-cadence.ts:552`) is a separate, out-of-scope slice. The strongest alternative (no-op with a log line) is rejected because it would silently mask a failed publish indefinitely.

## Touch-Paths
- `scripts/release-cadence.ts`
- `scripts/release-cadence-recovery.test.ts`

## Documentation Impact
None — `documentation/runbooks/release-cadence.md` already documents `gh release view` as the check; no behavior it describes changes.

## Threat Screen
STRIDE-lite screen (router raised `security_review_required`): (1) auth/authz touched? No: the cut reuses the existing `GH_TOKEN` and `contents: write` of the cut job, adding only a read-only `gh release view`. (2) user data read or written? No. (3) endpoint added or modified? No. All three no, Quick Track stands, `threat_screen_passed: true`. Residual: a `gh` failure other than not-found rethrows (fail closed) rather than being read as "release missing" or "release exists".

## Task Steps
1. Add an exported helper `releaseExistsVia(run: (cmd: string) => string, tag: string): boolean` in `scripts/release-cadence.ts`. It runs `gh release view <tag> --json isDraft --jq .isDraft`; returns `true` only when the output is `false` (published, not draft); returns `false` for a draft or when the thrown error text (message or `stderr`) matches `/release not found/i`; rethrows any other error so the cut fails closed instead of retagging.
2. Make `defaultReleaseExists` delegate to it, and wire `releaseExists: (tag) => releaseExistsVia(runGh, tag)` in `createDefaultReleaseCadenceDeps`, where `runGh` is `execSync` with `cwd: root`, `encoding: 'utf-8'`, `stdio: 'pipe'` (so stderr is captured on failure), reusing the existing `GH_TOKEN` env (`.github/workflows/release-cadence.yml:99`). Remove the constant stub (subtract-before-add, `V-PAT-05`).
3. Add tests in `scripts/release-cadence-recovery.test.ts` for `releaseExistsVia` with an injected runner: published returns true, draft returns false, not-found error returns false, any other error rethrows.
4. Add one end-to-end test of the production-shaped path: `cutRelease` with `releaseExists` built from `releaseExistsVia` over a fake runner returning published, prepare commit at HEAD, tag local and remote, asserting exit 0 and the `already released` log (the #1996 no-op), plus the not-found variant still asserting `Refusing to retag` exit 1.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run `bun test scripts/release-cadence.test.ts scripts/release-cadence-recovery.test.ts` before changes. — **AC**: baseline pass/fail counts quoted in the completion evidence.
- [ ] **Write Failing Tests**: Add the `releaseExistsVia` unit tests and the `cutRelease` wiring tests (steps 3-4). — **AC**: the new tests fail before implementation (missing export `releaseExistsVia`), reason quoted.
- [ ] **Implement Minimal Logic**: Add `releaseExistsVia`, remove the stub, wire the default dep (steps 1-2). — **AC**: `grep -n "return false" scripts/release-cadence.ts` shows no constant-false `defaultReleaseExists`, scope `scripts/release-cadence.ts`, no exemptions; new tests pass; only the two Touch-Paths modified.
- [ ] **Verify Integrity**: Run the two release-cadence test files plus `bun run typecheck` and lint. — **AC**: all green, output quoted; the existing `refuses to retag` test (`release-cadence-recovery.test.ts:259`) unchanged and passing.
