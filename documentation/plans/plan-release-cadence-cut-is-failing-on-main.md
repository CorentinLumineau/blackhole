---
type: plan
summary: "Atomic main+tag push with bounded retry and orphan-release resume for the release-cadence cut (issue 1776)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1776"
created: 2026-12-02
last_updated: 2026-12-02
related: [documentation/runbooks/release-cadence.md]
---
# Plan - Issue #1776

## Objective
Make the release-cadence cut self-healing after a tag push failure (run 46688738994: `main` was pushed with `chore(release): prepare v1.2.0 [skip release]`, then the `v1.2.0` tag push was remote-rejected, leaving an orphan release commit that the `[skip release]` HEAD guard then keeps skipping).
1. `pushRelease` pushes `main` and the tag in ONE `git push --atomic`, with a bounded retry (2 retries) on rejection.
2. `cutRelease` detects the orphan state (HEAD is a `chore(release): prepare vX.Y.Z [skip release]` commit whose tag exists neither locally nor on origin) and resumes tagging instead of skipping.

Root cause evidence: `.blackhole/staged/1776/investigate-release-cadence-tag-push.md` (`scripts/release.ts:210-211` two separate pushes; `scripts/release-cadence.ts:564` skip guard). Proximate rejection is likely transient and is not reproducible; this plan fixes the structural gap. The already-stranded `v1.2.0` is recovered by the first cadence run on the fixed code, or by an owner dispatch after merge (no owner-only step blocks the code work).

## Touch-Paths
- `scripts/release.ts`
- `scripts/release.test.ts`
- `scripts/lib/release-cadence.ts`
- `scripts/lib/release-cadence.test.ts`
- `scripts/release-cadence.ts`
- `scripts/release-cadence.test.ts`
- `documentation/runbooks/release-cadence.md`

No `src/**` path is touched, so no dist tree regenerates. No owner-gated path: `contributor-contract.json` does not exist in this checkout, and none of these paths is a workflow, ADR, or config file (`.github/workflows/release-cadence.yml` stays untouched; the fix lives in the script it runs).

## Documentation Impact
`documentation/runbooks/release-cadence.md` § Failures: replace "Push failure after a local tag deletes that local tag before exiting 1" with the atomic push, the bounded retry, and the orphan-resume behavior.

## Task Steps
1. **Atomic push with bounded retry** (`scripts/release.ts` `pushRelease`). Replace the two `git push` calls with `git push --atomic origin main ${tag}`. On a thrown push error retry up to `RELEASE_PUSH_RETRIES = 2` more times with a short pause (injectable `ReleaseDeps.sleep`, default a blocking 2 s wait; tests inject a no-op), then rethrow the last error. The "tag missing locally" refusal stays first. Success log line unchanged.
   - **AC**: `scripts/release.test.ts` asserts the happy path issues exactly one push, `git push --atomic origin main v<TAG>`, and never a bare `git push origin main`; a failing-then-succeeding `execGit` (fail once) results in 2 push calls and no throw; a push failing 3 times throws after exactly 3 push calls; the existing "does not exist locally" test still passes.
2. **Orphan detector** (`scripts/lib/release-cadence.ts`). Add pure `orphanReleaseTag(subject: string): string | null` returning `vX.Y.Z` when the subject matches `^chore\(release\): prepare (v\d+\.\d+\.\d+) \[skip release\]$`, else `null`. Reuse `headHasSkipRelease`'s subject convention; the commit-message literal is already produced at `scripts/release-cadence.ts:612`, so build both from one exported helper/constant rather than two copies of the string (V-DRY-01).
   - **AC**: `scripts/lib/release-cadence.test.ts` asserts `orphanReleaseTag('chore(release): prepare v1.2.0 [skip release]') === 'v1.2.0'`, `null` for `'fix(x): y (#1)'`, `null` for `'chore(release): prepare v1.2.0'` (no marker) and for a subject with a prerelease suffix not matching the pattern, and that the cut commit message produced in `cutRelease` equals the helper's inverse form (round-trip test).
