---
type: plan
summary: "Catch open stacked_on_pr children in land Gate 6 when effectiveParent does not resolve to an open member (issue 4164)"
status: current
review_trigger: "on issue-close #4164"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: land Gate 6 catches open `stacked_on_pr` children

Issue #4164. `childrenGate` (`scripts/lib/land/gates-forge.ts`) previously discovered stacked children only via `findStackedChildren(issues, parentIssue)` across open `landed` issues (`members` + `folded`). Because `effectiveParent` resolves `stacked_on_pr` to the first queue entry with `v.pr === stacked_on_pr` (even if closed/merged) and returns `null` when the parent PR is only referenced via `folded_into`, open children linked via `stacked_on_pr === input.pr.number` could be missed, causing Gate 6 to fail open (`PASS`) and skip both `child-tip-missing` and `merge-settings-unreadable`.

## Changes
- `scripts/lib/land/gates-forge.ts`: after collecting children via `findStackedChildren` across `landed`, also discover remaining open same-repo issues (status not in `DONE_STATUSES`) with `stacked_on_pr === input.pr.number` (excluding already-seen children, `landed` issues, and children whose `stacked_on` points to a different open parent PR), resolve their branch via `resolveIssueBranch`, and pass them through `deriveParentTips`, `planRepair`, and `mergeSettings` checks.
- `scripts/lib/land/gates-forge.test.ts`: TDD unit tests covering closed lower-numbered sibling shadowing, folded-only parent, closed `stacked_on` with matching `stacked_on_pr`, conflicting open `stacked_on` parent PR, deduplication, and ignoring closed/merged children.
