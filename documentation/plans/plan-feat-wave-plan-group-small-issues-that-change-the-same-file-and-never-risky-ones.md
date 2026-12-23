---
type: plan
summary: "feat(wave-plan): group small issues that change the same file, and never risky ones"
status: archived
outcome: implemented
review_trigger: "on issue-close #2917"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2917"
track: standard
supersedes_adr: null
---

# Plan - Issue #2917

## Objective
Two small issues that name the same file share a pull request without a shared epic, and work that needs its own review never joins a group.

## Touch-Paths
- `scripts/lib/wave-group.ts`
- `scripts/lib/wave-group.test.ts`
- `scripts/lib/pr-sizing.ts`
- `scripts/lib/pr-sizing.test.ts`
- `scripts/lib/stack-parent.ts`
- `scripts/lib/stack-parent.test.ts`
- `scripts/lib/initiative-design.ts`
- `src/references/config-template.md`
- `src/references/queue-dag.md`

## Documentation Impact
`src/references/config-template.md`: the key `wave_scheduling.pr_sizing.solo_paths`. `src/references/queue-dag.md`: which issues join and which stay alone.

## Critical Files
- `scripts/lib/wave-group.ts`

## Codebase Conventions
- `proposeGroups` is the one place that proposes a group; the wave plan and the initiative design both call it.
- `readPrSizing` refuses a wrong type or an unknown key with the full key path.
- `waitReason` is the one classifier of an owner wait.

## Database/API Schema Changes
New optional config key `wave_scheduling.pr_sizing.solo_paths`, default `[]`. No existing key changes.

## Threat Model
| Threat | Mitigation |
|---|---|
| Spoofing | None: no identity is read |
| Tampering: an issue text names harmless paths to join a group while the work touches a protected zone | The group is only a proposal; the plan's own touch-paths and `group-check.ts` judge the real change before a pull request |
| Repudiation | None: the groups are printed with the wave as before |
| Information disclosure | None: only path globs from the consumer's own config are read |
| Denial of service: a glob that is slow to match | The globs come from the repository's config, and are matched against the few paths an issue names |
| Elevation of privilege: security-relevant work passes a lighter review inside a group | A route that asks for a security review, a wait on the owner and a path in a protected zone each keep an issue alone; an issue with unknown paths counts as touching the zone |

## Execution Strategy & Stop Conditions
- An ingested issue without path tokens carries the default globs. If the new rule joins two issues on those, stop: that is no evidence of a shared file.
- If the size rule splits a topic the owner chose as a milestone, stop: there the budgets alone decide.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | Two ready issues of size S or smaller that change the same file join without a shared epic | `wave-group.test.ts`, "small issues that name the same file" |
| 2 | A security review, a decision wait and size M or larger are never grouped | `wave-group.test.ts`, "work that stays alone" |
| 3 | A consumer names globs that are never grouped | `pr-sizing.test.ts` reads and refuses the key; `wave-group.test.ts` and `stack-parent.test.ts` apply it |
| 4 | Replay before and after | table in the pull request |
| 5 | Each rule has a test that fails without it | each case names one rule only |

## Task Breakdown
- [ ] **Join rule**: same exact file, both small. — **AC**: row 1 holds, and two issues on the default globs stay apart.
- [ ] **Solo rules**: security, owner wait, size. — **AC**: row 2 holds.
- [ ] **Protected zones**: read, check and apply `solo_paths`. — **AC**: row 3 holds.

## Sprint Contract
Done means the acceptance criteria of the three tasks above.

## Scope Amendments

- 2026-12-23 — widen — `e2e/scenarios/initiatives-and-peers/golden/trace.json` — its seed has two small issues that name the same file; the design pass now puts them in one milestone.
- 2026-12-23 — widen — `scripts/lib/pareto-order.ts`, `scripts/lib/pareto-order.test.ts`, `scripts/wave-plan.ts` — a milestone unit also groups issues, so it must keep risky members apart, with the zones of their own campaign.
- 2026-12-23 — widen — `scripts/initiative-design.ts`, `scripts/initiative-design.test.ts`, `scripts/lib/initiative-design.test.ts` — the design reads the protected zones and the default paths from the config.
- 2026-12-23 — widen — `scripts/lib/group-plan.ts`, `scripts/lib/group-plan.test.ts`, `src/references/phase-plan.md` — the threat model relies on `group-check.ts` to judge the paths of the plan, which it did not do for protected zones.
- 2026-12-23 — widen — `scripts/lib/unit-size.ts`, `scripts/lib/unit-size.test.ts` — a size label in capitals passed as no size.
- 2026-12-23 — widen — `scripts/wave-plan.test.ts`, `src/agents/planner.md` — a spec for the zones of each campaign, and the planner must return a `solo-path` finding instead of dropping the path.
