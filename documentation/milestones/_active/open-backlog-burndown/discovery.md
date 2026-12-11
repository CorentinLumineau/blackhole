---
type: reference
summary: "Shared discovery block for the open-backlog-burndown initiative: claim filter, size budgets, architecture constraints and codebase conventions at the touchpoints its 13 milestones change"
status: current
review_trigger: "on file change"
created: 2026-12-11
last_updated: 2026-12-11
related:
  - documentation/milestones/_active/open-backlog-burndown/README.md
  - documentation/decisions/ADR-004-adaptive-phase-routing.md
---

# Shared Discovery Block: open-backlog-burndown

## Shared Discovery Block

### Upstream ADR Summary
- ADR-063 (zero-token release pipeline): slices 1a, 1b, 2, 3, 4 and 5 are closed; slice 6 (#2024) is the last open child of #1535. Owner decision 2026-12-10 on #2024: the `release` block gains `pr_trailers` and `doc` keys with a launch-screen confirmation.
- Owner decisions 2026-12-10 with approved design notes in `.blackhole/plans/`: #2112 (B: check peers in the claim step), #2138 (B: workflow runs draft planner, two parallel critics, haiku `design-aggregate.ts`, then a promote planner), #2024 (A).
- #2090 design note recommends Option A (a `last_review` queue field plus a `drainStep` fallback) and is parked for owner concept approval (V-AUTO-03).
- ADR-084 adoption design (approved, 17 files) is split: #2141 shipped the code (merged as #2162); #2157 carries the protocol prose, #2142 the forge-sync half.
- ADR-004 marks an initiative construct "not applicable" to the campaign (multi-session tracking sits above campaign scope), and parity rows PM-109 and PM-110 in `documentation/audits/mercure-parity-matrix.md` record initiative stacking and the initiative-as-Workflow loop as "not a gap". Owner direction 2026-12-11 (#2172, #2173, #2174) reverses this: M7 must amend ADR-004 and those rows, or it is an undisclosed reversal (V-ADR-06).
- Owner direction 2026-12-11: long-lived initiatives of topic milestones, each one PR resolving one or several issues. `queue.json` gains an `initiatives` section (#2172); a design step clusters ready issues by topic and claims just in time (#2173); budgets and a monorepo pilot (`backlog-sweep-2026-12`, 22 milestones, run with mercure x-initiative) decide whether `pr_sizing.mode: milestone` replaces `issue` for initiative milestones only (#2174). The owner set `pr_sizing.mode: issue` on 2026-12-09; only the owner reverses that, with evidence.
- Mercure's initiative model (installed 9.18.0, latest 9.19.0): value-ordered milestones validated for cycles and order at create time, one approval gate, a sequential plan, implement, review, checkpoint loop, just-in-time plans from one shared discovery block. Blackhole keeps the ordering, just-in-time planning and real-dependency test; it does not copy the Claude-only `Workflow` loop (PM-110) or tracked bookkeeping inside PR branches.

### Upstream Audit Findings
(not available)

### Architecture Constraints
- `owner-decisions.json` keeps the `decisions[]` shape (`date`, `text`, optional `concept_approval`) that `scripts/lib/concept-approval.ts` reads; a shape change must migrate the V-AUTO-03 gate under a test in the same PR (touches #2165).
- A campaign session must register a heartbeat and must not dispatch or link a PR for an issue another live session claims; a clean detection states its reach, never a bare `solo` (ADR-057; touches #2112).
- Playbook prose invokes scripts by source path only, never a `package.json` alias (ADR-056, V-INVOKE-01).
- V-STACK-02: overlap with another open PR is refused unless the path is in `REGENERATED_PATHS` (today `documentation/INDEX.md`) (ADR-055).
- No tool-call-denying hook ships (ADR-065). Queue and ledger are single-writer: the orchestrator only.
- Native PR size budgets (`PR_SIZING_BUDGETS`): at most 12 files, 600 LOC, 5 issues, 12 criteria, 3 domains per PR; `checkUnitSize` applies them at the implement step.
- `queue.json` has existing `group_id`, `group_lead` and `group_members` fields and a forge `milestone` field (143 entries); `initiatives` (#2172) must not reuse the forge `milestone` name.
- Hot files, one per wave: `scripts/lib/build/facts.ts`, `src/references/blackhole-vcodes.md`.

### Codebase Conventions
| touchpoint | pattern | file:line | usage |
|---|---|---|---|
| argv | `parseFlags` / `requireFlag` / `unknownFlagKeys` | scripts/lib/argv-flags.ts:15,32,47 | 94 importers |
| CLI exit | `import.meta.main` try/catch; usage error exit 2, failure exit 1 | scripts/apply-owner-approval.ts:81-93 | 91 files |
| JSON read | `readJsonFile(path, label)` | scripts/lib/fs.ts:53 | 122 importers |
| state write | snapshot, `.tmp`, `validateStateWrite`, rename via `installStateFile` | scripts/lib/state-write-guard.ts:284-312 | 10 modules |
| verify check | `runChecks(): CheckResult[]`, glob-discovered, `check-utils.ts` | scripts/checks/check-utils.ts:11,17 | 69 modules |
| config key | row in the config-template field table, enforced by `config-registration.check.ts` | src/references/config-template.md:32 | 1 check |
| owner gate | owner token only from `BLACKHOLE_OWNER_GH_TOKEN` or keyring | scripts/apply-owner-approval.ts:22-31 | 1 entrypoint |

Caution: `UsageError` is redefined in four files; do not add a fifth.

### Performance Baselines
(no prior audit baseline available)

### Failed Approaches (Do Not Repeat)
- ADR-007 § Rejected Alternatives (binding): generation-in-place, central registry, orchestrator/worker-schemas splits, mtime cache.
- Naming a new verify check `V-CONFIG-01`: the ID is taken; verify-check IDs are a separate namespace.
- Folding config summaries into `formatDashboard()`: it renders every turn; summaries belong at launch confirmation only (ADR-015).
- Parallel `--pr-per-milestone` branches that each carry tracked bookkeeping (checkpoint JSON, registry, outcomes.md, doc INDEX): every PR after the first conflicts on those files. This initiative keeps bookkeeping on a tracking branch.
- Starting an issue that another lane already holds (#1929 duplicate PR #1950, #1791 199k tokens lost): claim filter and the pre-PR duplicate guard are mandatory before each milestone.
