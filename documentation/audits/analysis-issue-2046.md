---
type: analysis
summary: "Pre-plan analysis of the shared decision-record contract design slice: conventions, ADR shape coherence and storage baselines"
status: current
created: 2026-12-08
last_updated: 2026-12-08
review_trigger: "on file change"
issue: 2046
confidence: 70
computed_at_revision: 2
---

# Analysis for issue 2046: shared decision-record contract (design slice)

Scope read from the issue body: a docs-only design slice that defines one decision-record contract shared by mercure and blackhole, and an ADR that lists the follow-up slices. Queue touch paths: `scripts/lib/campaign-status/**`, `templates/status/**`, `documentation/**`.

## Conventions Catalog

| Pattern | Source | Usage at this revision |
|---|---|---|
| Owner decisions appended by `decision --text` into `owner-decisions.json` | `scripts/campaign-record.ts:57` | Read by `scripts/lib/concept-approval.ts:31` (V-AUTO-03 concept-approval gate); listed in the single-writer set at `scripts/lib/state-protection.ts:14`; also referenced by two test files |
| Parked owner questions in `pending-decisions.json` (entity key `decisions`) | `scripts/lib/campaign-status/pending-decisions.ts:10-11`; resolve path `scripts/campaign-record.ts:68` | Module is the sole reader/writer of this file in `scripts/lib/campaign-status/` |
| Hard-choice, bugfix and refactor decision records, append-only and orchestrator-only | `scripts/decision-log-append.ts:155` (`appendDecisionRecords`), default log path `:227`, frontmatter `last_updated` check `:172`; the log's own header in `documentation/reference/decision-log.md` | Log file is 97,035 bytes and 185 pipe-table lines; header states rotation past 500 rows |
| Pareto line and `pareto:P*` label | `scripts/pareto-file.ts:5-6` (prints, never writes), `:35` | Consumed by prose filing sites via shell-out |
| Single-writer state file list | `.claude/rules/blackhole-state.md` Paths table | Lists `owner-decisions.json` and `pending-decisions.json` as durable state |
| ADR heading shapes | `scripts/lib/build/facts.ts:225-236` (`ADR_SHAPES.classic`, `ADR_SHAPES.designTrack`) | 39 of 78 files in `documentation/decisions/` carry the four classic headings (Context, Decision, Alternatives Considered, Consequences) |

Usage counts are approximate: the grep for owner-decisions output was truncated at 15 lines, so the non-test reference count is a lower bound.

Path mismatch: `templates/status/**` (queue touch path) does not exist. The status dashboard template is `templates/status-dashboard/index.html`. The board view code is `scripts/lib/campaign-status/board.ts` and the dashboard code is `scripts/lib/campaign-status/dashboard.ts`.

## Architecture Coherence

- **Four existing decision stores, three writers.** Owner decisions (`campaign-record.ts`), decision records (`decision-log-append.ts`, orchestrator-only) and Pareto lines (`pareto-file.ts`, print-only) each have a different writer and shape. A unified contract must either wrap these three or replace them. Replacing them is a change of existing behaviour. Wrapping them adds a fourth shape on top of three. The ADR has to state which one it does.
- **Concept-approval gate depends on the owner-decisions shape.** `scripts/lib/concept-approval.ts` reads `owner-decisions.json` to gate dispatch (V-AUTO-03, BLOCK). Any shape change to that file breaks a BLOCK gate, so the contract should leave that file's readable shape intact or migrate it under a test.
- **ADR shape is advisory.** V-ADR-08 (WARN) checks heading shape against `ADR_SHAPES`. Current ADRs do not all conform: ADR-059 carries an extra `## Amendment` section between Decision and Alternatives. The ADR this issue produces should pick one shape from `ADR_SHAPES` explicitly.
- **ADR status enum.** V-ADR-01 (WARN) requires a bare `accepted | superseded | deprecated` status in frontmatter.
- **Root index.** V-DOCHEALTH-02 (BLOCK) requires every doc under `documentation/` to have a root INDEX row. The carry step regenerates `documentation/INDEX.md` from frontmatter `summary`, so the new ADR and brainstorm need a `summary` field. This is a mechanism fact, not a risk.
- **Mercure side, convention split.** The mercure ADR corpus uses two header conventions. Newer records use frontmatter (for example ADR-140: `type: adr`, `status: accepted`, `supersedes: none`). Older records use a bold body header (for example ADR-001: `**Status**: Proposed`). A shared contract must pick one for both repos. Mercure also has `mercure-plugin/templates/adr-template.md`, which I did not read.
- **Scope drift.** The queue touch path `templates/status/**` matches nothing. If a plan copies it, the V-SCOPE-02 (WARN) check would exempt the real template `templates/status-dashboard/`. The plan should use the real path.
- **Uncommitted tree state.** `documentation/decisions/INDEX.md` is modified in the working tree and unrelated ADR-082 files are untracked. A PR for this slice should not carry those changes.

## Performance Baselines

No measurable runtime baseline applies to a docs-only design slice, so none is asserted. The only figures gathered are storage counts: `documentation/reference/decision-log.md` (185 pipe-table lines, 97,035 bytes, rotation past 500 rows) and `.blackhole/owner-decisions.json` (49,315 bytes).

## Uncertainty

- The owner-decisions usage count is a lower bound, as noted above.
- The mercure ADR template body was not read.
- Worktree copies under `.claude/worktrees/` were not scanned, to respect the filesystem scan cap.
- Confidence 70 reflects the route's `analysis: 75` minus the touch-path mismatch and the unread mercure template.
