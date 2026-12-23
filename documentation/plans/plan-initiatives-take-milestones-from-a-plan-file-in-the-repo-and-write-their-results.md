---
type: plan
summary: "Initiatives: take milestones from a plan file in the repo and write their results back"
status: archived
outcome: implemented
review_trigger: "on issue-close #2724"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2724"
track: standard
supersedes_adr: null
---

# Plan - Issue #2724

## Objective
An owner plans an initiative in the repository, a campaign takes its open milestones, and the pull request that ships a milestone writes the result into the same file.

## Touch-Paths
- `schemas/initiative-plan.json`
- `schemas/queue.json`
- `scripts/initiative-plan.ts`
- `scripts/initiative-plan.test.ts`
- `scripts/lib/initiative-plan.ts`
- `scripts/initiative-claim.ts`
- `scripts/initiative-claim.test.ts`
- `scripts/initiative-design.ts`
- `scripts/initiative-design.test.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/lib/state-write-guard.ts`
- `scripts/state-schemas.test.ts`
- `src/references/**`
- `e2e/scenarios/initiative-plan/**`
- `documentation/decisions/ADR-085-initiatives-in-queue-state.md`
- `documentation/reference/state-schemas.md`

## Documentation Impact
ADR-085 gets a section "Plan file" with an example and an amendment; the state schema reference gets a row.

## Dependency Blast-Radius
- `scripts/initiative-claim.ts` refuses a claim when the plan file shows the milestone over, started or taken by somebody else. Without a `plan_file` it behaves as before.
- `scripts/initiative-design.ts` refuses to design a linked initiative again.
- `schemas/queue.json`: `plan_file` is optional, so existing queues stay valid.

## Critical Files
- `scripts/lib/initiative-plan.ts`

## Codebase Conventions
- Queue writes go through `installStateFile`; a claim command runs through `runClaimCli` (`scripts/lib/claim-cli.ts`).
- A repository file is written with `writeJsonAtomic` (`scripts/lib/fs.ts`).
- The implementer prompt has a size ceiling (`scripts/worker-context-size.test.ts`) and a recorded eval, so it does not name the new step; the spawn Objective does (`phase-plan.md`).

## Security
Plan texts and paths come from the repository, so a merged plan is untrusted input for the agents that read it.
- Names and ids match a pattern before they reach a path. `document` stays inside the repository.
- No read or write goes through a symbolic link.
- Texts are single lines, and the playbook treats them as data.

## Database/API Schema Changes
New file format `schemas/initiative-plan.json`, version 1. New optional key `initiatives.<name>.plan_file` in the queue.

## Execution Strategy & Stop Conditions
- The format is our own. Mercure initiative registries are not read (owner decision of 2026-12-23).
- If a write changes a key that the schema does not name, stop.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | One command proposes the open milestones and writes them after sign-off | "open milestones keep their ids and order…", "--apply links the initiative…" |
| 2 | Only open, handed-over, untaken milestones; one without issues shows its document | "handover false keeps the whole plan out", "issues given by hand survive…", the first case |
| 3 | The queue links to the plan file; the design step does not replace the milestones | `scripts/initiative-design.test.ts` |
| 4 | The pull request carries the result; unknown keys survive | "the pull request that ships the milestone finishes it and changes nothing else" |
| 5 | No plan file: as before | "a repo without a plan file writes nothing…" |

## Task Breakdown
- [ ] **Take milestones**: the schema, the reader and the proposal. — **AC**: rows 1, 2 and 5 hold.
- [ ] **Write results**: `--milestone` in the worktree of the pull request. — **AC**: row 4 holds, and a link in the repository leads no write out of it.
- [ ] **Claim and design**: both respect the link. — **AC**: row 3 holds, and a claim stops on a milestone that is over or taken.
- [ ] **Playbooks and ADR**: the steps for handle, plan, loop and the implementer. — **AC**: the composed trees match the sources.

## Sprint Contract
Done means the acceptance criteria of the four tasks above.
