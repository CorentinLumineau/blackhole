---
type: plan
summary: "The queue takes issues only from trusted authors; any other issue waits for the owner on every path into the queue"
status: archived
outcome: implemented
review_trigger: "on issue-close #3214"
created: 2026-12-24
last_updated: 2026-12-28
issue: "#3214"
track: standard
supersedes_adr: null
---

# Plan - Issue #3214

## Objective
An issue becomes ready work only when its author is trusted. Any other issue stays in the queue as waiting for the owner, and nothing of its text is used until the owner accepts it.

## Touch-Paths
- `scripts/lib/author-trust.ts` (new: the one rule)
- `scripts/lib/forge-adapter/` (author and association on every adapter, and when the text was last edited)
- `scripts/lib/forge-sync.ts`, `scripts/forge-sync.ts` (sets and clears the hold)
- `scripts/lib/state-write-guard.ts`, `scripts/lib/state-branch.ts`, `schemas/queue.json` (keep the hold, also when two copies of the queue are merged)
- `scripts/claim.ts`, `scripts/lib/initiative-claim.ts`, `scripts/initiative-claim.ts`, `scripts/lib/route-artifacts.ts`, `scripts/lib/record-route.ts`, `scripts/lib/record-adoption.ts`, `scripts/lib/pareto-order.ts`, `scripts/lib/pareto-score.ts`, `scripts/pareto-score.ts`, `scripts/lib/pr-dependencies.ts`, `scripts/lib/pr-drain.ts`, `scripts/lib/backlog-hygiene.ts`, `scripts/backlog-hygiene.ts` (read the hold)
- `scripts/lib/campaign-status/` (shows the hold)
- `scripts/lib/record-ci-fix.ts`, `scripts/lib/record-group.ts`, `scripts/lib/settle-review.ts`, `scripts/lib/lifecycle-move.ts`, `scripts/lifecycle.ts`, `scripts/lib/state-branch.ts` (write a note or a status under the hold)
- `scripts/issue-text.ts` (new: how agents read an issue), `workflows/campaign-chains.js` (names it in every prompt), `scripts/lib/plan-critic.ts` (a critic that got no text has not run)
- `src/SKILL.md`, `src/references/`, `src/agents/` (the pages that name these steps)
- `scripts/lib/claim-cli.ts` (the config key `trusted_authors`), `scripts/lib/merge-gate/review-comment.ts` (reads a moved export, see below)
- `scripts/lib/e2e/fake-forge.ts` (serves an author, an association and an edit time)
- `e2e/scenarios/ingest-outside-author/`, `e2e/behaviours.md`, `fixtures/evals/fixtures.lock.json` (regenerated)

## Consumers of moved exports
`scripts/lib/author-trust.ts` now owns what `scripts/lib/forge-sync.ts` exported for the trust rule. Every reader imports it from there:
- `OWNER_ASSOCIATIONS`: read through `isOwnerAssociation` by `scripts/forge-sync.ts` and `scripts/lib/merge-gate/review-comment.ts`, the merge gate's check of who wrote a review comment. The rule is the same one: owner, member or collaborator.
- `ACCEPT_LABEL`, `OUTSIDE_AUTHOR`: before the move only `scripts/lib/forge-sync.ts` and its test read them.

## Documentation Impact
- `src/references/trusted-authors.md` is the one description; the other pages point to it.
- `src/references/config-template.md`: the key `trusted_authors`.
- `src/references/queue-dag.md`: the fields `awaiting_acceptance`, `held_from` and `accepted_text`.

## Approach
- **Chosen**: one marker on the queue entry, `awaiting_acceptance`. The forge sync alone sets and clears it, the state write guard refuses work on an entry that has it, and every step that starts work reads it through one function. The hold lies over the entry: the sync takes it off, runs its steps on what is under it (`held_from`) and puts it back, so no step can end the wait and an acceptance ends no other wait. An acceptance covers one text (`accepted_text`): it counts when the forge says it came after the last edit, and the campaign itself never edits that text. Agents get the text of an issue from one command, `scripts/issue-text.ts`, which judges the text it just read; it takes the place of a read each phase did anyway.
- **Rejected**: compare the text with the one the last sync saw. An edit made and undone between two syncs would not show, and an acceptance would depend on when a sync ran.
- **Rejected**: on Gitea and GitLab, take the update time of the issue for its last edit. It is one time for every activity, so it does not show which text a comment was written for. There the owner lists the author or files the issue.
- **Rejected**: leave such an issue out of the queue. The owner would not see it, and a step that names an issue by number would find no entry that says no.
- **Rejected**: check the author again in every step. Each step would need its own forge read, and one forgotten step would be a different rule.
- **Rejected**: trust every bot. A bot's name says nothing about who runs it, so a repo lists its own in `trusted_authors`.

## Task Breakdown
- [ ] **Rule**: association owner, member or collaborator, or a login in `trusted_authors`; anything unknown is not trusted. — **AC**: a trusted author, an untrusted one, a listed and an unlisted bot and a missing author each have a case.
- [ ] **Adapters**: GitHub states the association; Gitea and GitLab read the author's access once per author and run. — **AC**: a failed read is not trusted, and the sync names it.
- [ ] **Sync**: an untrusted issue is `blocked` with a neutral title and no field from its text; on GitHub an owner comment or the label `ready` after the last edit accepts it; on a forge that states no edit time nothing on the issue does; a changed text waits again. — **AC**: an entry that exists already gets the same treatment, and an acceptance older than the last edit accepts nothing.
- [ ] **Guard and steps**: claim, initiative claim, route record, adoption, score, order, dispatch and drain refuse or skip an entry that waits. — **AC**: each step has a case that fails without its check.
- [ ] **Text for agents**: one command reads and judges the text, and every role uses it. — **AC**: a claimed issue edited since its acceptance gives an error and none of its text.
- [ ] **Status**: the entry is shown as waiting for the owner, with the step to take. — **AC**: a report case and an owner-gate case.
- [ ] **End to end**: one scenario with an outside author and a listed bot. — **AC**: the golden shows the first held without a score and the second ready.
