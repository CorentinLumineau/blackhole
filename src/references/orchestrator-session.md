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
`bun run scripts/session-lot.ts handoff --lead <n> --started-at <iso> [--complete] [--stalled] [--write]`,
`bun run scripts/session-lot.ts disjoint --leads <a,b[,c...]>`.

| `granularity` | Thread | Worktree | PR | Grouping |
|---------------|--------|----------|----|----------|
| `single` | one issue | `wt-<issue>` | one issue | none extra |
| `batch` | one lot until delivered | `wt-<lead>` for the lot | one PR, `Closes #N` per member | `proposeGroups`, 5–10 issues (`batch_min_issues` / `batch_max_issues`) |
| `initiative` | one milestone unit until delivered | `wt-<lead>` for the milestone unit | one PR per milestone unit | existing `milestoneUnits` only |

`batch` turns on affinity grouping even when effective `pr_sizing.mode` is `issue`, so a
pilot repo can lot without `consumer_gate_ready`. `initiative` does not add a second
affinity pass. An issue that `needsOwnPr` (security review, owner wait, protected or
unknown path) stays a singleton in every granularity. A lot is one domain (same epic /
touch-path family), mix of fix and features, sized by priority / effort / gain: large
enough to amortize overhead, bounded enough to stay one reviewable PR.

## Lot delivery, not a timer

The unit of work in `batch` / `initiative` is the lot. The session ends when that lot
is delivered (`handoff --complete`, `next: deliver`). The 5-hour window
(`guardrail_minutes` default 300) at `guardrail_percent` (default 85) is a guardrail
only: write `.blackhole/session-handoff.json` and rotate if that point is reached or
the lot stalls (`handoff --stalled`). Duration is never the objective.
`bun run scripts/session-lot.ts handoff --lead <n> --started-at <iso> --write`.
The next session continues the same lot from the recorded lead and members unless
`next` is `deliver`. Sub-tasks stay fresh-context workers (`planner`, `implementer`,
`reviewer`); the long thread is the orchestrator only.

## Disjoint parallelism (compute-capped)

`batch` / `initiative` may run several orchestrator threads at once when compute
allows (`parallel_max` / usage fit / `decideScale`) and the lots are disjoint:
distinct domains and files, no shared members (`sessionLotsConflict`,
`bun run scripts/session-lot.ts disjoint --leads <a,b[,c...]>`). Overlapping lots
are held `overlap` by `planWave`. `single` stays one issue per worktree. With `optimizer.enabled` the
lot size moves between `batch_min_issues` and `batch_max_issues` with the CI queue (`optimizer.md`).

With `pipeline.ci_mode: async` a lot is delivered to CI, not waited for: the session records its
pull request and takes the next lot (`ci-pipeline.md`).

## Gates (unchanged)

A lot PR is still one reviewable PR. Independent AI review, security, local checks
and green CI all run on that PR. No gate is skipped, batched away, or waived by
granularity. `V-GIT-01` is one `Closes #N` / `Fixes #N` line per member.
