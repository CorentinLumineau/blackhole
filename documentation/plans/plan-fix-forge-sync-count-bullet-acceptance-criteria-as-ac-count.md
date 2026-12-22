---
type: plan
summary: "Count bullet and numbered items under an Acceptance criteria heading as ac_count in parseAcCount, so unchecklisted consumer issues stop staying singleton milestones in initiative-design (issue #2691 slice A)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2691"
created: 2026-12-22
last_updated: 2026-12-22
---

# Plan - Issue #2691 (slice A)

## Objective
`parseAcCount` (`scripts/lib/forge-sync.ts:114`) counts only checkbox lines, so a consumer issue that lists its criteria as plain bullets under `## Acceptance criteria` gets `ac_count: 0`. ADR-085 § Design step keeps an issue with no `ac_count` alone (`soloOnly`, `scripts/lib/wave-group.ts:24`; `milestoneBudget`, `scripts/lib/initiative-design.ts:82`), so `scripts/initiative-design.ts` proposed 64 singleton milestones for 64 candidates on the monorepo. Fix the counting, not the solo rule: ADR-085's rule stays unchanged. Slice B (`--apply --activate`) is #2692 and out of scope.

Pareto: gain 7, effort 2, priority 63 (>= 30). One reviewable PR, ~60-120 changed lines with tests.

