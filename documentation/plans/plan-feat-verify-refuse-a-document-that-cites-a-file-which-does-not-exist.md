---
type: plan
summary: "feat(verify): refuse a document that cites a file which does not exist"
status: archived
outcome: implemented
review_trigger: "on issue-close #2833"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2833"
track: standard
supersedes_adr: null
---

# Plan - Issue #2833

## Objective
A living document that cites a repository file or symbol that does not exist fails `verify`.

## Measurement
Taken at `3528369db`, one commit behind the base; the judged total is the same at the base.

Backticked paths under `src/`, `scripts/`, `documentation/`, `e2e/`, `templates/`, `fixtures/`, `schemas/`, `workflows/` and `.github/`, outside fenced blocks, globs and placeholders in braces or angle brackets:

| document class | missing citations | judged |
|---|---|---|
| plans, current and archived | 602 | no: a plan names files it will create |
| decision records, accepted and superseded | 88 | no: accepted records are not rewritten |
| audits | 64 | no: a dated observation |
| reviews | 38 | no: a dated observation |
| milestones | 19 | no: a plan of work |
| investigations | 17 | no: a dated observation |
| living documents, listed below | 21 | yes |

The 21 are no real drift: 3 are rows of the append-only decision log, 2 are a `vX.Y.Z` release placeholder, and 16 name 11 paths that are not files of this repository (consumer-repo paths and worked examples). Nothing needs repair.

## Design decisions
- **Judged:** hand-written root `*.md`, `src/**/*.md`, `documentation/*.md` except `INDEX.md`, and `documentation/architecture/`, `documentation/reference/` except `decision-log.md`, `documentation/runbooks/`.
- **Not judged:** plans, decision records, audits, reviews, milestones, investigations, brainstorms, anything archived (`isArchivedDocPath`), and generated files, the root `SKILL.md` included.
- **The scope is written down** as one exported constant with a short comment in `scripts/lib/cited-paths.ts`, which the check reads.
- **Paths that are not ours** are one map in the same module, `PATHS_OUTSIDE_THIS_REPO`, path to reason, on the model of `EXTERNAL_ADR_REFS` in `scripts/checks/links.check.ts`. It classifies non-violations, so it is not a baseline of accepted debt, and its name must not end in a baseline suffix, which #2832 refuses: an entry that no judged document cites, or whose path now exists, fails.
- **A citation** is a backticked token that starts with one of the roots above. A trailing `:line`, `#anchor`, `::name` or punctuation is stripped. Globs and placeholders (`*`, `<`, `{`, `$`, `...`, `X.Y.Z`) are skipped.
- **Symbols:** for `` `path.ts` `name` `` the cited file must declare `name`, exported or not. Requiring an export would refuse two true citations of functions in `workflows/campaign-chains.js`, a script that exports neither.
- **No new V-code.** The findings join the existing link check result in `scripts/checks/links.check.ts`; the logic lives in `scripts/lib/`, because the check file has little room left.

Alternative considered: repair or annotate each citation in the documents instead of keeping a map. It touches thirteen documents for no drift and changes shipped prompt text.

## Touch-Paths
- `scripts/lib/cited-paths.ts`
- `scripts/lib/cited-paths.test.ts`
- `scripts/checks/links.check.ts`

Not touched: `scripts/checks/agent-dir-citations.check.ts` and `scripts/checks/doc-health.check.ts` (named in the issue's touch hints; the first judges compiled output only, the second has little room left).

Overlap: none found with #2829, #2832, #2834 or #2835.

## Documentation Impact
None beyond the scope comment in the new module: no document, public API or consumer behavior changes.

## Critical Files
- `scripts/checks/links.check.ts`

## Codebase Conventions
- Reuse `fencedLineMask` (`scripts/lib/markdown-headings.ts`), `walkMdFilesAbs` (`scripts/lib/check-common.ts`) and `isArchivedDocPath` (`scripts/lib/doc-contract.ts`).
- A finding is reported as `file:line: <what>`, as `findDeadMarkdownLinks` does.
- Library functions take the repository root, so tests run on a temporary tree.

## Database/API Schema Changes
None.

## Issue acceptance criteria, red tests and mutations
All tests in `scripts/lib/cited-paths.test.ts`.

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | A cited path that does not exist fails | temporary tree, a runbook cites a missing file: one finding with file and line; the same citation of an existing file or directory: none | return no findings; drop the existence test |
| 1b | Line suffixes, globs, placeholders and fenced blocks are not findings | one case each | remove the suffix strip; remove the fence mask |
| 2 | The scope holds | the same broken citation in a plan, a decision record, the decision log, `INDEX.md` and root `SKILL.md`: none; in `src/`, a root `README.md` and `documentation/reference/`: one each | judge every markdown file; drop `src/` from the scope |
| 3 | A cited symbol is checked | a declared but unexported name: none; an undeclared name: one finding | skip the symbol form; require `export` |
| 4 | The map cannot rot | an entry cited nowhere, and an entry whose path exists: one finding each | skip the stale-entry pass |
| 5 | The real tree is clean | run on this checkout: no finding | remove one map entry |
| 6 | `verify` fails on a finding | the wiring: `links.check.ts` includes these findings (call its exported error builder on a temporary tree, adding a root parameter if needed) | remove the call |

## Task Breakdown
- [ ] **Failing tests**: write the rows of the table. — **AC**: each new test fails for the missing behavior.
- [ ] **Library**: `scripts/lib/cited-paths.ts` with the scope constant, the map with reasons, path and symbol extraction and the finding function. — **AC**: rows 1 to 5 pass.
- [ ] **Wiring**: add the findings to the link check. — **AC**: row 6 passes, `bun run verify` passes on the tree, and `links.check.ts` stays within its content budget.
- [ ] **Mutations**: apply each mutation of the table once and revert it. — **AC**: each fails its named test.

## Execution Strategy & Stop Conditions
- If the check finds more than the paths measured above, stop and classify each new finding: repair a real one, and add a map entry only for a path that is not a file of this repository.
- If more than 12 files would need editing, stop: repair goes in its own pull request before the check.
- If the pull request for #2832 merges first and treats the map as a baseline, stop and settle that definition there rather than emptying the map by hand.

## Sprint Contract
Done means the acceptance criteria of the four tasks above, with the mutations listed in the pull request.

## Quality Gate Results
Checked on 2026-12-23, before implementation.

- touch_paths_declared: PASS (judged by hand: three source files; no generated copy changes)
- schema_baseline: PASS (judged by hand: no schema change)
- ac_mapping: PASS (`plan-quality-gate.ts`)
- critical_files_exist: PASS (`plan-quality-gate.ts`)
- mitigation_concrete: PASS (`plan-quality-gate.ts`)
