---
type: audit
summary: "Seven-day Claude token concentration on the campaign host — orchestrator long sessions dominate cache-read volume; fresh-context A/B signal insufficient"
status: current
review_trigger: "on file change"
created: 2026-12-03
last_updated: 2026-12-04
issue: 1916
---

# Workstation audit — orchestrator token concentration (2026-12-03)

Read-only measurement on the Mac mini campaign host. Estimates are marked where per-merged-PR
splits were not computed.

## Seven-day window (estimate)

| Signal | Value | Notes |
| --- | --- | --- |
| Orchestrator sessions (long) | 8 | `fresh-context` cohort too small for A/B |
| Cache-read tokens (orchestrator, two largest sessions) | ~624M | ~35% of all Claude tokens on host (estimate) |
| Session `939dfe31` | 881 turns | re-read share **0.995** (estimate) |
| Session `c53f8e4e` | 300 turns | re-read share **0.994** (estimate) |
| Fresh-context A/B readiness | `insufficient_data` | Need comparable campaign slice with fresh sessions |

Cache reads are billed at a reduced rate — this is a **concentration** signal, not a proven
cost regression.

## Proposed experiment (issue #1916)

Opt-in `experiment.fresh_session_every_turns` (100–150) checkpoints to `.blackhole/` and
continues in a fresh orchestrator session. Compare tokens per merged PR and quality signals vs
the long-session baseline above.

Harness: `scripts/fresh-session-experiment.ts` and
`documentation/runbooks/orchestrator-fresh-session-experiment.md`.

**Adoption**: owner decides after the comparison table is populated — no default behavior change.