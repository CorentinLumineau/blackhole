---
type: plan
summary: "Outcome log of the open-backlog-burndown initiative"
status: current
review_trigger: "on milestone completion"
created: 2026-12-11
last_updated: 2026-12-11
---

# Outcomes: open-backlog-burndown

## M1: Peer-safe claims and stable adopted entries

- Shipped: claim step probes the forge before dispatch (open linked PR, another lane's claim, recent issue branch), with or without a lane; forge-sync keeps owner-adopted entries adopted (closes #2142, part of #2112). PR: https://github.com/CorentinLumineau/blackhole/pull/2175
- Diverged from plan: no timer heartbeat and no merge-train.ts change (cut to the 12-file budget); the same-prefix peer PR link fix is also cut. Follow-ups #2176 and #2177. ADR-057 amendment instead of a new ADR.
- Constraint hit: 12-file budget (merge-train.ts plus its test would make 13).
- Dropped issues: []

## M2: Design-track critics run in decide

- Shipped: campaign-chains decide runs the design track as draft planner, two blind critics in parallel, a haiku design-aggregate.ts step and a promote planner only on a ready verdict; design-concept outcome gains design_verdict (closes #2138). PR: https://github.com/CorentinLumineau/blackhole/pull/2178
- Diverged from plan: Pattern B and the unharnessed workers are cut; follow-up #2179. Promote uses a new design_stage: promote directive instead of resume_context: design_approved.
- Constraint hit: none beyond the milestone scope (campaign-chains workflow only).
- Dropped issues: []

## M3: Consumer release contract (ADR-063 slice 6)

- Shipped: optional release.pr_trailers and release.doc beside release.version_bump, resolved by readReleaseContract; launch summary shows a "Release contract:" line; implementer PR body follows release.pr_trailers (closes #2024 and #1535). PR: https://github.com/CorentinLumineau/blackhole/pull/2182
- Diverged from plan: cut the launch confirm card, commit trailer discovery, D-RELEASE-01 in doctor.ts and the merge-risk.ts reader (12-file and 3-domain budget); follow-up #2183.
- Constraint hit: 12-file budget; the design's dedicated release launch row would touch about 14 files.
- Dropped issues: []

## M5: Worktree hygiene

- Shipped: the stale-worktree sweep proves a worktree removable when HEAD is an ancestor of a merged PR head, removes detached wt-* worktrees reachable from origin/<target>, runs at session start, and anchors a relative scratchpad_dir on the main worktree (closes #2109). PR: https://github.com/CorentinLumineau/blackhole/pull/2186
- Diverged from plan: none.
- Constraint hit: none; every existing removal guard unchanged, no scope cut.
- Dropped issues: []

## M6: Campaign state flow: decide to origin, fix-round from own review

- Shipped: decide-round writes (park, resolve, decision) are published to origin (state branch push or fast-forward commit of the two decision files); a last_review queue field lets drainStep plan a fix-round after a changes_requested aggregate with no ai-review label, kept by forge sync (closes #2165, #2117, #2090). PR: https://github.com/CorentinLumineau/blackhole/pull/2187
- Diverged from plan: none; no scope cut, 12-file budget respected.
- Constraint hit: 12-file budget; phase-loop.md edit and orchestrator.md/blackhole-state.md left untouched as planned.
- Dropped issues: []

## M7: initiatives in queue.json: schema, write guard, ADR-004 amendment

- Shipped: queue.json accepts an optional initiatives section plus per-entry initiative and milestone_id; state-write-guard refuses an incoherent initiative; ADR-085 added, ADR-004 amended, parity rows PM-109 and PM-110 updated (part of #2172). PR: https://github.com/CorentinLumineau/blackhole/pull/2192
- Diverged from plan: the planned scope cut did not hold; the queue-dag.md rows and the blackhole-state.md Write protocol bullet shipped (4 authored lines, 29 mirror files), so the raw diff is 39 files and 606 lines and the size cap was overridden; only the queue-dag.md sample schema block is not updated.
- Constraint hit: step-5 size cap, because each src/references edit regenerates about 14 committed build mirrors.
- Dropped issues: []

## M8: wave-plan plans a milestone as one unit; status reports it

- Shipped: planWave forms one unit per eligible initiative milestone so R5 and R6 judge the milestone; a closed, claimed-elsewhere or moved issue leaves its milestone without failing the initiative and `plan --record-milestones` records it in `dropped`; campaign-status --json reports initiatives with per-milestone state (part of #2172). PR: https://github.com/CorentinLumineau/blackhole/pull/2195
- Diverged from plan: Closes #2172 became Part of #2172; the planned queue-dag.md and blackhole-state.md doc rows were cut to follow-up #2194, which closes #2172 (M7 had already shipped most of those rows).
- Constraint hit: raw diff size, each src/references edit regenerates about 9 committed mirror copies.
- Dropped issues: []

## M9: Initiative design step: topic clustering

- Shipped: a pure clustering function groups ready issues that carry no initiative into topic milestones (topic first, then the pr-sizing affinity weights), orders them by Pareto value over effort with dependencies first and checks each against group-check; `scripts/initiative-design.ts` prints the proposal and ADR-085 gains a Design step subsection (part of #2173). PR: https://github.com/CorentinLumineau/blackhole/pull/2198
- Diverged from plan: the phase-handle.md, epic-orchestration.md and clarify-gates.md edits were cut (9 mirror copies each, over the 12-file cap); #2173 stays Part of and M10 closes it; follow-up #2197 holds the doc edits.
- Constraint hit: 12-file cap, because each src/references edit regenerates 9 committed mirror copies.
- Dropped issues: []

## M10: Just-in-time claim, re-clustering, plan reuse

- Shipped: `scripts/initiative-claim.ts` re-checks each milestone issue (open, no foreign lane label, no open PR, no remote branch) at plan start, labels survivors `in-progress:initiative`, logs drops and lists existing plans and staged artifacts for reuse; `initiative-design.ts` takes `--initiative` so a re-run keeps started milestones; ADR-085 gains Claim timing (part of #2173). PR: https://github.com/CorentinLumineau/blackhole/pull/2199
- Diverged from plan: the commit also carries the phase-plan.md and orchestrator-dispatch.md edits that the plan had cut, so no separate follow-up issue was filed for them; the PR stays Part of #2173.
- Constraint hit: 12-file cap, because each src/references edit regenerates 9 committed mirror copies.
- Dropped issues: []

## M11: Pilot comparison reader and runbook

- Shipped: `scripts/pilot-comparison.ts` (over `scripts/lib/pilot-comparison.ts`) prints initiative-milestone PRs against singleton PRs from a `gh pr list` file and queue.json, reusing `computePrSizingEscapeRate`; the consumer-gate runbook gains an Initiative milestones section (part of #2174). PR: https://github.com/CorentinLumineau/blackhole/pull/2200
- Diverged from plan: none; #2174 stays open (Part of) pending pilot evidence. The PR is stacked on M8 (#2195).
- Constraint hit: none.
- Dropped issues: []
