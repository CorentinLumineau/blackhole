---
type: plan
summary: "The planned step of a pull request follows a body fix or an owner answer that does not move its head"
status: archived
outcome: implemented
review_trigger: "on issue-close #3188"
created: 2026-12-24
last_updated: 2026-12-25
issue: "#3188"
track: standard
supersedes_adr: null
---

# Plan - Issue #3188

## Objective
After a fix in the pull request body, or after the owner answers a stop at the round limit, the wave plan names the right next step without a new commit.

## Touch-Paths
- `scripts/settle-review.ts`, `scripts/settle-review.test.ts`
- `scripts/lib/settle-review.ts`, `scripts/lib/settle-review.test.ts`
- `scripts/record-ci-fix.ts`, `scripts/lib/record-ci-fix.ts`, `scripts/lib/record-ci-fix.test.ts`
- `scripts/lib/campaign-status/blocked-classes.ts`, `scripts/lib/campaign-status/owner-gate.ts`
- `scripts/lib/forge-sync.ts`, `scripts/lib/forge-sync.test.ts`
- `e2e/scenarios/ci-fix-rounds/**` (a new pull request that is settled in the scenario)
- `src/references/review-core.md`, `src/references/ci-diagnosis.md`, `src/references/phase-review.md`, `src/references/phase-loop.md`, `src/references/queue-dag.md`
- `documentation/reference/decision-log.md` (the decision records)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`review-core.md` gets the section that says how to settle a verdict on the same head. The other references point there.

## Root cause
A verdict and a round count are cleared by one event only: a new head. Two answers do not produce one, a fix in the pull request body and a decision of the owner, and nothing records them. The planner therefore keeps reading the old verdict. The stop after the last CI fix round has the same gap from the other side: it leaves a note but not the status that the owner's question list is built from.

- **Chosen**: one command, `settle-review.ts`, that records the answer on every open issue of the pull request. The planner stays unchanged, since it reads the same two fields.
- **Rejected**: a `settled` marker beside the verdict. Every reader of `last_review` would have to know it, and it says no more than an absent verdict does.
- **Rejected**: let the forge sync notice that the body changed. An edit does not say that the finding is fixed, and the sync would have to store a copy of every body.
- **Harder alternative**: keep a history of verdicts per head instead of the last one. It would show each round and answer, but needs a schema change in every reader, and nothing asks for that history today.

## Task Breakdown
- [x] **Specs first**: the planned step after each answer, for a pull request with one issue and with several; a repeated verdict counts once; an answer that does not fit is refused. — **AC**: they fail before the change.
- [x] **Command**: `settle-review.ts` and its planner. — **AC**: each of the five answers gives the step of the table in `review-core.md`.
- [x] **Question**: exhausted CI fix rounds set `status: blocked`, and their card names the command. — **AC**: `blockedReturnDecisions` returns a card for the entry.
- [x] **Reset**: the forge sync resets the count at a merge, where it keeps `rounds_to_lgtm`, and when the pull request closes unmerged. — **AC**: no step of `phase-loop.md` asks an agent to reset it.
- [x] **Text**: the five references. — **AC**: every reset that `review-core.md` names is done by a script.

## Scope Amendments
- 2026-12-25 — widen — `scripts/lib/campaign-status/queue.ts` — the refusal for an issue linked to another pull request named no way out when the sync keeps the old link (review of #3183)
- 2026-12-25 — widen — `scripts/lib/record-review.test.ts` — the spec of that message
- 2026-12-25 — widen — `src/agents/orchestrator.md` — the blocked-turn escalation replaced the note the answer is read from (review round 1)
- 2026-12-25 — widen — `fixtures/evals/fixtures.lock.json` — the lock follows the agent text
- 2026-12-25 — widen — `src/references/decision-parking.md` — the playbook that applies the answers did not know the new card (review round 1)
- 2026-12-25 — widen — `src/references/forge-sync.md` — the release rules name the note that only the command answers (review round 1)
- 2026-12-25 — widen — `src/references/hunt/retrospective.md` — it named a new plan as the only answer that restarts the count (review round 1)
- 2026-12-25 — widen — `scripts/lib/record-group.ts` — a member that leaves the group took the question about the shared pull request with it (review round 1)
- 2026-12-25 — widen — `scripts/lib/record-group.test.ts` — the spec of that move
- 2026-12-25 — widen — `scripts/lib/record-adoption.ts` — an adoption of an unlinked entry kept the question about another pull request (review round 2)
- 2026-12-25 — widen — `scripts/lib/record-adoption.test.ts` — the spec of that case
- 2026-12-25 — widen — `scripts/record-adoption.ts` — its header names the exception
- 2026-12-25 — widen — `scripts/lib/pareto-order.ts` — one predicate for a note that somebody still has to answer, read by the two writers of the limit (review round 2)
- 2026-12-25 — widen — `scripts/lib/campaign-status/types.ts` — the once-per-head stamp was not declared on the queue entry, and the command reads it

## Dependency Blast-Radius
An entry at the round limit is now `blocked`. The readers of that status, and what each does with it:

| Reader | Effect |
|---|---|
| `blockedReturnDecisions` (`owner-gate.ts`) | asks the owner, which is the purpose |
| `drainStep`, `isPrHeld` (`pareto-order.ts`) | no change: the note held the pull request before |
| the blocked-entry recheck of the forge sync | skips the entry: neither an older decision nor a landed blocker answers the limit |
| the closed-unmerged row of the forge sync | drops the question with the pull request, and keeps another question on the issue |
| a link to another pull request (`takenBy`, for the sync and for `record-adoption.ts adopt`) | drops the question with the old count, also on an entry that had no link yet |
| `planSplitMember` (`record-group.ts`) | moves the question to the lead, or to another open member when the lead is finished |
| the Blocked-Iteration escalation (`orchestrator.md`) | leaves the entry alone |
