---
type: analysis
summary: "Root cause of the failing release-cadence cut on main: the production releaseExists dependency is a hard-coded stub that always returns false, so a prepared and already released v1.8.0 is refused with exit 1 on every scheduled run."
status: current
created: 2026-12-09
last_updated: 2026-12-09
review_trigger: "on file change"
issue: 2102
confidence: 90
computed_at_revision: 2
---

# Investigation: release-cadence cut fails on main (issue #2102)

## Symptoms

- Scheduled run "Release Cadence" (run 48246145330, event `schedule`, branch `main`, head `7cf7178f9`) concluded `failure` on 2026-12-09 06:44 UTC.
- The failing step is `cut-release (gate + prepare + tag)`, running `bun run scripts/release-cadence.ts --cut`. Its last script output lines are `M8 cut state: done`, then `Tag already exists. Refusing to retag.`, then exit 1.
- The tracking issue #2102 was opened by the workflow's own failure handler. The release itself is not affected: `v1.8.0` is published (`gh release view v1.8.0` reports `publishedAt 2026-12-08T20:24:57Z`, not a draft).
- Every 2-hourly cron run on the same state would reproduce the failure, so no further release is cut until this is fixed (`documentation/runbooks/release-cadence.md`).

## Hypotheses

Ranked by evidence strength. Accessibility was checked first: the cheapest source to read was the workflow log, and it pointed at the same code path as the strongest evidence, so no demotion was needed.

1. **H1 (leading): the production `releaseExists` dependency is a hard-coded stub that always returns false.**
   - For: `scripts/release-cadence.ts:235-237` defines `defaultReleaseExists(_tag)` as `return false`, and line 346 wires it into the real deps. The log path `M8 cut state: done` then `Tag already exists. Refusing to retag.` is only reachable when `releaseExists(donePrepare)` is false (`scripts/release-cadence.ts:563-572`). The release does exist, per `gh release view`.
   - Against: none found.
2. **H2: the `v1.8.0` tag is missing or was not fetched in CI.**
   - Refuted. `git ls-remote --tags origin` returns `refs/tags/v1.8.0` at `7cf7178f9`, and the job runs `git fetch --tags --force origin` before the cut. Also, `tagExists` and `remoteTagExists` both true would still reach the same refusal, so this could not produce the difference.
3. **H3: the notes file or the package version disagrees with the tag, so the done-branch refusal is correct.**
   - Refuted as the cause. `.github/releases/v1.8.0.md` exists and `package.json` reads `1.8.0`, which matches the tag. The refusal fires because the release check returned false, not because of a state conflict.
4. **H4 (secondary, latent): the `[skip release]` skip check sits after the retag refusal.**
   - Not the cause of this failure. In `done`, the `[skip release]` / below-threshold skip (`scripts/release-cadence.ts:575-580`) is reached only after the refusal at line 571. With H1 fixed, a published release returns early, so this ordering matters only when a prepare commit has a tag but no GitHub Release and fewer than the threshold of pending PRs. Flagged for the implementer to consider, not claimed as root cause.

## Root Cause

`defaultReleaseExists` at `scripts/release-cadence.ts:235-237` always returns `false`. It was introduced in `bbf6c4bae` (feat(release): wire release-policy, #1972). The fix `5d83e49d6` (#2000, "treat a completed cut as a no-op") added the `releaseExists` early return in the done branch, but its only test coverage injects `releaseExists` through the test deps (`scripts/release-cadence-recovery.test.ts:80`), so the stub never reaches the test that would exercise it. Production therefore always takes the "release missing" path, and after `prepare v1.8.0` has been tagged and released, the next scheduled run refuses with exit 1.

This is the shape V-UNFALSIFIABLE-01 (BLOCK) describes: the control's real default dependency was never shown able to produce the outcome the test claims, because the only test passes an injected value.

## Resolution

Evidence-level only. The investigator does not implement a fix.

- Replace `defaultReleaseExists` with a real check, for example `gh release view <tag>` (exit 0 = exists, a not-found exit = false, any other failure must fail closed rather than return false). `GH_TOKEN` and `contents: write` are already present in the cut job.
- Add a test that exercises the real default against a fake `gh` (or a seam that goes through the real default path), red before green, so a future stub cannot pass.
- Optionally move the `[skip release]` skip check above the retag refusal (H4), with its own test.
- Touch paths already declared on the issue: `scripts/release-cadence.ts`, `scripts/release-cadence-recovery.test.ts`. The fix stays inside them.
- Verification for the implementer: the failing state is reproducible offline by a fixture where the tag and notes exist and `releaseExists` is true through the real path. The run itself (`gh workflow run`) is the end-to-end check and belongs to CI, not a local full suite.

Confidence 90 because the code path and the log line match exactly. Remaining uncertainty: the live `gh release view` call inside CI was not executed here, so the claim that it would return true is inferred from the local `gh release view` result, not observed in the runner.
