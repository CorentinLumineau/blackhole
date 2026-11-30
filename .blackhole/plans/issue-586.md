---
issue: 586
plan_base_commit: 4446419
track: standard
task_type: docs
rulings_checked_at: 4
design_approved_from: issue-586-design.md
---

# Plan - Issue #586

## Objective

Resolve the `V-PARETO-02` severity overload by **splitting** the two conflated rules (approved in
`issue-586-design.md`, ADR-022): keep `V-PARETO-02` as the **WARN** improvement-discovery label
matching 35 ledger uses and `reviewer.md` §6, and mint **`V-PARETO-03` (BLOCK)** for the Pareto
**filing gate** (Priority ≥ 30; ready-queue sort descending) with a mechanical enforcement site.
Remove the `#567` named exemption once severities agree. **ADR-021 D5 is upheld** — the
`V-PARETO-02` identifier and hunt-kind SSOT headings are not renumbered; a fresh code carries
the gate rule mercure's unrelated `V-PARETO-02` meaning still cannot occupy.

## Touch-Paths

- `src/references/blackhole-vcodes.md`
- `src/agents/reviewer.md`
- `src/references/phase-loop.md`
- `src/references/orchestrator-dispatch.md`
- `src/references/review-core.md`
- `src/references/blackhole-protocol.md`
- `src/references/worker-schemas.md`
- `src/references/hunt/filing.md`
- `src/references/hunt/parity.md`
- `src/references/hunt/*.md` (nine hunt-kind files carrying `## Scoring — V-PARETO-02 SSOT`)
- `src/agents/hunter.md`
- `scripts/checks/vcode-severity-sync.check.ts`
- `scripts/checks/pareto-filing-gate.check.ts` (new)
- `scripts/checks/pareto-filing-gate.check.test.ts` (new)
- `scripts/lib/build/facts.ts`
- `documentation/decisions/ADR-022-v-pareto-code-split.md` (carried from staging)
- `documentation/decisions/INDEX.md` (carried from staging)
- `ARCHITECTURE.md` (carried Active Constraints bullet from staging)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

- `documentation/decisions/ADR-022-v-pareto-code-split.md` — new ADR (staged, carry-step)
- `documentation/decisions/INDEX.md` — append Accepted row (staged)
- `ARCHITECTURE.md` — append one Active Constraints bullet on single-rule V-codes (staged)
- Hunt-kind `## Scoring — V-PARETO-02 SSOT` headings **unchanged** — they document the Priority
  formula for discovery scoring, not the filing gate; add a one-line cross-reference to
  `V-PARETO-03` only in `hunt/filing.md` and `hunt/parity.md` where gate vs label is discussed

## Critical Files

- `src/references/blackhole-vcodes.md`
- `src/agents/reviewer.md`
- `scripts/checks/vcode-severity-sync.check.ts`

## Codebase Conventions

- Edit `src/**` only; run `bun run build` before commit — never hand-edit dist trees
  (`ARCHITECTURE.md` Active Constraints)
- V-code table is SSOT in `src/references/blackhole-vcodes.md`; bump
  `scripts/lib/build/facts.ts` `VCODE_TABLE_ROW_COUNT` in the same PR when adding `V-PARETO-03`
- New checks follow `scripts/checks/*.check.ts` + co-located `*.check.test.ts`; bump
  `EXPECTED_CHECK_COUNT` from a live `bun run verify`, never hand-arithmetic
- Severity is a property of the V-code, not of an instance (`mercure-enforcement-contract.md`) —
  table severity and enforcement-site severity must agree after this change
- Ledger findings are immutable history — do not reclassify the 35 existing `V-PARETO-02` rows

## Database/API Schema Changes

None.

## Execution Strategy & Stop Conditions

- If `bun run verify` fails after removing `KNOWN_SEVERITY_EXEMPTIONS` entry, halt and fix
  severity prose mismatches before proceeding — do not re-add the exemption
