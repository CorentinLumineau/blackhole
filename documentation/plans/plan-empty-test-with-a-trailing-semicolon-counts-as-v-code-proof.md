---
type: plan
summary: "Empty test with a trailing semicolon counts as V-code proof"
status: archived
outcome: implemented
review_trigger: "on issue-close #2953"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2953"
track: quick
supersedes_adr: null
---

# Plan - Issue #2953

## Objective
A test with an empty body is refused as proof of a V-code when its line ends in a semicolon or a `//` comment, and the ADR index says what each ADR says of itself.

## Touch-Paths
- `scripts/lib/eval/enforcement-coverage.ts`
- `scripts/lib/eval/enforcement-coverage.test.ts`
- `scripts/verify.adr-status.test.ts`
- `documentation/decisions/INDEX.md`
- `documentation/decisions/ADR-054-catchup-mode-quota-pacing.md`
- `documentation/decisions/ADR-012-shared-artifact-substrate.md`
- `documentation/decisions/ADR-061-lean-pretooluse-hooks-on-auto-mode.md`
- `documentation/decisions/ADR-064-orchestrator-scoped-campaign-state-write-trust.md`
- `src/references/gates/10-carry-staged-artifacts.md`
- `src/references/hunt/docs.md`
- Build outputs of the two references

## Documentation Impact
19 summaries in `documentation/decisions/INDEX.md` now equal the frontmatter of their ADR.

## Critical Files
- `scripts/lib/eval/enforcement-coverage.ts`

## Codebase Conventions
- The frontmatter `summary` is the source of an index row (`doc-governance.md`).

## Database/API Schema Changes
None.

## Execution Strategy & Stop Conditions
- `backfill-adr-frontmatter.ts`, which the issue names for the 19 differences, was removed by #2965 as a finished migration. A test in `verify.adr-status.test.ts` holds the two texts equal instead.
- If a V-code of this repository turns out to be proved by an empty test, give it a real proof before the merge.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | `it('V-AAA-01', () => {});` is refused | `enforcement-coverage.test.ts`: the empty-body cases |
| 2 | The index and the frontmatter agree | `verify.adr-status.test.ts`: "every index row holds the summary of its ADR" |

## Task Breakdown
- [x] **Accept a semicolon and a comment after an empty test**. — **AC**: row 1 holds.
- [x] **Copy the 19 summaries and hold them equal**. — **AC**: row 2 holds.

## Sprint Contract
Done means the acceptance criteria of the two tasks above.