3. **Resume in `cutRelease`** (`scripts/release-cadence.ts`). After the kill-switch check and `configureGitIdentity()`, and BEFORE the `[skip release]` gate: `const orphan = orphanReleaseTag(safeHeadSubject(deps))`; when non-null and `!deps.tagExists(orphan) && !deps.remoteTagExists(orphan)`: log `Resuming orphaned release <tag>: release commit at HEAD has no tag.`, then `deps.validateRelease(orphan)`, `deps.tagRelease(orphan)`, `deps.pushRelease(orphan)` through the same try/catch + local-tag-delete failure handling the normal path uses (extract the shared tag-and-push block into one local function instead of duplicating it), log the same success lines, and `return`. When the tag exists remotely or locally, fall through to the existing gate unchanged (a completed cut still skips on `[skip release]`). Skip the Verify-freshness check on resume (the release commit already sits on main; tagging adds nothing unverified).
   - **AC**: `scripts/release-cadence.test.ts` adds tests with fake deps: (a) HEAD subject `chore(release): prepare v0.30.1 [skip release]`, no local/remote tag, only 1 pending PR (would be `skip` today) -> `bits.tagged` equals `['v0.30.1']`, `bits.pushed` equals `['v0.30.1']`, no `bumpVersionAndBuild`/`writeNotes` call; (b) same subject with the tag present on remote -> no tag, no push (existing skip log); (c) same subject, `pushRelease` throws -> local tag deleted via `git tag -d v0.30.1` and `process.exit(1)` path as in the normal failure test; (d) kill switch `false` -> nothing runs. The existing cutRelease tests still pass unchanged.
4. **Runbook update** (`documentation/runbooks/release-cadence.md` § Failures).
   - **AC**: `grep -c "atomic" documentation/runbooks/release-cadence.md` >= 1 and `grep -c "orphan" documentation/runbooks/release-cadence.md` >= 1; the stale sentence "Push failure after a local tag deletes that local tag before exiting 1." is reworded to include the retry and resume, and `last_updated` frontmatter is bumped.

## Codebase Conventions
- Git side effects go through the injected `ReleaseDeps.execGit` / `ReleaseCadenceDeps.git` seams; tests use `defaultExecGit` (`scripts/release.test.ts:112`) and `makeDeps` (`scripts/release-cadence.test.ts`) fakes, never a real remote.
- `scripts/release.ts` signals failure by `console.error` + `process.exit(1)` (tests use `withExitMocked`); `pushRelease` push errors currently propagate as thrown `execSync` errors and `cutRelease` catches them (`release-cadence.ts` around the `deps.pushRelease` try/catch); keep that contract.
- Pure decision helpers live in `scripts/lib/release-cadence.ts` (`headHasSkipRelease`, `evaluateCadenceGate`) with tests in `scripts/lib/release-cadence.test.ts`; keep `cutRelease` thin.
- Invoke scripts by source path in docs/prose, not via package aliases (V-INVOKE-01); no issue numbers in source comments (V-DOC-06), anchor the rationale once at `pushRelease`.
- Tests: scoped `bun test scripts/release.test.ts scripts/release-cadence.test.ts scripts/lib/release-cadence.test.ts` through `with-test-lock`; then `bun run verify`. No `bun run build` needed (no `src/` change).

## Quality Gate Notes
- Touch-Paths declared; no schema/API contract change (`pushRelease` signature unchanged, `ReleaseDeps` gains one optional field).
- Retry sleeps are injected, so tests add no wall-clock time.
- Risk: `--atomic` needs server support (GitHub supports it). If the atomic push is rejected the whole push fails and nothing is half-applied, which is the intended outcome; the resume path then still has nothing to resume (no orphan commit was pushed).
- Pareto: Gain 8, Effort 3, Priority 64 (>= 30).

## Scope Amendments
- 2026-12-02 — widen — `scripts/release-cadence-recovery.test.ts` — the cutRelease recovery cases live in a new test file next to the planned `scripts/release-cadence.test.ts`, which stays untouched.
