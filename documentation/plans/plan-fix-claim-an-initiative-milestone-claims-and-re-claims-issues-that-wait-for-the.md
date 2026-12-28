---
type: plan
summary: "Plan for issue 3926: one reader of the owner hold labels (decisions.owner_gate.pending_label plus the new hold_labels) used by the wave plan, the initiative design and the initiative claim, which lists a held issue under held without claiming it"
status: archived
outcome: implemented
review_trigger: "on issue-close #3926"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3926"
related:
  - documentation/decisions/ADR-085-initiatives-in-queue-state.md
---

# Plan - Issue #3926

## Objective

An initiative milestone claims issues that wait for the owner, the design step can propose a milestone of held issues
only, and a repository can name a single holding label, the one its pull requests carry.

## Touch-Paths

`scripts/lib/` (`campaign-status/blocked-classes.ts`, `pareto-order.ts`, `initiative-claim.ts`, `initiative-design.ts`,
`forge-adapter/claim.ts`, `doctor/repo-checks.ts` and their callers), `src/references/`, ADR-085.

## Approach

- `ownerHoldLabelsOf` (`blocked-classes.ts`) replaces the single-label hold reader; `readyHold` and `waitReason` take a list.
- The claim judges the queue entry before taking claim refs, then the forge snapshot `claimIssue` already reads
  (`ClaimGuard.holdLabels`), so no API call is added. A ref won for a hold only the forge shows is released.
- The design step keeps excluding the default park label and adds the configured labels.
- `hold_labels` is validated by doctor `D-MERGEGATE-01`; a block holding it alone configures no PR gate.

## Acceptance criteria and their tests

- One reader returns the holding labels of a config; wave plan, design and claim use it.
- A claim over one held and one free issue claims the free one only and lists the held one.
- A design over the same pair proposes the free one and lists the other as `held`.
- A milestone with only held issues left is not offered, and is offered again without the label.
- `config-template.md` documents the setting.