- If `VCODE_TABLE_ROW_COUNT` drift causes `V-GROUND-01` failure, bump the pin in the same commit
  as the table row addition — abort if they would land in separate commits
- If any hunt-kind file renames the `## Scoring — V-PARETO-02 SSOT` heading, stop and revert —
  ADR-021 D5 explicitly preserved that heading; gate references use `V-PARETO-03` in prose only
- If `pareto-filing-gate.check.ts` cannot find a gate reference in `phase-loop.md` citing
  `V-PARETO-03`, stop — an unenforced BLOCK row is the defect this issue fixes

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` and record pass/fail counts. — **AC**: baseline verify output quoted in completion evidence.
- [ ] **Write failing tests for `pareto-filing-gate.check.ts`**: Assert (a) `V-PARETO-02` SSOT severity is `WARN`, (b) `V-PARETO-03` exists with severity `BLOCK` and gate description, (c) `phase-loop.md` kaizen gate step cites `V-PARETO-03` not `V-PARETO-02` for the Priority ≥ 30 rule, (d) `KNOWN_SEVERITY_EXEMPTIONS` is empty. — **AC**: new tests fail before implementation.
- [ ] **Split V-code table (`blackhole-vcodes.md`)**: Demote `V-PARETO-02` to WARN (discovery label + formula SSOT for hunt scoring); add `V-PARETO-03` BLOCK row for filing gate + queue sort; update `reviewer.md` §6 prose to cite WARN explicitly as matching SSOT (no semantic change to reviewer behavior). — **AC**: `parseVcodeTableRows` shows `V-PARETO-02`→WARN, `V-PARETO-03`→BLOCK; `reviewer.md` §6 severity matches table.
- [ ] **Retarget gate prose**: Update `phase-loop.md`, `orchestrator-dispatch.md`, `blackhole-protocol.md`, `review-core.md`, `hunter.md`, `worker-schemas.md`, and `hunt/filing.md`/`hunt/parity.md` gate sentences to cite `V-PARETO-03` for filing-gate enforcement; leave hunt-kind `## Scoring — V-PARETO-02 SSOT` sections referencing `V-PARETO-02` for the Priority formula. — **AC**: `rg 'V-PARETO-02.*>= 30|Apply \`V-PARETO-02\`.*Priority' src/` returns zero matches; `rg 'V-PARETO-03' src/references/phase-loop.md` returns ≥1 match.
- [ ] **Implement `pareto-filing-gate.check.ts` + remove exemption**: Add check module; delete `V-PARETO-02` from `KNOWN_SEVERITY_EXEMPTIONS` in `vcode-severity-sync.check.ts`; bump `VCODE_TABLE_ROW_COUNT` and `EXPECTED_CHECK_COUNT` from live verify. — **AC**: `bun run verify` green; `KNOWN_SEVERITY_EXEMPTIONS` is `[]`; `EXPECTED_CHECK_COUNT` matches verify output.
- [ ] **Carry staged artifacts**: Copy ADR-022, INDEX row, and `ARCHITECTURE.md` bullet from `.blackhole/staged/586/` per manifest. — **AC**: staged manifest entries satisfied; `documentation/decisions/INDEX.md` contains ADR-022 row.
- [ ] **Verify Integrity**: `bun run build && bun run verify`. — **AC**: both green, counts quoted.

## Sprint Contract

| Task | Acceptance criterion |
|------|---------------------|
| TDD Baseline | verify pass/fail counts in evidence |
| Failing tests | pareto-filing-gate tests fail pre-impl |
| Table split | V-PARETO-02 WARN, V-PARETO-03 BLOCK in SSOT |
| Gate retarget | no V-PARETO-02 filing-gate cites; V-PARETO-03 in phase-loop |
| Check + exemption removal | verify green, exemptions empty, counts bumped |
| Carry staged | ADR-022 + INDEX + ARCHITECTURE bullet landed |
| Verify Integrity | build + verify green |

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
