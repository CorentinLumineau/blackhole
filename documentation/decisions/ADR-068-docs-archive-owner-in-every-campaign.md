---
type: adr
summary: "Every campaign with docs governance on owns the deprecated-to-archived doc transition: a native doc-curate script, one batched archive issue per campaign, and campaign-complete withheld while archivable docs have no task; no kaizen gate, no mercure dependency"
status: accepted
review_trigger: "on a change to the deprecation window, the archive terminus, or the campaign-complete criteria"
created: 2026-11-30
last_updated: 2026-11-30
related:
  - documentation/decisions/ADR-021-durable-artifact-staging.md
---

# ADR-068: Docs archive owner in every campaign

## Status

Accepted - 2026-11-29, owner decision on issue #1397 (/blackhole decide round): concept approved, a native `doc-curate.ts` with dry run by default and `--apply`, ADRs excluded, one archive issue per campaign, completion withheld while archivable docs have no task.

## Context

Supersede and deprecate already have owners (implementer diff under V-DOC-GOV-04, the declared-ADR stamp at carry). The deprecated-to-archived step had none: `doc-governance.md` called it a deliberate curate step and named no actor. Detection existed only as an advisory string in `evaluateDocTreeHealth`, written to a signal nothing reads. A hunt heuristic would not reach campaigns with kaizen off, which is the default, and the detector also reported ADRs that must never be archived.

## Decision

1. `scripts/doc-curate.ts` is the one mover: dry run by default, `--check` for exit-code use, `--apply` to move. Candidates come from the existing detector and `DOC_HEALTH_THRESHOLDS`; `decisions/**` and `INDEX.md` are never candidates.
2. The orchestrator files at most one batched `docs-lifecycle: archive` issue per campaign through Continuous Discovery, gated only on `docs_governance.enabled` and an existing `documentation/` directory.
3. Campaign complete is withheld while `doc-curate.ts --check` finds candidates and no such issue is open.
4. The archive task is an ordinary implementer PR; no orchestrator write reaches the tree.

## Alternatives Considered

| Option | Why not |
|---|---|
| Fourth `docs` hunt heuristic | Kaizen is opt-in; the monorepo campaign has it off, so it gets no coverage |
| Delegate to mercure `/x-docs curate --apply` | It asks per doc, which a campaign worker cannot answer |
| Archive inside every docs-touching PR | Breaks Touch-Paths and never fires where issues touch no docs |

## Consequences

- Every campaign with docs governance on gets one bounded lifecycle task instead of a growing tree.
- Campaign complete gains one criterion behind the existing flag; easy to revert.
- Shipped-plan archival stays with #1404; a status-page line for the count is a follow-up slice.
