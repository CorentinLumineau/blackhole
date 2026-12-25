---
type: review
summary: "Review artifact for issue #3208 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-25
last_updated: 2026-12-25
issue: 3208
---

# Review: `claude/issue-3208` (498da9a)

**Verdict: LGTM** — 0 BLOCK, 1 WARN at merge-readiness.

Diff: PR #3213, branch `claude/issue-3208`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 2 BLOCK/WARN row(s) for issue #3208 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `src/references/phase-implement.md:14` | V-INT-01 | **WARN** | In a round on an open pull request, the rule takes `group_lead` whenever the entry has one. It does not ask whether the lead shares that pull request.

Input: the leftover `batch` group (#1 and #2, both `group_lead: 1`, `group_members: [1,2]`, issue mode) was dispatched one by one before `record-group.ts` ran, so #1 has PR 60 and #2 has PR 61. #2 then gets NEEDS_CHANGES.

Executed: `planWave` returns a drain `fix-round` unit keyed #2. `planRecordGroup` returns `written: false, changed: []`, because a member with a pull request keeps the group, so the stale lead stays on the entry. Read literally, the rule sends #2's fix round to `--issue 1` and branch `blackhole/issue-1`, which is PR 60's worktree and branch. The fix for PR 61 would then land on PR 60. On origin/main under `single`, the round used its own number.

Precondition: `record-group.ts` was not run between `check` and dispatch. No playbook step orders that run for an issue-mode wave; `claude-code-native.md:129` names it only for a wave with an initiative milestone unit. The upgrade note does ask for it.

Fix: say `<issue>` is the `group_lead` when the lead's entry has the same `pr`, else the unit's own number. |
| 2 | `.blackhole/tmp/pr-3208.md:17` | UNCODED | **INFO** | The upgrade note says to run `record-group.ts` 'after the first accepted wave that holds one of its issues'. That works only between `wave-plan.ts check` and the dispatch.

Executed: once #1 has a dispatch stamp and #2 is offered alone, `planRecordGroup` returns `written: false, changed: []` and the group fields stay. An owner who runs the wave and then the script gets no split, and ends in the state of the phase-implement.md:14 finding. `queue-dag.md:150` already gives the order: after `check`, before the dispatch.

Fix: write 'run `record-group.ts` right after `wave-plan.ts check` accepts the first wave that holds one of its issues, before its workers start'. The other sentences of the note hold. |
