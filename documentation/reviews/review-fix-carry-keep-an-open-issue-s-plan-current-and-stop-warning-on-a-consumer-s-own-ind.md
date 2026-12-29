---
type: review
summary: "Review artifact for issue #4007 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-29
last_updated: 2026-12-29
issue: 4007
---

# Review: `claude/issue-4007-carry-open-plan` (0f5cbfd50, then shortened to fit the size limit)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

## Findings

One independent review of 610669bcd found 1 BLOCK, 4 WARN and 3 INFO. The recheck of 0f5cbfd50 approved.

| Severity | Finding | Result |
|---|---|---|
| BLOCK | The rule for `--issue-stays-open` followed the words `Part of #N`, which every stacked pull request uses for an issue it closes later | fixed: it follows whether the issue closes |
| WARN | No remedy for a plan carried with the wrong setting | fixed |
| WARN | The retrospective hunt also matched copies of the live ledger | fixed |
| WARN | Five places still described the old behaviour | fixed |
| WARN | No test that a later closing pull request archives the plan | fixed |
| INFO | The flag was not named for the review promotion and the adopted-entry carry | fixed |
| INFO | `booleanFlag` was written again by hand | fixed |
| INFO | The eval permission list does not know the flag | left: no fixture carries a partial pull request |
