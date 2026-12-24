---
type: plan
summary: "A recheck entry with an unknown or missing verdict is refused instead of skipped"
status: archived
outcome: implemented
review_trigger: "on issue-close #3176"
created: 2026-12-24
last_updated: 2026-12-24
issue: "#3176"
track: quick
supersedes_adr: null
---

# Plan - Issue #3176

## Objective
A reviewer return whose recheck of an earlier finding cannot be read never ends in an approval.

## Touch-Paths
- `scripts/lib/worker-json/constants.ts`
- `scripts/lib/worker-json/shared-validators.ts`
- `scripts/lib/worker-json/validators/reviewer.ts`
- `scripts/lib/worker-json/reviewer-recheck.test.ts`
- `scripts/review-aggregate.ts`
- `scripts/review-aggregate.test.ts`
- `src/references/reviewer-schemas.md`
- `documentation/reference/decision-log.md` (the decision records)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`reviewer-schemas.md`, before § `recheck`: an entry with another verdict or a missing field is refused.

## Root cause
`recheck[]` and `verification[]` were added to the reviewer return without a check in `validateReviewer`. `review-aggregate.ts` tests `verdict === 'not_fixed'` and `verdict === 'fixed'`, so any other value falls through both and is dropped without a word. An open row keeps blocking by itself; a closed one is only reopened by the entry that was dropped.

- **Chosen**: one entry check in `shared-validators.ts`, used by `validateReviewer` and by the input check of `review-aggregate.ts`, which exits with the messages.
- **Rejected**: read an unknown verdict as `not_fixed`. It blocks, but hides that the reviewer's return is malformed, and a reviewer that meant `fixed` gets a fix round with nothing to fix.
- **Rejected**: put it in `unresolved_recheck`. That stops the approval too, but as `changes_requested`, so the review is recorded and the implementer gets a round for a typing error of the reviewer.
- **Harder alternative**: run the whole of `validateReviewer` in `review-aggregate.ts`. It would refuse returns the aggregate accepts today for reasons outside this issue, such as an old severity name.

## Added after the first review
`review-aggregate.ts` skipped wrong entries in two more inputs, for the same reason: a `criteria` row of a batch PR with the verdict `FAILED` counted as met, and a `refuted` entry of `--verification-file` without evidence downgraded a BLOCK. `validateReviewer` refuses both already, so the aggregate uses the same shared checks for them. No new touch-path.

## Task Breakdown
- [ ] **Spec first**: `validateReviewer` on an unknown and a missing verdict, a missing `finding_id` and `evidence`, for `recheck` and the verdict of `verification`; the aggregate command on a misspelled verdict for a closed prior row. — **AC**: the new cases fail before the change.
- [ ] **Check**: the entry checks, their use in both places, the text. — **AC**: the aggregate exits non-zero and names `recheck[0].verdict`; a return with valid entries, or without the arrays, gives the same result as before.
