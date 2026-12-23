---
type: plan
summary: "[Kaizen] release-cadence: decide whether the model token for release notes goes away"
status: archived
outcome: implemented
review_trigger: "on issue-close #2750"
created: 2026-12-22
last_updated: 2026-12-22
issue: "#2750"
track: quick
supersedes_adr: [ADR-063]
adopted_pr: 2813
---

# Plan - Issue #2750

## Objective
This plan is retroactive: it was written on 2026-12-23, after PR #2813 was implemented, and it describes the diff of that pull request rather than a plan that preceded it.

The release cadence cut still received a model token and installed the Claude Code CLI for release notes that no code wrote with a model any more. The pull request removes that wiring from the workflow, removes the two exports that only checked model-written notes, and records in ADR-063 that the notes are deterministic only.

The issue asked for an owner choice and recommended removal. A maintainer comment on the issue dated 2026-12-22 states that the question is outside the owner gate and returns it to the agents; the pull request took the recommended option. This reverses the ADR-063 amendment of 2026-11-29, which allowed one model run per release for the notes and kept the token as an owner action.

Beyond the issue's fix direction, the diff also removes `isAllowedPublicLine` and `scanPublicLines`.

## Touch-Paths
- `.github/workflows/release-cadence.yml`
- `scripts/lib/release-notes.ts`
- `scripts/lib/release-notes.test.ts`
- `scripts/release-cadence.test.ts`
- `documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md`
- `documentation/decisions/INDEX.md`

Generated copies of the notes library:
- `.cursor/scripts/lib/release-notes.ts`
- `codex-skills/scripts/lib/release-notes.ts`
- `plugins/*/scripts/lib/release-notes.ts`

## Documentation Impact
ADR-063 (summary and a dated post-acceptance amendment) and its row in `documentation/decisions/INDEX.md`, both in the diff.

## Threat screen
Run on 2026-12-23 against the finished diff, not before implementation.

1. Does the change touch authentication or authorization? No authentication or authorization check, permission or role changes. The one related change removes a credential (`CLAUDE_CODE_OAUTH_TOKEN`) from the environment of the cut step; this answer is a judgment, stated here so a reviewer can disagree.
2. Does it read or write user data? No.
3. Does it add or modify an endpoint? No.

Not covered by these three questions: the change edits a CI workflow that publishes releases, and it removes published-notes helpers. The pull request body states the helpers had no caller outside tests, that the check on published sentences stays, and that the repository holds no Actions secret; none of the three was verified while writing this plan.

## Issue acceptance criteria
The issue lists no acceptance criteria; its fix direction is covered by steps 1 to 4 below.

## Task Steps
1. In `.github/workflows/release-cadence.yml`, remove the token variable, the CLI install and their comments from the cut step. **AC**: the file contains no `secrets.`, no `claude-code` and no `npm i `.
2. In `scripts/release-cadence.test.ts`, turn the test that pinned the wiring into one that fails if a secret, a CLI or an `npm i` returns. **AC**: the rewritten test fails on the previous workflow and passes on the new one.
3. In `scripts/lib/release-notes.ts`, remove `isAllowedPublicLine`, `scanPublicLines`, `HEADING_LINE` and `BULLET_LINE`, adjust the specs in `scripts/lib/release-notes.test.ts`, and regenerate the copies. **AC**: a search of `scripts/` for `isAllowedPublicLine` and `scanPublicLines` returns no match, no exemptions.
4. Amend ADR-063 and its index row. **AC**: the amendments section has an entry citing #2750 and the summary says the notes are deterministic only.

The pull request body reports 102 passing tests on the notes and cadence specs and `bun run verify` passing; the cadence workflow itself was not run because it can cut a release. Those runs were not repeated while writing this plan.

## Quality Gate Results
Checked on 2026-12-23, after implementation.

- touch_paths_declared: PASS (path comparison: all 13 paths of the pull request diff match an entry above)
- schema_baseline: PASS (judged by hand: no database or API schema change)
- ac_mapping: PASS (`plan-quality-gate.ts`; it reads `## Task Breakdown`, which a quick plan does not have, so the check had nothing to test)
- critical_files_exist: PASS (`plan-quality-gate.ts`; no `## Critical Files` section, nothing to test)
- mitigation_concrete: PASS (`plan-quality-gate.ts`; no stop-conditions section, nothing to test)
- ADVISORY: plan exceeds max_domains
