---
type: plan
summary: "[Kaizen] doc-health: verify passes a documentation index whose rows are out of order"
status: archived
outcome: implemented
review_trigger: "on issue-close #2825"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2825"
track: quick
supersedes_adr: null
---

# Plan - Issue #2825

## Objective
`bun run verify` accepts a `documentation/INDEX.md` whose rows are all present but out of order, because `diffDocIndexRows` compares rows by path. `generate-doc-index.ts --check` refuses the same file, so the mistake only shows in CI. Make `V-DOCHEALTH-04` fail when the committed rows equal the generated ones except for their order or a repeated row, and name `bun scripts/generate-doc-index.ts --write` in the message. A foreign index stays unjudged for order.

The `V-DOCHEALTH-04` row in the V-code table speaks of row content only, so it does not cover order and its wording changes. Each canary eval fixture hashes the whole V-code table (`ALWAYS_ON_GLOBS` in `scripts/lib/eval/fixture-lock.ts`), and the lock lists five canary fixtures, so the edit makes them stale (`V-EVAL-02`) until the lock is rewritten. The branch for #2819 rewrites the same lock file, so whichever lands second rewrites it again.

## Touch-Paths
- `scripts/lib/doc-index-generate.ts`
- `scripts/lib/doc-index-generate.test.ts`
- `scripts/checks/doc-health.check.ts`
- `scripts/verify.doc-health.test.ts`
- `src/references/blackhole-vcodes.md`
- `documentation/reference/enforcement-inventory.json`
- `fixtures/evals/fixtures.lock.json`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
The `V-DOCHEALTH-04` row of `src/references/blackhole-vcodes.md`. `src/references/doc-governance.md` is left as it is: what it says about the check stays true.

## Issue acceptance criteria
- `verify` fails on rows that differ only in order, and the message names the repair command: steps 1 and 2.
- A foreign index is still not judged: steps 1 and 2.

## Task Steps
1. Write the failing tests first. In `scripts/lib/doc-index-generate.test.ts`: swapped rows and a repeated row are reported; rows in generated order are not; a foreign index with swapped rows is not. In `scripts/verify.doc-health.test.ts`: `evaluateStaleIndexContent` fails on swapped rows and its detail contains `bun scripts/generate-doc-index.ts --write`. **AC**: the new cases fail for the missing order check.
2. In `scripts/lib/doc-index-generate.ts`, add an optional `misordered` flag to `DocIndexDiff`, a `diffDocIndex(content, generated)` that sets it, and the message constant. It is set only when `dangling`, `orphan` and `stale` are empty, the committed path sequence differs from the generated one and `isRegenerableRootIndex(content)` holds. `diffDocIndexRows` keeps its behavior. In `scripts/checks/doc-health.check.ts`, have `docIndexDiff` call `diffDocIndex` and `evaluateStaleIndexContent` report the flag. **AC**: the new and existing cases pass, and `doc-health.check.ts` is at most 218 lines.
3. Reword the `V-DOCHEALTH-04` row in `src/references/blackhole-vcodes.md` to cover order and repeated rows, then run `bun run build`, `bun run eval:inventory` and `bun run eval:lock write`. Add no row. **AC**: `bun run verify` passes, including the inventory, generated-copy and fixture-lock checks.

## Quality Gate Results
Checked on 2026-12-23, before implementation.

- touch_paths_declared: PASS (judged by hand: source paths are listed and generated copies are covered by the build-targets phrase)
- schema_baseline: PASS (judged by hand: no database or API schema change)
- ac_mapping: PASS (`plan-quality-gate.ts`; it reads `## Task Breakdown`, which a quick plan does not have, so the check had nothing to test)
- critical_files_exist: PASS (`plan-quality-gate.ts`; no `## Critical Files` section, nothing to test)
- mitigation_concrete: PASS (`plan-quality-gate.ts`; no stop-conditions section, nothing to test)
