---
type: plan
summary: "Retroactive plan: the carry keeps the plan of an open issue current, reports a consumer-owned root index as a note, and ledger rows are never removed"
status: archived
outcome: implemented
review_trigger: "on issue-close #4007"
created: 2027-01-02
last_updated: 2027-01-02
issue: "#4007"
track: quick
adopted_pr: 4008
related: [documentation/decisions/ADR-075-doc-status-lifecycle-owned-by-blackhole.md, documentation/plans/plan-carry-step-guards-a-foreign-root-documentation-index-header.md]
---

# Plan - Issue #4007

## Objective

This plan was written after the implementation. It describes the diff of pull request #4008 as it stands at head `911ff3fd25`; it did not guide that work.

The pull request fixes three behaviours that hurt a consumer repository:

1. The carry archived every plan with `outcome: implemented`, even when the issue stayed open after the merge.
2. A root documentation index owned by the consumer repository was reported as a skipped entry on every carry, and each skipped entry is logged as a finding.
3. The findings-ledger rules told agents to move rows into an untracked folder and remove them from the ledger.

Root cause: the carry assumed that every pull request closes its issue, and used one channel (the skipped entry) for both a failure and a normal state. The caller knows whether the issue closes, so it now says so; the default is unchanged.

## Public surface

- New switch `--issue-stays-open` on `scripts/carry-staged-artifacts.ts`. A value after it exits 2 with the usage text.
- New stderr line `carry-staged-artifacts: note: ...`. A foreign root index produces this line instead of a skipped entry and no longer carries `V-INT-01`.
- `CarryOutcome` gains `notes`, the carry options gain `issueStaysOpen`, and `regenerateRootDocIndex` returns the note or `null` instead of nothing.

## Internal changes

- A `route: plan` entry is archived only when the issue does not stay open; otherwise its status is normalized like any other document and it gets no `outcome`.
- The reference texts, the architecture note, the decision log and a dated amendment to ADR-075 agree with the new behaviour.
- Comments in the two state scripts that described a ledger rotation no code performs now say what happens.
- The implementer definition was shortened to stay under its size limit, and its eval fixture was recorded again.

## Touch-Paths

- `scripts/carry-staged-artifacts.ts`
- `scripts/carry-staged-artifacts.test.ts`
- `scripts/lib/carry-staged-artifacts.ts`
- `scripts/lib/carry-staged-artifacts.test.ts`
- `scripts/lib/carry-writer.ts`
- `scripts/lib/carry-writer.test.ts`
- `scripts/lib/state-branch.ts`
- `scripts/lib/state-write-guard.ts`
- `src/references/blackhole-state.md`
- `src/references/doc-governance.md`
- `src/references/findings-ledger.md`
- `src/references/gate-modules/11-promote-review-artifact.md`
- `src/references/gates/10-carry-staged-artifacts.md`
- `src/references/hunt/retrospective.md`
- `src/references/state-branch.md`
- `ARCHITECTURE.md`
- `documentation/INDEX.md`
- `documentation/decisions/ADR-075-doc-status-lifecycle-owned-by-blackhole.md`
- `documentation/reference/decision-log.md`
- `documentation/reviews/review-fix-carry-keep-an-open-issue-s-plan-current-and-stop-warning-on-a-consumer-s-own-ind.md`
- `fixtures/evals/fixtures.lock.json`
- `fixtures/evals/workers/implementer-tdd-and-branch/effects.json`
- `fixtures/evals/workers/implementer-tdd-and-branch/manifest.json`
- `fixtures/evals/workers/implementer-tdd-and-branch/transcript.jsonl`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

Updated in the pull request: the references listed under Touch-Paths, `ARCHITECTURE.md`, the decision log, the ADR-075 amendment, the review document and its index row.

## Task Breakdown

Each task is already done in the pull request. Its criterion is what a reader can check at the head named above. This plan claims no test run of its own.

- [ ] **Keep the plan of an open issue current** (issue criterion 1): add the switch and pass it down to the status step. — **AC**: in `scripts/lib/carry-staged-artifacts.test.ts`, `a route plan entry with status %s lands current with no outcome when the issue stays open` passes for `current` and `draft`, and `a route plan entry lands archived plus outcome implemented, in place` still passes.
- [ ] **Archive on the closing carry**: a carry without the switch archives a plan inherited from the parent branch, so the pull request that closes the issue archives a plan an earlier one kept current. — **AC**: in `scripts/carry-staged-artifacts.test.ts`, `rewrites an inherited doc, keeps a branch-modified one and reports it, exit 0` under `carry-staged-artifacts CLI — existing targets (issue #1831)` asserts `status: archived` and `outcome: implemented` on the inherited plan.
- [ ] **Reject a value after the switch**. — **AC**: `--issue-stays-open with a value exits 2 with usage on stderr` in `scripts/carry-staged-artifacts.test.ts` passes.
- [ ] **Report a consumer-owned index as a note** (issue criterion 2): the file stays byte-identical; a refused, unreadable or unwritable index is still a skipped entry. — **AC**: `a consumer index with a non-blackhole header is left byte-identical and reported as a note` (`scripts/lib/carry-staged-artifacts.test.ts`), `returns a note, not a skipped entry, when documentation/INDEX.md is foreign` (`scripts/lib/carry-writer.test.ts`) and `--issue-stays-open keeps the plan current, and a consumer index is one note with exit 0` (`scripts/carry-staged-artifacts.test.ts`) pass.
- [ ] **Never remove a ledger row** (issue criterion 3): the rules state that a row stays, and the retrospective hunt still reads snapshots an older campaign left, without counting a copy of the live ledger. — **AC**: `git grep -niE 'prune from|rotated (ledger|snapshots)|ledger rotat|findings rotat' -- src ARCHITECTURE.md` returns nothing; no exemptions.
- [ ] **Align the gate texts**: gate 10 and gate module 11 tell the caller when to pass the switch, that every carry of one pull request takes the same one, and how to correct a wrong one. — **AC**: `src/references/gates/10-carry-staged-artifacts.md` and `src/references/gate-modules/11-promote-review-artifact.md` both name `--issue-stays-open`.
- [ ] **Regenerate and record** (issue criterion 4 rests on the tests above): build the dist trees and record the implementer eval again. — **AC**: a build leaves the tree clean and CI is green on the head.

## Known limits

Raised by review, not part of this pull request:

- A blackhole-generated root index that was damaged is also reported as a note only.
- The eval permission list does not know the new switch.
- The sweep advice for an out-of-date carried plan does not mention the switch.
