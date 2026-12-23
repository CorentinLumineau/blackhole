---
type: plan
summary: "feat(kaizen): record a deliberate deviation once, and stop hunting it"
status: archived
outcome: implemented
review_trigger: "on issue-close #2834"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2834"
track: standard
supersedes_adr: null
---

# Plan - Issue #2834

## Objective
A difference from a reference that was chosen on purpose is recorded once, and the hunt no longer files it.

## Design decisions
- **A committed journal**, `documentation/reference/deviations.json`, with its shape in `schemas/deviations.json`. An entry has `id`, `topic` (a slug), `reference` (what it differs from), `reason`, `paths` (globs), `keywords` (at least one), `decided_on` and `source` (issue or pull request). This repository starts with an empty list.
- **Why not a ledger row with status `intentional`** (the strongest alternative, for the decision record): the ledger's dedup key is code, file, line and issue, which a moved line or another wording of the topic escapes; and the ledger is campaign state, rotated into `archive/` and shared only where a campaign pushes it, so it is no durable record of a choice about the code. The owner rulings ledger records quoted owner rulings; most deviations are engineering choices nobody was asked about.
- **A deterministic match:** the finding's file matches one of the entry's `paths` and its summary or rationale contains one of its `keywords`, case ignored. A path alone never matches, so another topic in the same file still files.
- **What the journal never hides:** a finding of severity BLOCK or HIGH, one withheld as a security matter, and one not confirmed. A hunter finding carries no V-code, so severity and the `withheld:` marker are what can be read.
- **A library command:** playbooks already run commands in `scripts/lib/` (`state-write-guard.ts`), so no top-level script and no new end-to-end unit is needed.
- **Where it runs:** in the hunt's dedup step, before the filing gate, as a command of `scripts/lib/deviations.ts`. It prints the findings that match, with the entry id. Such a finding is not dropped: its ledger row is written with status `intentional` and names the entry. No journal file means nothing matches; a journal that does not parse fails the command.
- **Two playbooks:** before porting an optimisation from a reference, benchmark it on the target; when the reference is wrong, put the three options to the owner: align with it, record the deviation, or fix the reference.

## Touch-Paths
- `schemas/deviations.json`
- `documentation/reference/deviations.json`
- `scripts/lib/deviations.ts`
- `scripts/lib/deviations.test.ts`
- `src/references/phase-loop.md`
- `src/agents/investigator.md`
- `src/agents/planner.md`
- `documentation/decisions/ADR-142-deliberate-deviations-have-their-own-journal.md`
- `documentation/decisions/INDEX.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

Not touched: `scripts/lib/rulings-ledger.ts` (named in the issue's touch hints; the journal is separate from it).

Overlap: phase-loop.md with #2829 and #2830; planner.md with #2832 and #2835 (this edit goes at the end of step 3); the decision index with #2830. ADR-142 is reserved for this change and ADR-141 for #2830.

## Scope Amendments
- 2026-12-23 — widen — `scripts/state-schemas.test.ts` — it lists the published schemas and holds the schema validator
- 2026-12-23 — widen — `documentation/reference/state-schemas.md` — it documents every file in `schemas/`

## Documentation Impact
The decision record and its index row, the empty journal, and the three playbooks.

## Critical Files
- `src/references/phase-loop.md`

## Codebase Conventions
- A command in `scripts/lib/` has an `import.meta.main` block; a new top-level script would need its own end-to-end scenario.
- A library takes paths and lists as input, so tests run on a temporary tree.
- Finding statuses are those of `scripts/lib/worker-json/constants.ts`.
- A playbook cites only paths that exist, or `verify` fails.

## Database/API Schema Changes
New `schemas/deviations.json` (`schema_version` 1) and its data file. No change to the findings ledger.

## Execution Strategy & Stop Conditions
- If `verify` refuses the playbook call of the command, stop and report it rather than adding a top-level script.
- If a check reports a stale eval fixture, stop and re-lock with `bun run eval:lock write` before the pull request.
- If #2829, #2832 or #2835 changed an anchor first, stop and rebase that one paragraph.

## Issue acceptance criteria, red tests and mutations
All tests in `scripts/lib/deviations.test.ts`.

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | The journal has a schema | the committed journal and a sample entry conform; an entry without keywords or with an empty path list is refused | accept an empty keyword list |
| 1b | An ADR says why not a ledger row | a test reads the record for both refused alternatives | delete one |
| 2 | A recorded topic is not filed | a finding matching path and keyword is returned with the entry id | return nothing |
| 2b | Another topic still files | same file, no keyword: not returned; keyword, another file: not returned | match on path only, or on keyword only |
| 2c | Severe, withheld and unconfirmed findings are not hidden | a HIGH finding, a withheld one and a STALE one that match: not returned | drop each exclusion |
| 2d | A broken journal is not silence | unparsable file: the command exits 1; absent file: exit 0, nothing matched | treat a parse error as empty |
| 2e | The hunt reads it | a test reads the dedup step of `phase-loop.md` for the command, before the gate step | move or delete the call |
| 3 | The two playbooks ask | tests read `investigator.md` and `planner.md` for the benchmark and for all three options | delete an option |

## Task Breakdown
- [ ] **Failing tests**: the rows of the table. — **AC**: each fails for the missing behavior.
- [ ] **Journal**: the schema and the empty journal. — **AC**: row 1 passes.
- [ ] **Record**: the decision record and its index row. — **AC**: row 1b passes.
- [ ] **Command**: `scripts/lib/deviations.ts`. — **AC**: rows 2 to 2d pass.
- [ ] **Playbooks**: the dedup step and the two rules, then `bun run build`. — **AC**: rows 2e and 3 pass and `bun run verify` passes.
- [ ] **Mutations**: apply each once and revert. — **AC**: each fails its named test.

## Sprint Contract
Done means the acceptance criteria of the six tasks above, with the mutations listed in the pull request.

## Quality Gate Results
Checked on 2026-12-23, before implementation.

- touch_paths_declared: PASS (judged by hand)
- schema_baseline: PASS (judged by hand: the new schema is specified above)
- ac_mapping: PASS (`plan-quality-gate.ts`)
- critical_files_exist: PASS (`plan-quality-gate.ts`)
- mitigation_concrete: PASS (`plan-quality-gate.ts`)
