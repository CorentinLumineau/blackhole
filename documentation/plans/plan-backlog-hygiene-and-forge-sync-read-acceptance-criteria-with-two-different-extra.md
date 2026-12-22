---
type: plan
summary: "Replace parseAcCount and backlog-hygiene's extractAcceptanceItems with one shared acceptanceItems reader in scripts/lib/acceptance-criteria.ts, deciding every rule difference once (issue #2702)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2702"
created: 2026-12-22
last_updated: 2026-12-22
---

# Plan - Issue #2702

## Objective
`parseAcCount` (`scripts/lib/forge-sync.ts:114-138`, feeds `ac_count`) and `extractAcceptanceItems` (`scripts/lib/backlog-hygiene.ts:269-290`, feeds the done-verdict gate in `validateDoneEvidence`, `:313`) read the same issue body with different rules. Replace both with one reader, `acceptanceItems(body): string[]`, in a new module; `parseAcCount` becomes its length and backlog-hygiene calls it. Every rule difference is decided once and documented in the reader's JSDoc (canonical home, no restatement elsewhere). Pure refactor of two extractors; no new feature.

Pareto: gain 4, effort 3, priority 32 (>= 30). One reviewable PR, ~120 changed lines with tests.

## Decided rules (owner-of-plan decisions, not reopened)
1. **Checkbox lines** (`^[ \t]*[-*][ \t]+\[[ xX]\]`) count anywhere in the body, at any indent, inside fences too. Unchanged from both extractors; pinned by the existing "fences never hide a checkbox" ac_count test.
2. **Section heading**: heading text matching `/^(?:acceptance(?:\s+criteria)?|ac)\b/i` (`Acceptance criteria`, `Acceptance`, `AC`). Keeps backlog-hygiene's wider set. Effect: `ac_count` now also reads every heading that starts with `Acceptance` or the word `AC` (`Acceptance`, `Acceptance tests`, `AC`, `AC-1 …`), all of which backlog-hygiene already read.
3. **Section items**: top-level list items only (0-1 leading spaces; markers `-`, `*`, `1.`, `1)`), non-fenced, in the section running to the next heading of the same or higher level (`sectionEnd`). A line inside nested AC sections counts once; a checkbox line is never counted twice.
4. **Item text** is the line text after the marker (and after `[ ]` for a checkbox), trimmed; results are in body line order.
5. **Wiring**: `parseAcCount(body)` = `acceptanceItems(body).length` and stays exported (forge-sync tests and `initiative-design` import it). forge-sync's `CHECKBOX_LINE`, `TOP_LEVEL_ITEM`, `AC_HEADING` constants and loop move into the new module. backlog-hygiene deletes `extractAcceptanceItems`, `CHECKLIST_ITEM_RE`, `AC_HEADING_RE`.

### Behaviour changes at the done-verdict gate (`validateDoneEvidence`)
The gate demands `covered.length >= acItems.length`; the new reader changes `acItems.length` for these bodies:
- An indented sub-bullet under an AC heading no longer counts (old: any indent). Gate gets laxer.
- A numbered item (`1.`, `1)`) under an AC heading now counts (old: ignored). Gate gets stricter.
- A list item inside a fenced block in an AC section no longer counts (old: fences ignored). Laxer.
- A deeper sub-heading (`###` under `##`) no longer ends the section, so its top-level items count (old: any heading ended it). Stricter.
- An empty checkbox line (`- [ ]` with no text) now counts, as it already does in `ac_count` (old hygiene regex required text). Stricter; item text is `''`.

