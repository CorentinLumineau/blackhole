---
type: plan
summary: "Every protocol text splits an issue on separately-revertable concerns, never on size"
status: archived
outcome: implemented
review_trigger: "on issue-close #3179"
created: 2026-12-24
last_updated: 2026-12-24
issue: "#3179"
track: quick
supersedes_adr: null
---

# Plan - Issue #3179

## Objective
An agent gets the same answer to "do I split this issue" from every text it may read first.

## Touch-Paths
- `src/references/blackhole-protocol.md`
- `src/references/campaign-prompt.md`
- `src/references/phase-plan.md`
- `src/references/clarify-gates.md`
- `src/references/issue-splitting.md`
- `src/references/epic-orchestration.md`
- `documentation/architecture/adaptive-routing.md` (the `needs_split` row of the situation table)
- `scripts/pr-sizing-docs-contract.test.ts`
- `documentation/reference/decision-log.md` (the decision records)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
The six texts are the change, with the `needs_split` row of `documentation/architecture/adaptive-routing.md`, which gave size as the reason too. `src/SKILL.md` has a similar index line, but two open pull requests hold that file; it has its own ledger row.

## Approach
- **Chosen**: each place names separately-revertable concerns and keeps its pointer to `issue-splitting.md`, which stays the one place with the rule.
- **Rejected**: delete the sentences. The rule file is loaded in every session, and an agent that never opens `issue-splitting.md` would then have no rule at all.

## Task Breakdown
- [ ] **Spec first**: the contract spec reads the six files. — **AC**: it fails on the old text of each file.
- [ ] **Texts**: the wording. — **AC**: no place gives the size of an issue, a child or a pull request as a reason to split; each names separately-revertable concerns or the revert-unit rule.
