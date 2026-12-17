---
type: plan
summary: "Bump the default bun-version in the setup-bun composite action from 1.4.2 to 1.4.5 to pick up the upstream spawnSync spin fix (issue #2573)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2573"
created: 2026-12-17
last_updated: 2026-12-17
---

# Plan - Issue #2573

## Objective

Bump the default `bun-version` in the shared composite action from 1.4.2 to 1.4.5 so the ubuntu Verify job stops hanging.

Root cause: bun 1.4.2's `spawnSync` can spin at 100% CPU and never return under `bun test --isolate`. A GC finalizer releases a poll on the wrong event loop, which leaves a zombie child unreaped. The upstream fix is oven-sh/bun#44581, shipped in 1.4.3. #2568 holds the captured stall dumps that match this signature.

Alternatives rejected:
- #2567 reverts to the serial runner, which loses the parallel speedup.
- #2569 uses `--no-isolate` plus a per-pass bound, which works around the bug instead of fixing it.

Design: change one default in `.github/actions/setup-bun/action.yml`. Every workflow installs bun through this composite action, so no workflow edit is needed.

The draft PR carries a temporary `verify.yml` step that resamples the isolated parallel pass 8 times per ubuntu run. It is dropped before review and is not part of the delivered touch paths.

Owner gate: the PR touches `.github/**`, so the owner merges it.

## Touch-Paths
- `.github/actions/setup-bun/action.yml`

## Documentation Impact
None — CI toolchain pin; no documented behavior or companion doc changes.

## Task Steps
1. Change the `bun-version` input default in `.github/actions/setup-bun/action.yml` from `1.4.2` to `1.4.5`.
2. Push the draft PR and read the Verify jobs on ubuntu, macOS and Windows. The temporary resampling step in `verify.yml` supplies the 10+ ubuntu isolated parallel passes.
3. Drop the temporary `verify.yml` step before review so the diff holds only the action default.

## Acceptance Criteria
1. **AC**: the `bun-version` default in `.github/actions/setup-bun/action.yml` is `1.4.5`.
2. **AC**: at least 10 sampled ubuntu isolated parallel passes complete with no stall, read from the CI job log of the draft PR.
3. **AC**: the full suite is green on ubuntu, macOS and Windows in the Verify jobs.

## Verification
CI on the PR (ci-first-verification); no local full suite.
