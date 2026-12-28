---
type: plan
summary: "[Kaizen] a staged constraint fragment with a nested bullet is appended at every carry"
status: archived
outcome: implemented
review_trigger: "on issue-close #3941"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3941"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #3941

## Objective
A staged constraint fragment with several or nested bullets is added to `ARCHITECTURE.md` once, and no rule that is not there yet is taken for carried.

## Touch-Paths
- `scripts/lib/carry-markdown.ts`
- `scripts/lib/carry-markdown.test.ts`

The generated copies follow from `bun run build` and are committed with it.

## Documentation Impact
- None. No page describes how a fragment with several bullets is compared; the carry still appends a missing fragment whole.

## Critical Files
- `scripts/lib/carry-markdown.ts`

## Codebase Conventions
- The file prefers a repeated rule over a dropped one (comment at `CONTINUES_BULLET`). Every open case resolves that way.
- A bullet with a trailing citation is matched by the citation, so a reworded rule is still found. One without is matched by its text.

## Design Decisions
- **One bullet reader.** The loop of `activeConstraintsBullets` moves into a helper over lines; the section and the fragment both go through it.
- **Bullets only when they are the whole fragment.** If the bullets joined do not give the fragment's text (an unindented wrap, a fence, another list sign), the fragment is compared as one text as today. Otherwise the text outside the bullets would be ignored and a new rule could look carried.
- **A fragment that ends in a citation** is carried when each citation in it is there. Its uncited bullets do not count, as today, because the section may have been reworded since.
- **A fragment without a trailing citation** is carried when the section holds the same bullets as one consecutive run, with the same text and indentation and only blank lines between them. Any other line (a heading, a fence, another list sign, plain text) ends the run, since it may be the parent of the bullet below it. A bullet looked for on its own could stand under another parent, and a parenthesis such as `(always)` is not a citation.
- **A fragment with no bullet, an empty one included,** is compared as one text as today, so an empty one is never carried and the pre-merge gate still reports it.
- **A partly present fragment is appended whole.** That repeats the bullets that are there, once. Adding only the missing ones would write a nested bullet without its parent.

## Acceptance Criteria
- [ ] AC1: an uncited fragment with a nested bullet that is carried twice is added once - test: `scripts/lib/carry-markdown.test.ts`
- [ ] AC2: a fragment with one bullet that is not in the section yet is still appended - test: same file
- [ ] AC3: a fragment of which one bullet is missing, or whose text outside the bullets differs, or whose bullets stand under another parent, is appended; an empty one never counts as carried - test: same file

## Task Breakdown
- [ ] **T1 Tests** - AC1 for a nested and for a second top-level bullet, with LF and CRLF; AC2; AC3 with two cited bullets of which only the last is there, with an uncited one missing, and with an unindented wrap that differs; a cited fragment whose uncited bullet was reworded in the section stays carried. - **AC**: AC1 and the two-citation case fail on the base.
- [ ] **T2 Fix** - the helper and the comparison. - **AC**: AC1 to AC3; every present test unchanged.
- [ ] **T3 Build** - `bun run build`, static checks. - **AC**: no drift.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (no schema change) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |

## Sprint Contract
Done when the head is green in CI and an independent review found no open blocker.
