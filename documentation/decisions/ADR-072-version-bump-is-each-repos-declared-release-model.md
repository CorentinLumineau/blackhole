---
type: adr
summary: "A repo declares who bumps its version with release.version_bump (per-pr or at-cut, absent means at-cut); every campaign obeys it through one resolver read by the hot-file conflict rule, the merge-risk release-tag trigger and the cache-refresh text; blackhole moves to at-cut once ADR-063's immediate class is wired and one real immediate cut is observed, retiring V-PLUGIN-01"
status: accepted
review_trigger: "on adding a release.* config key, on a change to the immediate class (IMMEDIATE_PATHS), or on a plugin cache that becomes content-addressed"
created: 2026-11-30
last_updated: 2026-11-30
related:
  - documentation/decisions/ADR-030-plugin-cache-version-bump-gate.md
  - documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md
  - documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md
  - src/references/config-template.md
---

# ADR-072: Version bump is each repo's declared release model

## Status

Accepted - 2026-11-30, owner decision on issue #1628 (`/blackhole decide` round 2026-11-29: "Concept approved, both steps, undeclared repos default to at-cut"). Answers ADR-063 open question 8 and implements its consumer-impositions rows 2 to 4 under M11. Reverses ADR-030 mechanism 1 (`V-PLUGIN-01`) for repos on `at-cut`; mechanism 2 and ADR-030's cache analysis stand.

## Context

`V-PLUGIN-01` (BLOCK) makes every diff under `templates/hooks/**` bump `package.json`'s `version`. Two parallel hook PRs therefore edit the same line and the mirrored manifests: on 2026-11-26 that forced re-bump rounds on #1505, #1508, #1582, #1592, #1608 and #1624, and two merged PRs both shipped 0.36.10.

The rule is not the only shipped assumption that a PR bumps. Four surfaces ship to every consumer campaign: the hot-file conflict rule (`merge-conflict-protocol.md`) sets `version` to `max(target, child)` bumped above the target's; `merge-risk` holds any PR whose patch changes a `version` as `release-tag`; audit 29 / `V-PLUGIN-01`; the cache-refresh text in `blackhole-protocol.md`. ADR-063 M11 says the plugin never assumes a release model in a consumer repo, and the owner's 2026-11-29 remark was that this should hold for every campaign, not one repo.

The reason `V-PLUGIN-01` exists still holds: the installed plugin cache is keyed by version, not by content (ADR-030). A hooks change merged without a new version is inert for existing installs. Since ADR-065 the stakes are lower (`templates/hooks/` holds the subagent-stop fragments and pretooluse patterns, not security vetoes).

The immediate cut that would replace the per-PR bump is not live. `IMMEDIATE_PATHS` and `decideCut` exist only in the offline policy library; the live cut fires below the 10-PR threshold only when a PR already bumped `package.json`.

## Decision

1. **A repo declares its version model**: `release.version_bump` in `.blackhole/config.json`, `"per-pr"` or `"at-cut"`. Absent means `at-cut`: the plugin never writes a version bump in a repo that declares nothing. One resolver (`readVersionBump`, `scripts/lib/version-bump-model.ts`), no second parser.
2. **Three shipped surfaces read it.** Conflict rule: `per-pr` keeps `max(target, child)`; otherwise keep the target's `version`. `merge-risk`: a version change in a PR is held as `release-tag` only under `at-cut`; under `per-pr` it is routine. Cache-refresh text: under `at-cut` the next immediate cut bumps, then `/plugin update`.
3. **Blackhole moves to `at-cut` in two steps.** B1 adds the key and the reads while blackhole's live config declares `per-pr` (nothing changes here). B2 happens only after the immediate class is wired into the live cut (PR-A of #1628) and one real immediate-class cut has been observed: remove the `per-pr` declaration, retire audit 29 and the `V-PLUGIN-01` row, and add a tested invariant that `IMMEDIATE_PATHS` covers `HOOKS_GLOB`.
4. **Replacement contract (the "one cut" guarantee).** A change under `templates/hooks/**` merged to `main` ships under a new version in the first cut whose green Verify SHA contains it. That cut is immediate (threshold, age and cooldown ignored), so the window is one Verify run, one release-cadence run and the marketplace pickup. A refused or half-done cut leaves a tracking issue (ADR-063 M8). The guarantee needs the immediate class to stay all of `templates/hooks/**` (ADR-063 question 6).

## Alternatives Considered

- **A. Retire `V-PLUGIN-01` in blackhole's repo only.** Smallest diff, but every consumer campaign keeps writing and holding version bumps, which contradicts M11 and the owner's remark. Rejected.
- **C. Keep the per-PR bump and recompute it at merge time.** Strongest case for it: the cache window stays zero and no owner answer or ADR amendment is needed. Rejected because it changes a reviewed branch after review, keeps two bumpers against M5, leaves version churn per PR, and does nothing for consumers.
- **D. Do nothing.** Six re-bump rounds in one day and a version shipped twice; rejected.

## Consequences

- Positive: M11 holds in every campaign; one bumper removes the version-line conflict; the forced `needs-chef` hold on hook PRs in this repo goes away; the B2 flip is one config line, so rollback is one line.
- Negative: after B2 there is a short window where `main` holds new hooks under the old version; project-scope installs are not refreshed by `autoUpdate` (ADR-063 question 12, unchanged). A red or missing Verify on `main` delays the immediate cut until green; the backstop cron and the `force` dispatch bound it.
- A consumer that bumps per PR but declares nothing loses its conflict-time bump; its own gate catches the missing bump and launch-gate discovery (ADR-063 slice 6) later fills the key.
- Sequence is binding: PR-A (wire the immediate class), PR-B1 (key, resolver, reads), PR-B2 (retire), with B2 blocked until the observed cut.

## Post-acceptance amendments

- 2026-12-07 (#2033): the owner ruling of 2026-12-03 (ADR-063) makes the live cut interval-only. The immediate class in decision 4 and the Consequences is offline `release-policy` classification only: a `templates/hooks/**` change ships in the next cut, which fires at the 10-PR threshold or on a `force` dispatch, not at once. The "one cut" guarantee therefore bounds the window by the interval, not by one Verify run; the `force` dispatch remains the way to shorten it.
