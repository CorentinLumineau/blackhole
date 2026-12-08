---
type: plan
summary: "Slice B of #2037: retire six owner config knobs left at default and fix their values in code and prose (PR #2050 takeover)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2038"
created: 2026-12-08
last_updated: 2026-12-08
---

# Plan - Issue #2038

## Objective
Slice B of #2037: retire the owner knobs that every live campaign config leaves at the default and fix their values in code and prose: `kaizen.max_issues_per_wave` (10), `kaizen.min_priority` (30), `kaizen.loop_interval` (5), `autonomy.confidence_threshold` (80), `autonomy.design_dominance_delta` (30), `autonomy.never_bypass` (destructive, credentials, epic-go-no-go). The kept knobs (`incident_mode.parallel_max_override`, `decisions.mode`/`decisions.resolve`, `release.version_bump`, `kaizen.kinds`, `kaizen.max_waves`) stay untouched.

Special situation: the implementation already exists as open PR #2050 (branch blackhole/issue-2038, head d2d619313, worktree /tmp/blackhole-campaign/wt-2038), written by another session without a campaign plan. The owner told this campaign to take over review and merge, and the merge gate (V-AUTO-03) requires this plan artifact. This plan therefore records the issue's objective, acceptance criteria and the source-level Touch-Paths the PR really changes; it adds no task that was not done.

Acceptance criteria (from the issue):
- The six keys are retired and absent from the template field tables; V-CONFIG-02/03/04 pass.
- No script or src prose reads them from config; prose states the fixed value.
- A legacy config carrying a non-default value loads and the fixed value wins (test).
- Build output committed; CI green.

## Touch-Paths
- `scripts/lib/config-defaults.ts`
- `scripts/lib/campaign-status/**`
- `scripts/design-aggregate.ts`
- `scripts/*.test.ts`
- `src/references/**`
- `src/agents/**`
- `src/SKILL.md`
- `fixtures/config.example.json`

Plus all generated dist trees per scripts/lib/build/targets.ts (committed build output, including the generated rules files).

## Documentation Impact
`src/references/config-template.md`, `src/references/blackhole-protocol.md` and `src/references/blackhole-vcodes.md` are edited in the same change (field tables and fixed-value prose); no other companion docs affected.

## Task Steps
1. Add the six keys to `src/references/retired-config-keys.json` and remove them from the `src/references/config-template.md` field tables and `fixtures/config.example.json`.
2. Replace config reads of the six keys with fixed values in `scripts/lib/config-defaults.ts`, `scripts/design-aggregate.ts` and `scripts/lib/campaign-status/**` (launch-config rows, launch summary, overview, types).
3. Reword agent and reference prose under `src/agents/**`, `src/references/**` (including `planner-tracks`) and `src/SKILL.md` to state the fixed value instead of reading the key.
4. Add or update tests: legacy config with a non-default value loads and the fixed value wins; retired-key verification and launch-config row tests follow the new key set.
5. Rebuild and commit the generated output trees.

## Sprint Contract
Done when the four acceptance criteria above hold on PR #2050's head and CI is green.
