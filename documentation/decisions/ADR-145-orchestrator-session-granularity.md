---
type: adr
summary: "Per-repo orchestrator_session.granularity (single, batch or initiative) is the thread / worktree / PR topology; single stays first-class, batch/initiative run one ~90–120 min orchestrator slot with fresh-context sub-agents and one PR per lot, and every existing quality, security and AI-review gate still runs on that PR"
status: accepted
review_trigger: "on a change to orchestrator_session keys, SESSION_PILOT_REPOS, session-lot.ts, or a gate skipped for a lot PR"
created: 2026-12-24
last_updated: 2026-12-24
related:
  - documentation/decisions/ADR-001-five-phase-lifecycle.md
  - documentation/decisions/ADR-003-synthesizer-removal.md
  - documentation/decisions/ADR-085-initiatives-in-queue-state.md
---

# ADR-145: Orchestrator session granularity is per repo

## Status

accepted. Decided under `autonomy.mode: full` for issue #3150.

## Context

The campaign already groups pull requests (`wave_scheduling.pr_sizing`) and packs initiative
milestones (`milestoneUnits`). The orchestrator thread itself is still one issue, one worktree,
one short turn. Repos that want a coherent 3–6 issue lot, or a whole initiative, in one long
session have no config for that shape, and personal repos (`blackhole`, `monorepo`) asked to
opt in immediately without dropping `single` for everyone else.

Folding this into `pr_sizing.mode` would mix consumer-CI attestation (`consumer_gate_ready`)
with session topology. A second, orthogonal block keeps the existing grouping gate intact.

## Decision

1. **Block.** `orchestrator_session` on `config.json` (`readOrchestratorSession`). Keys:
   `granularity` (`single` | `batch` | `initiative`), `slot_minutes` (90–120, default 120),
   `batch_min_issues` / `batch_max_issues` (defaults 3 / 6).
2. **`single` is first-class.** Absent block ⇒ `single`, except the measured pilot
   (`SESSION_PILOT_REPOS`: `CorentinLumineau/blackhole`, `CorentinLumineau/monorepo`) defaults
   to `batch` while `granularity` is unset. An explicit value always wins.
3. **`batch`.** One orchestrator thread on `wt-<lead>` processes a coherent lot (affinity
   `proposeGroups`, even when effective `pr_sizing` is `issue`), delegates each sub-task to a
   fresh-context worker, opens one PR (`Closes #N` per member), writes
   `.blackhole/session-handoff.json` at slot end.
4. **`initiative`.** Same thread / worktree / handoff; packing stays `milestoneUnits`.
5. **Gates.** Independent AI review, security, local checks and CI remain on the lot PR. An
   issue that `needsOwnPr` stays a singleton. No granularity skips a gate.

CLI: `bun run scripts/session-lot.ts`. Doctor: `D-SESSION-01`. Playbook: `orchestrator-session.md`.

## Alternatives Considered

| Option | Why not |
|---|---|
| Extend `pr_sizing.mode` with `batch` / `initiative` | Mixes consumer-CI attestation with session topology; blackhole could not lot without `consumer_gate_ready` |
| Always lot, drop `single` | Breaks repos that want unit PRs; the issue keeps `single` first-class |
| New worktree naming (`wt-lot-<id>`) | Breaks `V-BRANCH-03` (`wt-<issue>` / `${lane}/issue-N`); the lead number already names a group |

## Consequences

- Pilot repos lot on the next campaign start with no config edit; any other repo sets
  `granularity` explicitly, or stays on `single`.
- A lot PR is larger; `pr_sizing` budgets and `needsOwnPr` still cap it.
- Rotation at 90–120 minutes needs the handoff file; a crashed slot without one recovers from
  `queue.json` `group_members` the same way a grouped PR already does.
