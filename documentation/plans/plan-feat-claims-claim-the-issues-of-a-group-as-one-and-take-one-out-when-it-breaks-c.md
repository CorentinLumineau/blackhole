---
type: plan
summary: "feat(claims): claim the issues of a group as one, and take one out when it breaks CI"
status: archived
outcome: implemented
review_trigger: "on issue-close #2918"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2918"
track: standard
supersedes_adr: null
---

# Plan - Issue #2918

## Objective
Claim the issues of a group as one, and take one member out of a group when it alone holds the shared pull request back.

## Touch-Paths
- `scripts/claim.ts`
- `scripts/claim.test.ts`
- `scripts/record-group.ts`
- `scripts/record-group.test.ts`
- `scripts/lib/record-group.ts`
- `scripts/lib/record-group.test.ts`
- `scripts/lib/decision-events.ts`
- `scripts/lib/decision-events.test.ts`
- `scripts/lib/campaign-status/types.ts`
- `src/references/ci-diagnosis.md`
- `src/references/orchestrator-dispatch.md`
- `src/references/plan-template.md`
- `src/references/queue-dag.md`
- `src/references/review-core.md`

## Documentation Impact
`src/references/ci-diagnosis.md`: when and how to split a member out. `src/references/orchestrator-dispatch.md`: the group claim. `src/references/plan-template.md`: one member's work is in commits of its own. `src/references/queue-dag.md` and `src/references/review-core.md`: the field and the review route.

## Critical Files
- `scripts/claim.ts`
- `scripts/lib/record-group.ts`

## Codebase Conventions
- The claim ref decides who holds an issue (`acquireClaims`); the forge label follows it.
- `queue.json` is written through `installStateFile`, which checks a group as one record (`groupError`).

## Database/API Schema Changes
`claim.ts --claim` takes a comma-separated list; the answer to a list also has `issues`. The answer to one issue does not change. `record-group.ts` gains `--split <member>` and `--lane <name>`.

## Execution Strategy & Stop Conditions
- If a claim this campaign already held would be given back by a failed group claim, stop: only what the call won is undone.
- If a split can leave the queue changed while the claim of the member is still held, stop: release first, then write.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | One call claims every issue of a group or none | `scripts/claim.test.ts`, "a group claimed as one" |
| 2 | One call takes a member out; the rest keeps its claim | `scripts/record-group.test.ts`, "--split takes one member out" against real claim refs |
| 3 | The playbooks say when a member is split out | `ci-diagnosis.md` § Splitting a member out of a group, `review-core.md` item 6 |
| 4 | Tests cover a rival-held member, the split, and a split that leaves one issue | `scripts/claim.test.ts`, `scripts/lib/record-group.test.ts` |

## Task Breakdown
- [ ] **Claim**: a list is claimed as one. — **AC**: row 1 holds.
- [ ] **Split**: the pure function and its flag. — **AC**: rows 2 and 4 hold.
- [ ] **Playbooks**: when to split and in which order. — **AC**: row 3 holds.

## Sprint Contract
Done means the acceptance criteria of the three tasks above.

## Scope Amendments

- 2026-12-23 — widen — `e2e/scenarios/staging-groups-and-roadmap/golden/trace.json` — it holds the usage line of `record-group.ts`, which names the new flag.
- 2026-12-23 — correct — the answer to one issue does change in one case: without a lane, `--claim` on a closed issue answers `CLOSED` instead of `SKIP`. The old answer let a closed issue be dispatched.
- 2026-12-23 — widen — `src/references/config-template.md` — its two rows on `claim_labels` say when the labels are released, and a split member is a new case.
