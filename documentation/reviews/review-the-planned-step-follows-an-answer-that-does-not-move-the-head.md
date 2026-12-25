---
type: review
summary: "Review artifact for issue #3188 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-25
last_updated: 2026-12-25
issue: 3188
---

# Review: `claude/issue-3188` (20a2d1d)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #3242, branch `claude/issue-3188`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 2 BLOCK/WARN row(s) for issue #3188 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/campaign-status/queue.ts:91` | NONE | **INFO** | behindLimit strips only whitespace after the limit, so punctuation stays in front of the kept rest. A question joined by a bare semicolon (`<limit on PR #12>;awaiting-user: scope`, or `;` plus a newline, or `. `) becomes the note `;awaiting-user: scope` after `more-rounds`: status blocked, drainStep held owner, but blockedReturnDecisions gives 0 cards, because waitReason reads the kind of wait from the start. The first card says '#7 then still waits: ;awaiting-user: scope' instead of 'is asked next'. A lone trailing `.` or `;` leaves the entry blocked with that note and no `ci-red`. At 2c2edc2 the same notes gave ready / `ci-red`, and the question was lost. Reach is narrow: every script writer joins with '; ', so it needs a note edited by hand, and the escalation after three blocked turns brings it back to the owner. Possible fix: strip `[\s;.,]*` instead of `\s*`. |
| 2 | `scripts/lib/record-ci-fix.ts:99` | NONE | **INFO** | Low-confidence follow-on of the F-00129 fix. Two issues of one pull request can now both hold the limit (one was unlinked and the sync links it later, which is the PR body's third known limit). `more-rounds` then writes `ci-red` and ready/implement on both (settle-review.ts:61), while ci-diagnosis.md says the token goes on one issue only. Run: after settling, #7 and #8 both say `ci-red`. With the token cleared on #7 only, prCarrier(7) is 8 and #8 plans another `ci-fix` for the same pull request. At 2c2edc2 only #8 got the token in this sequence. merge-gate.md also clears `ci-red` when the head turns green, so the expected cost is at most one superfluous step. That last part is reasoned, not run. Possible fix: route only the first holder in settle-review.ts and clear the note on the others. |
