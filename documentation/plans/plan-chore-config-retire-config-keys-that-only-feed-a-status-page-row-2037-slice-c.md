---
type: plan
summary: "Plan for retiring status-page-only config keys (issue 2039, slice C of 2037)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2039"
created: 2026-12-08
last_updated: 2026-12-08
---

# Plan - Issue #2039

## Objective
Retire the config keys that only feed a status-page label (slice C of #2037; slice B is #2038): `wave_scheduling.shard_by_touch_path`, `wave_scheduling.batched_checks_pr.{allowed,rule,rationale}`, `resource_policy.fan_out_override`, `resource_policy.mitigations`, `resource_policy.testlock_carveout.{allowed,scope,conditions,rationale}`. Remove their launch-summary rows and readers; `wave_scheduling.hot_files_max_one_per_wave` stays (read by `scripts/wave-plan.ts`).

Situation: the implementation already exists as open PR #2055 (branch `blackhole/issue-2039`, head 0c8722a8d, worktree `/tmp/blackhole-campaign/wt-2039`, stacked on `blackhole/issue-2038`), written by another session without a campaign plan. The owner told this campaign to take over review and merge, and the merge gate (V-AUTO-03) requires the route's plan artifact. This plan records the objective, acceptance criteria and the Touch-Paths the PR really changes at source level; no new work is planned.

Acceptance criteria:
- **AC1**: Keys retired and absent from the template field tables and Status page coverage; `V-CONFIG-02`/`03`/`04` pass.
- **AC2**: Launch summary / status page fixtures updated.
- **AC3**: A legacy config carrying the keys loads (test).
- **AC4**: Build output committed; CI green.

## Touch-Paths
- `src/references/config-template.md`
- `src/references/retired-config-keys.json`
- `scripts/lib/campaign-status/**`
- `scripts/legacy-config-retired-keys.test.ts`
- `scripts/verify.retired-config-keys.test.ts`
- `fixtures/campaign-status/full/**`

Generated build trees (`plugins/`, `.claude/`, `.cursor/`, `.agents/`, `codex-*`, `skills/`, `references/`) are regenerated per `scripts/lib/build/targets.ts` and are not hand-edited.

## Documentation Impact
`src/references/config-template.md` (field tables and Status page coverage) is itself a Touch-Path; no other companion doc is affected.

## Task Steps
1. Remove the retired keys' rows from `src/references/config-template.md` field tables and § Status page coverage.
2. Register the keys in `src/references/retired-config-keys.json`.
3. Remove the corresponding rows and fields from `scripts/lib/campaign-status/` (`launch-config-rows.ts`, `launch-summary.ts`, `overview.ts`, `types.ts`) and its test `launch-config-rows.test.ts`.
4. Update the launch-summary fixtures under `fixtures/campaign-status/full/`.
5. Extend `scripts/legacy-config-retired-keys.test.ts` and `scripts/verify.retired-config-keys.test.ts` so a legacy config carrying the keys still loads.
6. Regenerate and commit the build output.