## Touch-Paths
- `scripts/lib/acceptance-criteria.ts` (new)
- `scripts/lib/acceptance-criteria.test.ts` (new)
- `scripts/lib/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `scripts/lib/backlog-hygiene.ts`
- `scripts/lib/backlog-hygiene.test.ts`
- `src/references/queue-dag.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`
- the carried plan under `documentation/plans/` and its `documentation/INDEX.md` row (staged, carried by the implementer)

## Documentation Impact
`src/references/queue-dag.md` `ac_count` row (line 117): point to `acceptanceItems` JSDoc and drop its own restatement of the rules. `src/references/forge-sync.md:191` only names `parseAcCount` and queue-dag; leave unchanged. No ADR, `ARCHITECTURE.md` or `DESIGN.md` impact: None, this is a code-internal DRY consolidation.

## Scope Amendments
- 2026-12-22 — widen — `scripts/lib/campaign-status/types.ts` — the `ac_count` field comment documents the field this plan redefines and said "Checkbox lines" (review round 0, V-PARETO-02).

## Task Steps
1. **RED**: create `scripts/lib/acceptance-criteria.test.ts` importing `acceptanceItems` from `./acceptance-criteria.ts`; move the `parseAcCount` cases from `scripts/lib/forge-sync.test.ts` (lines ~729-784) into it, rewritten as `acceptanceItems(...)` assertions on item text or `.length`. Add cases per rule: checkbox anywhere/indented/fenced (rule 1); `Acceptance`, `AC` and `ACCEPTANCE CRITERIA` headings count, non-matching headings (`Accessibility`, `Actions`) and a `**Acceptance criteria**` bold line do not; a word after `Acceptance` (`Acceptance tests`) still matches, as before (rule 2); sub-bullets, numbered `1.`/`2)`, fenced items skipped, deeper sub-heading stays in section, same-or-higher heading ends it, nested AC headings count once, checkbox not double counted (rule 3); returned texts and order, CRLF body (rule 4). Run the file: fails (module missing).
2. **GREEN**: write `scripts/lib/acceptance-criteria.ts` exporting `acceptanceItems`, built on `markdownHeadings`, `sectionEnd`, `fencedLineMask` from `./markdown-headings.ts`; split on `\n` (markdown-headings strips CR for headings; strip a trailing `\r` from item text). Walk lines once, collect `{line, text}` into a `Map<number,string>` keyed by line (dedups nested sections), then return texts in line order. JSDoc on `acceptanceItems` states rules 1-4 and the rationale once.
3. **Rewire forge-sync**: in `scripts/lib/forge-sync.ts` delete `CHECKBOX_LINE`, `TOP_LEVEL_ITEM`, `AC_HEADING` and the loop; `export const parseAcCount = (body: string): number => acceptanceItems(body).length;`; drop the `markdown-headings` imports if now unused. Keep a short pointer comment only if needed (no restated rationale).
4. **Rewire backlog-hygiene**: in `scripts/lib/backlog-hygiene.ts` delete `CHECKLIST_ITEM_RE`, `AC_HEADING_RE`, `extractAcceptanceItems`; `validateDoneEvidence` calls `acceptanceItems(issue.body ?? '')`.
5. **Tests in existing files**: `forge-sync.test.ts` keeps one `parseAcCount` ingest-level test (e.g. a `syncQueue` body with bullets under `## Acceptance criteria` yielding `ac_count`) and still imports `parseAcCount`. `backlog-hygiene.test.ts`: add one test where old and new extractors differ: body `## Acceptance criteria\n- first\n- second\n  - detail of second` with 2 covered entries each carrying a valid `file_line` is admitted (old extractor counted 3 and rejected it).
6. **Docs**: edit `src/references/queue-dag.md:117` so the `ac_count` row says it is the length of `acceptanceItems` (`scripts/lib/acceptance-criteria.ts`, rules in its JSDoc) and drops the duplicated rule text; keep the "optional, refreshed by the forge sync" facts.
7. **Build and verify**: run `bun run build` to regenerate bundle copies (the new script is bundled with the others; confirm `git status` shows only Touch-Paths plus generated trees). Per CI-first policy run only `scripts/lib/acceptance-criteria.test.ts`, `forge-sync.test.ts`, `backlog-hygiene.test.ts` and `initiative-design.test.ts` locally through `with-test-lock`; full suite on CI.

## Acceptance Criteria (machine-verifiable)
- **AC1**: `scripts/lib/acceptance-criteria.ts` exports `acceptanceItems(body): string[]`; `rg -n "extractAcceptanceItems|CHECKLIST_ITEM_RE|AC_HEADING_RE|TOP_LEVEL_ITEM|CHECKBOX_LINE" scripts src --glob '!*.test.ts'` returns no hit outside `acceptance-criteria.ts` (scope: `scripts/` and `src/`; no exemptions). Test: `acceptance-criteria.test.ts` item-text and order cases.
- **AC2**: `parseAcCount(b) === acceptanceItems(b).length` for every case in `forge-sync.test.ts` and `acceptance-criteria.test.ts`. Test: `bun test scripts/lib/forge-sync.test.ts`.
- **AC3**: each of rules 1-4 has a named passing test in `acceptance-criteria.test.ts`, including `AC`-alone heading counts and nested-heading single count.
- **AC4**: new `backlog-hygiene.test.ts` case (sub-bullet no longer counts) passes; all pre-existing `backlog-hygiene.test.ts` and `forge-sync.test.ts` tests pass unchanged apart from moved parse cases.
- **AC5**: `queue-dag.md` `ac_count` row references `acceptanceItems` and no longer restates the section/indent/fence rules; the rules text exists once, in the JSDoc.

## Execution Strategy & Stop Conditions
- If the moved ac_count cases fail against the new module for an input that is not a deliberate widening (only headings starting with `Acceptance` or the word `AC` may change a count), then stop and revert to the old `parseAcCount` semantics for that case rather than editing the test.
- If any existing `backlog-hygiene.test.ts` test fails for a reason other than the five listed behaviour changes, then halt and report the body that diverged.
- If `bun run build` modifies files outside Touch-Paths and the generated trees, then revert them and stop.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change)
- ac_mapping: PASS (each Task Step maps to AC1-AC5)
- critical_files_exist: PASS (no Critical Files section)
- mitigation_concrete: PASS (each stop condition is an if-then abort)
