---
type: analysis
summary: "Root cause of the failing release-cadence cut on main: defaultReleaseExists is a stub returning false, so an already-released prepare commit is refused as a retag conflict"
status: current
created: 2026-12-09
last_updated: 2026-12-09
review_trigger: "on file change"
issue: 2102
confidence: 85
computed_at_revision: 1
---

# Investigation: release-cadence cut is failing on main (#2102)

## Symptoms

- Failing run 48246145330 (`cut-release (gate + prepare + tag)`), 2026-12-09 06:44 UTC, runs `bun run scripts/release-cadence.ts --cut` on CI.
- Log sequence, exact: `M8 cut state: done`, then `Tag already exists. Refusing to retag.`, then `error: script "release-cadence" exited with code 1`.
- Repo state at investigation time: tag `v1.8.0` exists locally and on origin (`08f7a59…` tag object, peeling to `7cf7178f9`, the `chore(release): prepare v1.8.0 [skip release]` commit). GitHub Release `v1.8.0` exists, `isDraft: false`, `publishedAt 2026-12-08T20:24:57Z`. `origin/main` has since advanced to `c8e63a724`, so HEAD is no longer the prepare commit.

## Hypotheses

Ranked by evidence strength. Accessibility was checked first: the cheapest hypothesis (release.yml publish failure, one `gh release view` call) was tested before the code-path hypothesis, and it did not outrank on evidence. The code-path hypothesis is the stronger one, so it stays ranked first.

1. **H1: `defaultReleaseExists` is a stub that always returns `false`.** Evidence for: `scripts/release-cadence.ts:235-237` defines `function defaultReleaseExists(_tag) { return false; }` and wires it as the production `releaseExists` dep (line 346). The `done` branch (lines 561-584) only returns quietly when `deps.releaseExists(donePrepare)` is true. With the stub, a prepare-commit HEAD whose tag exists falls through to `Tag already exists. Refusing to retag.` and `process.exit(1)`, which matches the log exactly. Evidence against: none found. The log line order matches this path.
2. **H2: release.yml failed to publish v1.8.0, so no GitHub Release existed at 06:44.** Evidence against: `gh release view v1.8.0` shows the release published 2026-12-08 20:24:57Z, about 10 hours before the failure. Refuted.
3. **H3: CI checkout lacked the tag (fetch-depth or tag-fetch problem).** Evidence against: the log reports `M8 cut state: done`, which requires `localTagExists` or `remoteTagExists` to be true. The tag was visible to the script. Refuted.

H1 was not refuted, so no regenerated set was needed.

## Root Cause

H1, confirmed by code reading and by the log path. `scripts/release-cadence.ts:235` hard-codes `releaseExists` to `false` in production. The cut's `done` branch then treats an already-tagged, already-released prepare commit as a retag conflict and exits 1 instead of the intended no-op (`#1996` path, `release-cadence-recovery.test.ts:280`). The failure recurs on every 2-hourly cron tick for as long as HEAD sits on the prepare commit, which is the window between the prepare push and the next merged PR.

Why tests did not catch it: every test in `scripts/release-cadence-recovery.test.ts` injects `releaseExists` through `makeDeps`. None exercises `defaultReleaseExists`, so the stub is untested production wiring. The `detectCutState exhaustiveness` test in `scripts/release-cadence.test.ts:742` uses an injected `releaseExists: () => false` as well.

## Resolution

Recommended fix (one concern, inside the issue's touch-paths):

- Replace the stub with a real check: `gh release view <tag>` (exit 0 means exists), using the same `GH_TOKEN` the workflow already sets. Return `false` only on a not-found exit, and let other errors throw so the cut fails closed rather than retagging. Apply the same pattern the runbook already uses (`runbook` line 43).
- Add a regression test that exercises the default wiring, or extract `releaseExists` behind an exported helper that accepts an injected `exec`, so the stub cannot return to a constant.

Open design question for the planner (not decided here): the `done` branch with a tag and no GitHub Release is also reached while release.yml is still publishing. Once the stub is real, that window must no-op or wait, not refuse. The existing test at `release-cadence-recovery.test.ts:259` asserts refusal when the tag exists with no release, so the planner must decide whether that test's assumption (tag-without-release is an error) still holds for the transient case, or whether it should resume `finishRelease` (the `tag-without-release` branch's own intent, `release-cadence.ts:~556`).

Evidence gaps (stated, not smoothed over):

- I did not reproduce the failure locally. The conclusion rests on the static code path and the exact log sequence.
- I did not confirm which cron tick first failed or how many ticks failed, since only run 48246145330 was inspected.
- I did not verify that the fix would make the 2026-12-09 scenario pass. That needs a test run, which the implementer or tester owns.

