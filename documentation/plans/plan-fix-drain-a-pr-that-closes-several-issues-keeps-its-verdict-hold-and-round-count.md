---
type: plan
summary: "The review verdict, the merge hold and the round count belong to the pull request, not to one of its issues"
status: archived
outcome: implemented
review_trigger: "on issue-close #3183"
created: 2026-12-24
last_updated: 2026-12-25
issue: "#3183"
track: quick
supersedes_adr: null
---

# Plan - Issue #3183

## Objective
A pull request that closes several issues is reviewed once per head, has one round limit, and is not merged while one of its issues is held.

## Touch-Paths
- `scripts/lib/campaign-status/queue.ts`
- `scripts/lib/record-review.ts`, `scripts/lib/record-review.test.ts`
- `scripts/lib/record-ci-fix.ts`, `scripts/lib/record-ci-fix.test.ts`
- `scripts/lib/forge-sync.ts`, `scripts/lib/forge-sync.test.ts`
- `scripts/lib/pareto-order.ts`, `scripts/lib/pareto-order.test.ts`
- `src/references/merge-gate.md`, `src/references/ci-diagnosis.md`, `src/references/phase-review.md`, `src/references/review-core.md`, `src/references/queue-dag.md`
- `documentation/reference/decision-log.md` (the decision records)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`merge-gate.md` § 1 reads the hold and the merge order of every issue of the pull request. The other four say which fields are written on all entries and which on one.

## Root cause
Three facts about a pull request are stored on a queue entry, which stands for an issue. The two recorders write them on the one issue they are called with, and `prCarrier` takes the earliest step among the entries that are not held. An entry without the fact therefore wins over the one that has it.

- **Chosen**: the recorders write the verdict, the round count and the once-per-head stamp on every open issue of the pull request. The forge sync gives them to an issue that joins later, which also repairs a queue written before this change. `prCarrier` lets a hold on one issue stop what it would stop on its own entry.
- **Rejected**: write `notes`, `phase` and `status` of a CI fix round on every entry as well. It would overwrite the owner note of another issue and set a blocked one to `ready`. The token on one entry already decides for the pull request.
- **Rejected**: let any hold spread. A `merge_hold` would then stop a CI fix, which it does not on a single issue, and a lane note or a missing route is about one issue.
- **Harder alternative**: store these facts once, in a `prs` map of the queue. It removes the copies, but changes the schema and every reader of `last_review`, `review_iteration` and `merge_hold`, and needs a migration.

## Task Breakdown
- [ ] **Specs first**: one per acceptance criterion with `last_review` and no `ai-review` label, for both orders of the two entries; the note and status of the other issues stay; an issue that joins later; a verdict of an older head is given to nobody. — **AC**: they fail before the change.
- [ ] **State**: `openIssuesOfPr` and `prReviewOf`, used by both recorders and the forge sync. — **AC**: a verdict or a round is on every open issue of the pull request after one write, and the same head counts once through whichever issue.
- [ ] **Order**: the holds in `prCarrier`. — **AC**: no merge action and no worker for a pull request the owner holds; a `ci-fix` still starts beside a `merge_hold`.
- [ ] **Text**: the five references. — **AC**: `mergeEligible` reads the hold on every member.

## Scope Amendments
- 2026-12-25 — widen — `e2e/scenarios/ci-fix-rounds/**` — the scenario puts two issues on one pull request, so its seed and golden files follow the shared round count.
- 2026-12-25 — widen — `scripts/lib/record-adoption.ts` — an issue that adopts another pull request must leave its old verdict and round count behind.
- 2026-12-25 — widen — `scripts/lib/record-adoption.test.ts` — the spec of that change.
- 2026-12-25 — widen — `scripts/lib/promote-review-artifact.ts` — one review is recorded on one issue, so the review document reads the rows of the pull request.
- 2026-12-25 — widen — `scripts/promote-review-artifact.test.ts` — the spec of that change.
- 2026-12-25 — widen — `scripts/lib/state-write-guard.ts` — the forge sync now writes the review state together with the link of a pull request, and the guard refuses a field it does not list.
- 2026-12-25 — widen — `scripts/lib/state-write-guard.test.ts` — the spec of that change.
- 2026-12-25 — widen — `scripts/forge-sync.test.ts` — the spec of the guarded write.
