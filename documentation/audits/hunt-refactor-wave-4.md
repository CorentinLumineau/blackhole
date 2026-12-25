---
type: analysis
summary: "Improvement hunt report: refactor, wave 4"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: refactor
wave: 4
territory:
  bands_scanned: ["scripts/lib/campaign-status", "scripts/lib/eval", "scripts/lib/e2e", "templates"]
  exhausted: true
---

## Findings

The finding was checked by running the report on the same queue for two forges.

### F1: CONFIRMED: a pull request that waits on the owner disappears from the status page when no link can be built

- **file:line**: `scripts/lib/campaign-status/report.ts:236`
- **severity**: MEDIUM, gain 5, effort 2. Issue #3180
- **wrong output**: on GitLab the campaign reads as running and the move as "Merge #5", where GitHub shows "waiting on you" and "Decide on #5".
- **verified by**: the report built from one queue entry with `needs-chef: security`, and one with `delivered-at-LGTM`.

## Below the filing floor

- `scripts/lib/eval/target-conformance.ts:63`: the list of reserved skill names is written by hand beside `RESERVED_SKILL_NAMES`; both are the same today (gain 2, effort 1).
- The spec hash of an eval covers the path of its seed file, not the content; no worker fixture uses one (gain 2, effort 2).

## Not proven

- `fixture-lock.ts` keeps a worker folder that has a manifest but no transcript, and the replay skips it.
- `e2e/runner.ts` keeps the `GITEA_CLI_HOST` of the computer, which `live/sandbox.ts` removes.

## Scope of this pass

Read: the four folders, without `scripts/lib/e2e/coverage.ts` and `coverage-inputs.ts`, which an open pull request holds. Specs were read only where they pin a finding.
This was the last territory for this kind.
