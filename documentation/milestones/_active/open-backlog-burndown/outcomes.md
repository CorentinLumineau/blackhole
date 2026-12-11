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
