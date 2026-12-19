---
type: analysis
summary: "Root-cause investigation for issue 2599: drainStep and readyHold in pareto-order.ts read only free-text notes and never consult answered owner decisions, so PD-53 holds on PRs 2455, 2470 and 2471 are lost when a note is dropped; ranks three hypotheses and proposes durable-hold and decision-lookup fixes, with a note that refs list issues 2454 and 2469 only through their PRs."
status: current
created: 2026-12-19
last_updated: 2026-12-19
review_trigger: "on file change"
issue: 2599
confidence: 70
computed_at_revision: null
---

# Investigation: wave-plan schedules review of PRs an answered owner hold (PD-53) still holds

> `computed_at_revision` is null: no routing record for #2599 exists in `findings-ledger.json` `routing_decisions` (searched by `issue_ref`) and the queue entry has no `route` key, so no `route.revision` could be read. Router must route #2599 before this stamp can be reconciled.

## Symptoms

- Catchup bootstrap on 2026-12-19 chose #2454 (PR #2470) as a `drain` / `review` unit (issue body).
- Queue entries #2427, #2454 and #2469 were `status: ready`, `phase: review`, `notes: "auto-sync ingest"`, no hold marker, although PD-53 (`owner-decisions.json`, answered 2026-12-17) holds their PRs as drafts.
- Current state (read-only check): all three entries now carry the hand-restored note `awaiting-user: PD-53 hold — PR stays draft until the e2e baseline is empty and a passing attestation is committed`. The note matches `OWNER_GATE` in `scripts/lib/pareto-order.ts`, so the hold is only in effect because of that hand edit.

## Hypotheses

Ranking was done on evidence strength, not convenience. H1 leads because its evidence is a direct read of the decision path; it was not demoted for being inconvenient to test.

1. **H1 (ranked first): the drain decision path never consults answered owner decisions.** `drainStep` and `readyHold` in `scripts/lib/pareto-order.ts` (lines 53-96) read only `notes`, `labels`, `pr_facts`, `last_review`, `dispatch` and `adopted`. Nothing in that path reads `owner-decisions.json`.
   - For: the lookup is absent from the decision path. Every `.refs` consumer under `scripts/lib` is `owner-approval.ts` (PR-merge binding, line 44), `decision-journal.ts` (journal display) or `campaign-status/decision-rows.ts` (display). None feeds `drainStep`.
   - Against: none directly. The hold works today only through the hand-restored note.
2. **H2: a re-ingest drops the hold note.** `ingest()` in `scripts/lib/forge-sync.ts` (line 285) writes `notes: 'auto-sync ingest'`.
   - For: the code path exists, and the issue reports the note was lost.
   - Against: `reconcile()` (forge-sync.ts, around lines 300-310) keeps `notes`, because it spreads the existing entry. `ingest()` runs only for issue keys absent from `queue.json`. The loss therefore needs the entry to be removed or rebuilt first. The trigger event was not found: a search of `.blackhole/archive` for `2427` matched only findings-ledger snapshots, not a queue snapshot. That is absence of evidence, not proof that no removal happened.
3. **H3: no stacked-PR base check.** A grep for `baseRefName`, `base_ref` and `.base` in `scripts/lib/pareto-order.ts` and `scripts/wave-plan.ts` returned nothing.
   - For: the issue says #2470 is stacked on held #2455 (base `claude/issue-2427`), and the planner did not catch it.
   - Against: this is a second, separate gap. It does not by itself explain the PD-53 miss, and the planner's full call graph was not traced.

## Root Cause

**Confirmed by code trace and a read-only `drainStep` probe (run with `~/.bun/bin/bun`):** the hold is carried only as free-text `notes` that `drainStep` regex-matches. Answered decisions (`owner-decisions.json` `refs`) are never consulted, so any entry whose notes lack an `OWNER_GATE` token falls through to `worker('review', 'light')`. Static trace for an entry with `pr: 2455`, no `dispatch`, no `adopted`, no `pr_facts`, no `last_review`, and notes `auto-sync ingest`: no branch matches, so the result is `review`. This matches the reported symptom. With the hold note present, the same entry resolves to `held('owner')`.

Probe result: notes `auto-sync ingest` gave `{kind: worker, step: review, weight: light}`; the PD-53 hold note gave `{kind: held, reason: owner}`. The probe matched the static trace.

**Lookup detail for any fix:** PD-53 `refs` are `[2427, 2455, 2470, 2471]`. Issues #2454 and #2469 are not in `refs`, and they are reachable only through their PRs (#2470 and #2471). A lookup keyed on issue number alone would miss them. The match must test both `entry.pr` and the issue number.

**Trigger (H2) unconfirmed:** the event that removed the durable hold note was not identified.

**Confidence:** 70. The H1 mechanism is confirmed by code reading. The H2 trigger and the H3 base gap are not confirmed.

## Resolution

Options from the issue, with evidence notes:

- **A. Durable hold on resolve.** When `campaign-record.ts resolve` records a hold answer, write it into each referenced entry in a way that survives forge-sync reconcile and re-ingest. Evidence: `reconcile` keeps `notes`, so this closes H2 only if the entry is also rebuilt. It does not close H1 for entries that never received the write.
- **B. Consult answered decisions in the drain path.** Have `drainStep` and `readyHold` look up answered owner decisions whose `refs` match the entry's issue number or its PR number. Evidence: this closes H1 for every entry, including re-ingested ones, and it covers the #2454 and #2469 lookup detail above.
- **C (separate issue).** Hold a PR whose base branch is another held entry's PR head. Evidence: H3 has no check today. The note should file this as its own issue unless the owner folds it in.

Acceptance criterion from the issue, unchanged: with PD-53 answered as a hold and the queue re-synced, `wave-plan.ts plan` lists #2427, #2454 and #2469 under `held` with reason `owner`, never as a `review` unit.

Not executed: no fix was made, no queue state was written, and no test was run. Verification belongs to the implementing agent.