Decisions (stated, not blocking, no `[NEEDS CLARIFICATION]`):
- **Section**: a markdown heading (`#`..`######`) whose text starts with `Acceptance criteria` (case-insensitive) opens the section; it ends at the next heading of the same or higher level (level number <= the opener's), or end of body. A deeper heading (`###` under `##`) stays inside the section.
- **Counted items**: inside the section, a bullet (`-`, `*`) or numbered (`1.`, `1)`) list item with a non-empty body counts once. A checkbox line counts once, never twice, whether inside or outside the section (checkbox lines anywhere still count, including nested ones, as today).
- **Nested sub-bullets (one rule)**: only top-level non-checkbox items count, defined as at most 3 leading spaces and no tab (CommonMark's top-level bound). A deeper-indented plain sub-bullet is detail of its parent criterion and is not counted. Checkbox lines are exempt from this rule (existing behaviour: `  - [X] d` counts). Strongest alternative: count every list line in the section; rejected because sub-bullets elaborate one criterion and would inflate `ac_count` and trip `max_criteria` budgets (`unit-size.ts`) on issues that are really small.
- **Out of scope**: bold pseudo-headings (`**Acceptance criteria**`), headings inside fenced code blocks, `[US-...#k]` tags (none seen in the 60-issue sample). Prose lines and the trailing `Pareto: gain=7 ...` line are not list items and never count.

## Touch-Paths
- `scripts/lib/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `scripts/lib/initiative-design.test.ts`
- `src/references/queue-dag.md`
- `src/references/forge-sync.md`
- Plus all generated dist trees per `scripts/lib/build/targets.ts`

Owner-gated paths: none.

## Documentation Impact
- `src/references/queue-dag.md:117` `ac_count` row: replace the checkbox-only definition with the new rule (checkbox lines anywhere, plus top-level bullet/numbered items under an `Acceptance criteria` heading).
- `src/references/forge-sync.md:191` ("Linked PR facts" paragraph names `ac_count`): add one clause pointing to the same rule; no restatement of the full rule (V-DRY-01).
- Grep of `src/references` and `documentation/` for `ac_count`: the only other definitions of it as checkbox-only are archived plan `documentation/plans/plan-fix-forge-sync-reconcile-linked-prs-and-record-pr-facts.md:19,28` (archived, history, not edited). `src/references/phase-handle.md:133` and `ADR-085` only state "no `ac_count` stays alone", which remains true.
- No new `documentation/` file, no ADR (ADR-085 solo rule unchanged).

## Codebase Conventions
- `parseAcCount` is a pure exported function called at ingest and reconcile (`forge-sync.ts:284`, `:307`); keep it pure, no new export unless the test needs one.
- Data-structure orientation: `ac_count` is consumed at `scripts/lib/wave-group.ts:22` (sum per member) and `:24` (`<= 0` means solo) and `scripts/lib/initiative-design.ts:82` (one synthetic criterion line per count); only the number matters, so no downstream change is needed.
- Tests: `bun:test`, existing `parseAcCount` test at `scripts/lib/forge-sync.test.ts:729`; grouping seam in `scripts/lib/initiative-design.test.ts` (`queue()`, `topic()`, `ids()`, `designInitiative`, `sizing` helpers at lines 10-17; topic clustering test at line 57).

## Task Steps
- [ ] **T1 Red-first tests** in `scripts/lib/forge-sync.test.ts`, new `test` blocks in the `syncQueue — ac_count` describe next to line 729: (a) the monorepo fixture `'## Acceptance criteria\n\n- PR #9033 reports mergeable...\n- Narrow local checks pass...\n\nPareto: gain=7 ...'` -> 2; (b) numbered `1.` and `1)` items under `## Acceptance criteria` -> counted, and `*` bullets; heading match is case-insensitive (`### acceptance criteria (draft)`); (c) a checkbox item inside the section counts once (`'## Acceptance criteria\n- [ ] a\n- b'` -> 2); (d) bullets under a different heading (`## Notes\n- x`) -> 0, and bullets after the next same-level heading end the section (`'## Acceptance criteria\n- a\n## Other\n- b'` -> 1) while a deeper heading stays inside (`'## Acceptance criteria\n- a\n### Detail\n- b'` -> 2); (e) nested plain sub-bullets (`'## Acceptance criteria\n- a\n  - sub\n    - subsub\n- b'` -> 2) but nested checkboxes still count (existing assertion at line 731 unchanged); (f) a body with no heading and plain bullets -> 0; (g) end to end through `sync({issues:[issue(1,{body: fixture})]})` gives `queue.issues['1'].ac_count === 2`. **AC**: each of (a)-(g) exists as a named test; (a), (b), (d) second/third cases and (g) fail against the base `parseAcCount` (it returns 0 for them), shown by the failing assertion lines CI printed or quoted in the PR `## Proof`; the existing line-731 assertions pass unmodified.
- [ ] **T2 Implement** `parseAcCount` in `scripts/lib/forge-sync.ts:114`: scan lines once, track the open section's heading level (`/^(#{1,6})[ \t]+(.*)$/`; opener when the text matches `/^acceptance criteria/i`; a heading of level <= opener's closes it), count a line when it matches the existing checkbox regex, else when in the section and it matches `/^ {0,3}(?:[-*]|\d+[.)])[ \t]+\S/` (so tabs and deeper indents do not count; checkbox lines are tested first so nothing counts twice). Update the one-line doc comment above it. **AC**: all T1 tests pass in CI (`bun test scripts/lib/forge-sync.test.ts`); no other export of `forge-sync.ts` changes signature (`bun run typecheck` clean).
- [ ] **T3 Grouping effect test** in `scripts/lib/initiative-design.test.ts` (the seam: it already builds a milestone from queue entries; a parse-level test alone cannot show grouping, the wave-group tests only take pre-computed `ac_count`): new test in `describe('topic clustering')` feeding two issue bodies shaped like the fixture through `parseAcCount` into `ac_count`, both with `topic()` labels, asserting `ids(designInitiative(...))` equals `[[1, 2]]` (one milestone) and that the same entries with `ac_count: 0` (the base behaviour) give `[[1], [2]]`. Import `parseAcCount` from `./forge-sync.ts`. **AC**: the test exists by name; the `[[1, 2]]` assertion fails against the base `parseAcCount` (both entries solo) and passes after T2, shown the same way as T1; the `[[1], [2]]` control passes both before and after.
- [ ] **T4 Docs** per `## Documentation Impact`. **AC**: `grep -n "checkbox lines (\`- \[ \]\`, \`- \[x\]\`, \`\* \[ \]\`) in the issue body" src/references/queue-dag.md` returns nothing and the `ac_count` row states both counting paths; `src/references/forge-sync.md` carries the pointer clause; `bun run build` regenerates the dist trees and a second run leaves no diff; `bun test scripts/lib/build` docs-sync/content gates pass in CI.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no queue.json, ledger or config schema change: `ac_count` already exists in `QueueIssue`; only its derivation widens)
- ac_mapping: PASS (every task names its test or CI check)
- ADVISORY: none
