---
type: plan
summary: "Halted at the Pareto gate: blackhole-side consumption of a mercure doc contract has no contract to consume yet"
status: current
review_trigger: "on issue-close #1405"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan: docs-lifecycle duplicate mechanisms, blackhole side (G-18) - HALTED, low ROI

## Objective
Consume a mercure-owned doc schema, INDEX row grammar and ADR template through a shared contract, keeping only campaign-specific checks. Owner comment: none; the issue body is binding. Planning halts at the Pareto gate (planner Step 5): the work is not worth doing now, and its one real prerequisite does not exist yet.

## Pareto gate
Gain 3, Effort 8, Priority = 3 x (11 - 8) = 9. Below the 30 threshold, matching the issue's own "kept rescore (priority 9)". Recommendation: archive as low ROI, or park until the mercure-side contract (G-04) ships.

Evidence the effort estimate stands and the gain is capped:
- No shared contract exists to consume. `grep -rln "decision_kind\|schema_version" scripts src` finds only unrelated campaign-status code. The sibling plan `.blackhole/plans/issue-1406.md` records the same fact ("consuming a mercure `schema_version` waits for the mercure-side issue (G-04)"). Issue 1405 says to consume the contract; there is nothing yet to consume.
- No mercure checkout on this host, so mercure's `adr-template.md`, `check-doc-indexes.js` and `doc-debt-ratchet.js` cannot be read to design an adapter (the sibling plan reaches the same limit).
- The divergences are deliberate or already bridged: V-DOC-GOV-01 WARN vs HIGH is documented at `src/references/blackhole-vcodes.md:68`; `scripts/detect-doc-schema.sh` plus `doc-governance.md` § Repo Convention Precedence make the consumer repo's detected schema win; V-DOCHEALTH-01/02/04 BLOCK checks have no mercure equivalent by design.
- Adjacent slices are already planned separately: version-range drift (#1406) and status vocabulary (#1404). Remaining duplication is maintenance cost only, with no failing behavior.

## Touch-Paths
N/A - halted before any code change. No owner-gated paths: this repo has no `contributor-contract.json`.

## Documentation Impact
None - no doc changes while halted. If revived, the candidate sites are `src/references/adr-template.md` (shapes `classic` / `designTrack`, `ADR_SHAPES` in `scripts/lib/build/facts.ts`), `scripts/lib/doc-index-generate.ts`, `scripts/checks/doc-health.check.ts`, `src/references/doc-governance.md` and `documentation/audits/mercure-sync.md`.

## Revival condition (re-plan only when all hold)
1. Mercure publishes a versioned contract (G-04 mercure-side issue) covering doc frontmatter schema, INDEX row grammar and ADR template.
2. The contract is readable from a vendored snapshot, so blackhole needs no live mercure checkout.
3. Then re-plan as a Standard slice: read the contract in `detect-doc-schema.sh` / a pure TS reader, fall back to blackhole's own schema when absent (never fail), and leave V-AUTO / review re-render checks local.

## Task Breakdown
- [ ] **Archive recommendation**: orchestrator labels the issue low ROI / blocked-on-external (mercure G-04) and closes or parks it. - **AC**: queue finding recorded with `recommended_disposition: close` and the Pareto numbers above.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS (none; halted) |
| `schema_baseline` | PASS (no schema change) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS (no section) |
| `mitigation_concrete` | PASS (no section) |
