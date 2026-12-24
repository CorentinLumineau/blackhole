# Orchestrator session topology

Per-repo thread / worktree / PR granularity (`readOrchestratorSession`,
`scripts/lib/orchestrator-session.ts`). Orthogonal to `wave_scheduling.pr_sizing`
(PR grouping budgets and the consumer CI gate). `single` stays first-class.

## Resolution

Absent `orchestrator_session` block ⇒ `single`, except the measured personal-repo
pilot (`SESSION_PILOT_REPOS`: `CorentinLumineau/blackhole`, `CorentinLumineau/monorepo`)
defaults to `batch` while `granularity` is unset. An explicit `granularity` always
wins. A wrong type or unknown key is refused with the full key path
(`bun run scripts/doctor.ts`, `D-SESSION-01`). CLI:
`bun run scripts/session-lot.ts resolve`, `bun run scripts/session-lot.ts worktree --issue <n>`,
`bun run scripts/session-lot.ts handoff --lead <n> --started-at <iso> --write`.

| `granularity` | Thread | Worktree | PR | Grouping |
|---------------|--------|----------|----|----------|
| `single` | one issue | `wt-<issue>` | one issue | none extra |
| `batch` | one ~90–120 min slot | `wt-<lead>` for the lot | one PR, `Closes #N` per member | `proposeGroups`, 3–6 issues (`batch_min_issues` / `batch_max_issues`) |
| `initiative` | one ~90–120 min slot | `wt-<lead>` for the milestone unit | one PR per milestone unit | existing `milestoneUnits` only |

`batch` turns on affinity grouping even when effective `pr_sizing.mode` is `issue`, so a
pilot repo can lot without `consumer_gate_ready`. `initiative` does not add a second
affinity pass. An issue that `needsOwnPr` (security review, owner wait, protected or
unknown path) stays a singleton in every granularity.

## Slot and handoff

Default slot is 120 minutes (range 90–120). At slot end the orchestrator writes
`.blackhole/session-handoff.json` (`bun run scripts/session-lot.ts handoff --lead <n> --started-at <iso> --write`) and rotates:
the next session continues the same lot from the recorded lead and members. Sub-tasks
stay fresh-context workers (`planner`, `implementer`, `reviewer`); the long thread is
the orchestrator only.

## Gates (unchanged)

A lot PR is still one reviewable PR. Independent AI review, security, local checks
and green CI all run on that PR. No gate is skipped, batched away, or waived by
granularity. `V-GIT-01` is one `Closes #N` / `Fixes #N` line per member.
