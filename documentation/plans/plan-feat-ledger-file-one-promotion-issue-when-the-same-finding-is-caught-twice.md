---
type: plan
summary: "feat(ledger): file one promotion issue when the same finding is caught twice"
status: archived
outcome: implemented
review_trigger: "on issue-close #2829"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2829"
track: standard
supersedes_adr: null
---

# Plan - Issue #2829

## Objective
The findings ledger dedupes identical findings, but nothing notices that one V-code and pattern keeps returning as distinct findings. When it is caught twice, file one `[Kaizen] promote: <pattern>` issue that asks for a deterministic check. Part of #2822.

## Design decisions
- **A pattern is named, not inferred.** A V-code alone is far too coarse to mean "the same lesson", and summary similarity is not deterministic. A ledger row gains an optional `pattern` (a short kebab-case slug). Choosing it is judgment and stays in the playbook; counting and filing are a script.
- **Two new ledger fields**, both optional: `pattern` and `promotion_issue`.
- **The rule.** Group rows by (`vcode`, `pattern`), leaving out rows closed as `wrong`, `intentional` or `not-worth`. A group of two or more distinct ids is due when no row of that `pattern` carries `promotion_issue` and no issue, open or closed, has the exact title. Filing stamps `promotion_issue` on every row of the pattern. A row tagged later is stamped with the existing number and files nothing.
- **One title per pattern.** The issue's title has no V-code, so a second V-code with an already promoted pattern reuses that issue.
- **No new script.** The modes go into `scripts/triage-deferred-findings.ts`: a new file in `scripts/` is a new coverage unit that needs its own end-to-end scenario. The logic lives in `scripts/lib/finding-promotion.ts`.
- **The issue body** names the ladder in this order: types, module boundaries, zero-baseline lint, CI test, and says that a written rule alone is never the answer. It lists each finding's id, V-code and `file:line`. No summary is added, a path outside the repository is dropped, and a `V-SEC-` finding has no location, since the issue is public on a public repository and nobody reads it before it is filed.
- **Labels and score.** The campaign's scope labels and campaign label from `config.json`, plus a fixed `Pareto:` line (gain 6, effort 4) and its label through `scripts/lib/pareto.ts`. The forge adapter cannot set a milestone at creation; in a milestone-scoped campaign the command prints the number so the orchestrator can set it.

Alternative considered: print the due issues and let the playbook file them with the forge CLI, as discovery filings do. It keeps one filing path in prose, but then "files exactly one issue" cannot be tested. `scripts/mercure-drift-issue.ts` is the precedent for a script that files one issue through the adapter with a title check.

## Touch-Paths
- `scripts/lib/finding-promotion.ts`
- `scripts/lib/finding-promotion.test.ts`
- `scripts/triage-deferred-findings.ts`
- `scripts/triage-deferred-findings.test.ts`
- `schemas/findings-ledger.json`
- `src/references/findings-ledger.md`
- `src/references/phase-loop.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

Not touched: `scripts/pareto-file.ts` (named in the issue's touch hints; its library is used instead).

Overlap: #2834 also edits `src/references/phase-loop.md`. Keep this edit to one bullet under "Continuous Discovery of Improvements".

## Documentation Impact
`src/references/findings-ledger.md` (the two fields) and `src/references/phase-loop.md` (tag, then promote).

## Critical Files
- `scripts/triage-deferred-findings.ts`

## Codebase Conventions
- The ledger is written only through `installStateFile` with `entityKey: 'findings'` (`installTriagedLedger`).
- A field in the "Field rules" table of `findings-ledger.md` is also declared in `schemas/findings-ledger.json` (`scripts/state-schemas.test.ts`).
- Forge calls go through `createForgeAdapter`; tests pass a fake adapter.
- The script's default ledger path is inside its own checkout, so the playbook passes `--ledger` with an absolute path and the new modes require it.

## Database/API Schema Changes
`schemas/findings-ledger.json`: optional `pattern` (string) and `promotion_issue` (integer or null) on a finding. Unknown keys are already allowed, so `schema_version` stays.

## Issue acceptance criteria, red tests and mutations
All in `scripts/lib/finding-promotion.test.ts` with a fake adapter and a temporary ledger, except the last row.

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | Two distinct findings with the same V-code and pattern file exactly one issue | two rows, one call: one `issueCreate`, title `[Kaizen] promote: <pattern>`, both rows stamped; one row alone files none | threshold 2 becomes 1 or 3 |
| 1b | Different V-codes or different patterns are not one lesson | two rows that differ in one of the two: no issue | group by `pattern` only, or by `vcode` only |
| 2 | A third finding files no second issue | after criterion 1, add a third row and run again: no `issueCreate`, the row carries the same number | drop the stamped-row check |
| 2b | A crash between create and stamp does not duplicate | unstamped rows and a closed issue with the exact title: no `issueCreate`, rows stamped | search `state: 'open'` only |
| 3 | The issue names the ladder | the body has the four rungs in order and the sentence against a written rule alone | remove or reorder a rung |
| 4 | Judged-false findings do not count; private text stays out of the body | one open row and one `wrong` row: no issue; no summary, no path outside the repository and no location of a `V-SEC-` row in the body | count every status; print every path; print the location of a security row |
| 5 | The command line tags rows | in `scripts/triage-deferred-findings.test.ts`: `--tag-pattern <slug> --ids <a>,<b> --ledger <tmp>` writes the field; an unknown id or a bad slug exits non-zero and writes nothing | ignore an unknown id |

## Task Breakdown
- [ ] **Failing tests**: write the rows of the table. — **AC**: each new test fails for the missing behavior; the existing triage tests still pass.
- [ ] **Library**: `scripts/lib/finding-promotion.ts` with the pure grouping, the title and body, and the filing function over an injected adapter. — **AC**: rows 1 to 4 pass.
- [ ] **Command line**: `--tag-pattern` with `--ids`, and `--promote`, both requiring `--ledger`; without them the script behaves as today. — **AC**: row 5 passes and the existing tests pass unchanged.
- [ ] **Contract and playbook**: the two fields in the schema and the table; one bullet in `phase-loop.md`, written with the plugin-root invocation form the playbooks use; `bun run build`. — **AC**: `bun run verify` passes, including the schema, generated-copy and end-to-end coverage checks, with no growth of `e2e/coverage-baseline.json`.
- [ ] **Mutations**: apply each mutation of the table once and revert it. — **AC**: each fails its named test.

## Execution Strategy & Stop Conditions
- If `verify` asks for a new coverage unit or a baseline entry, stop: the design assumed that new modes of an existing script add none.
- If a check reports a stale eval fixture after the playbook edit, stop and re-lock with `bun run eval:lock write` before the pull request.
- If the edit of `phase-loop.md` conflicts with #2834, stop and rebase that one bullet rather than rewriting the section.

## Sprint Contract
Done means the acceptance criteria of the five tasks above, with the mutations listed in the pull request.

## Quality Gate Results
Checked on 2026-12-23, before implementation.

- touch_paths_declared: PASS (judged by hand: sources listed, generated copies covered by the build-targets phrase)
- schema_baseline: PASS (judged by hand: the two optional fields are specified above)
- ac_mapping: PASS (`plan-quality-gate.ts`)
- critical_files_exist: PASS (`plan-quality-gate.ts`)
- mitigation_concrete: PASS (`plan-quality-gate.ts`)
