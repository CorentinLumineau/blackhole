---
type: plan
summary: "Blocked recheck of forge-sync reads the configured owner-gate label"
status: archived
review_trigger: "on issue-close #3617"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3617"
outcome: implemented
track: quick
supersedes_adr: null
---

# Plan - Issue #3617

## Objective
A blocked entry that carries the owner-gate label a project configured (`decisions.owner_gate.pending_label`) waits for the owner's answer in `forge-sync`, as it already does in every other reader.

## Root cause
`waitReason` takes the label as its third argument and falls back to `needs-owner`. `ownerGated`, and the recheck loop of `syncQueue` with its two `onlyCycle` calls, leave the argument out. With a configured label the entry then reads as not owner-gated: it is released when its blocker lands, and its comments are never read for the answer.

## Design decisions
- **Use `ownerGateLabelOf`, not `ownerGateHoldLabelOf`.** The recheck looks at `blocked` entries, where the default `needs-owner` must keep holding. `ownerGateHoldLabelOf` returns null without configuration, which is right only for the closed, unmerged pull request step that already uses it. That call does not change.
- **`blockedEntriesToRead` gets the label as a last, optional parameter** with `DEFAULT_OWNER_GATE_LABEL` as its default, so its present callers and tests keep their meaning.
- **`readOwnerDecisions` takes the label** from its one caller, where the campaign config is in scope.

## Touch-Paths
- `scripts/lib/forge-sync.ts`
- `scripts/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `scripts/forge-sync.test.ts`
- `src/references/forge-sync.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## API and schema baseline
No configuration key, file format or command changes. `blockedEntriesToRead` gains one optional parameter.

## Threat screen
An entry with the configured label is no longer released by a landed blocker. The configured label replaces the default one, as in every other reader: in a project that sets its own label, `needs-owner` alone no longer holds a blocked entry, and no step of the campaign writes it there. Who may answer does not change (`isOwnerAssociation`). A project without the setting keeps the default label.

## Documentation Impact
One row of `forge-sync.md` named `needs-owner` as the label that keeps a merge-order cycle gated; it now names the configured label and its default.

## Issue acceptance criteria, red tests and mutations

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | No early release | `forge-sync.test.ts` (lib): label `gate:pending` configured, the only blocker closed: the entry stays `blocked` | drop the label at the first `waitReason` call of the recheck loop |
| 1b | Merge-order cycle | the same label on an entry with a merge-order-cycle note, the other side landed: stays `blocked` | drop the label at an `onlyCycle` call |
| 2 | The answer is read | `blockedEntriesToRead` with the label lists the entry; a sync given its owner decision releases it | drop the label in `ownerGated` |
| 2b | The label is passed on | `scripts/forge-sync.test.ts`: with the label in `config.json`, a run reads the owner's comment and releases the entry | drop the label in `readOwnerDecisions` |
| 3 | Default unchanged | the existing `needs-owner` cases | another default |

## Task Breakdown
- [ ] **Failing tests**: rows 1, 1b, 2 and 2b. — **AC**: each fails on the base commit.
- [ ] **Library**: pass the label through `ownerGated`, `blockedEntriesToRead` and the recheck loop. — **AC**: rows 1, 1b and 2 pass.
- [ ] **Command**: pass the label into `readOwnerDecisions`. — **AC**: row 2b passes.
- [ ] **Generated copies**: `bun run build`. — **AC**: a second build changes nothing.

## Execution Strategy & Stop Conditions
- If another `waitReason` call of the sync turns out to need the label, stop and list it before widening the change.

## Rollback
Revert the pull request. No stored state changes shape.
