---
type: analysis
summary: "Pre-plan analysis of why wave-plan still schedules review for PRs under the answered PD-53 owner hold: maps the hold consumers in pareto-order.ts (notes regexes, owner label, pure drainStep) and forge-sync.ts (ingest note, reconcile preservation, owner-decision recheck limited to blocked entries), compares the two candidate fixes (durable hold on resolve versus decision lookup in drainStep) on module-boundary fit, and lists the unverified points for the planner."
status: current
created: 2026-12-19
last_updated: 2026-12-19
review_trigger: "on file change"
issue: 2599
confidence: 75
computed_at_revision: null
---

# Analysis: wave-plan schedules review of PRs an answered owner hold (PD-53) still holds

`computed_at_revision` is null: `queue.json` entry #2599 has no `route` key and `findings-ledger.json` `routing_decisions` has no record whose `issue_ref` is 2599. No `route.revision` could be read at spawn time.

## Conventions Catalog

Touch paths (queue entry #2599): `scripts/lib/pareto-order.ts`, `scripts/lib/forge-sync.ts`.

| Pattern | Source | Usage |
|---------|--------|-------|
| Notes-regex hold consumed by `drainStep` (`OWNER_GATE`: `awaiting-user\|awaiting-plan\|linked-pr-landed\|awaiting-owner-on-return`) | `scripts/lib/pareto-order.ts:29` | Read at lines 61 and 68 (`drainStep`) and 92 (`readyHold`); 6 non-test `awaiting-user` occurrences across `scripts/` |
| `FOREIGN_HOLD` / `TRUNK_GATE` notes regexes | `scripts/lib/pareto-order.ts:26,30` | Read at lines 60, 67, 91 and 62, 69, 94 |
| Label-based owner gate (`ownerGateLabel` parameter, default `DEFAULT_OWNER_GATE_LABEL`) | `scripts/lib/pareto-order.ts:88,93` | `readyHold` only; passed through `heldOf` (line 101) |
| Pure hold decision over queue JSON (no I/O) | `scripts/lib/pareto-order.ts:53-110` | `drainStep`, `readyHold`, `heldOf`; consumed by `scripts/lib/initiative-design.ts:39`, `scripts/lib/campaign-status/roadmap-row.ts:45` |
| Ingest writes `notes: 'auto-sync ingest'` on a new entry | `scripts/lib/forge-sync.ts:285` | One construction site |
| Reconcile keeps existing entry fields via `...rest` spread (notes preserved) | `scripts/lib/forge-sync.ts:296-320` | `reconcile` |
| Durable hold preservation precedent (needs-chef label kept on open own PR so `drainStep` and wave-plan see it) | `scripts/lib/forge-sync.ts:505-514` | Existing pattern for a forge-side hold that must survive reconcile |
| Owner-decision recheck releases an owner-gated entry only when `status` is `blocked` (writes `RECHECK_RELEASED owner-decision <id>`) | `scripts/lib/forge-sync.ts:520-535` | Reads `owner-decisions.json` via `readOwnerDecisions` (`scripts/forge-sync.ts`); `status: ready` entries are not in this path's scope as read here |
| Lane hold note (`applyLane`) follows its own note only, never touches other notes | `scripts/lib/forge-sync.ts:312-319` | Explicit "any other note is never touched" contract |

Uncertainty: the `rechecks(entry)` predicate (`forge-sync.ts` around line 520) was not read in full; whether a `ready` entry with a PD-53 answer can ever reach the owner-decision branch is inferred from the `status: 'blocked'` guard in the comment at line 520 and not verified by execution.

## Architecture Coherence

- Hold state for a queue entry is currently spread over three stores: notes regexes (`pareto-order.ts`), a forge label (`ownerGateLabel`), and `owner-decisions.json` (read only by the forge-sync recheck, which targets `blocked` entries). `drainStep` and `readyHold` read the first two and never the third.
- Fix option 1 (durable hold written on `campaign-record.ts resolve`) matches the existing forge-sync precedent at lines 505-514 (a hold that reconcile preserves). It keeps `pareto-order.ts` pure and adds a write at resolve time. The write must survive `ingest()` for any entry it creates and the `...rest` reconcile path; reconcile already preserves notes, so the risk is limited to new-entry ingest.
- Fix option 2 (`drainStep` or `readyHold` consults answered owner decisions by `refs`) adds a third store to a module that is currently a pure function of the queue entry. It would require passing decisions into `drainStep`, `readyHold`, `heldOf` and their callers (`initiative-design.ts`, `roadmap-row.ts`), which is a wider signature change and crosses an I/O boundary the module does not own. This reads as a new pattern variant for an already-solved concern (the notes-regex hold), so it sits less coherently with the module boundary than option 1.
- The issue also asks that a PR whose base is another held entry's PR head be held. No existing consumer reads the PR base branch in `pareto-order.ts`; this is a new input to the hold decision, not a variant of an existing one.

## Performance Baselines

Omitted: no measurable latency, throughput or query-count baseline for the touched surface was found in the repository, and none was fabricated.

## Open Questions

- Whether `ingest()` is ever re-run over an existing entry (which would reset `notes`) is not verified here; the issue asserts it, and `forge-sync.ts:285` shows only the new-entry construction.
- Whether a resolve-time durable hold belongs in `campaign-record.ts` or `forge-sync.ts` is a design choice for the planner, not decided here.
