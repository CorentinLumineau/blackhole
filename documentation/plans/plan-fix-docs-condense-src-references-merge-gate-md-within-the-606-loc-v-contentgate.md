---
type: plan
summary: "Condense src/references/merge-gate.md to <= 600 LOC within V-CONTENTGATE-01 without dropping rules or citations"
status: archived
outcome: implemented
review_trigger: "on issue-close #2145"
created: 2026-12-09
last_updated: 2026-12-09
related: [documentation/plans/plan-playbooks-never-gh-run-watch-without-interval-120-budget-bulk-rest-scans.md]
---

# Plan - Issue #2145

## Objective

Condense `src/references/merge-gate.md` from 615 LOC to `<= 600` LOC (safely below the 606-LOC `V-CONTENTGATE-01` ceiling in `scripts/lib/build/content-gate-facts.ts`, leaving headroom for #2140) without dropping any rule, CLI invocation, V-code citation, section heading, or test-asserted string, then run `bun run build` and verify `117/117` checks pass.

Pareto: Gain 9, Effort 1 -> Priority = `9 * (11 - 1) = 90` (>= 30).
Possible duplicate of `documentation/plans/plan-playbooks-never-gh-run-watch-without-interval-120-budget-bulk-rest-scans.md`: advisory (that plan is `archived` and targeted an earlier budget fix).

## Touch-Paths

- `src/references/merge-gate.md` plus all generated dist trees per `scripts/lib/build/targets.ts`
- `documentation/plans/plan-fix-docs-condense-src-references-merge-gate-md-within-the-606-loc-v-contentgate.md`
- `documentation/INDEX.md`

## Documentation Impact

`src/references/merge-gate.md` and its 9 compiled `merge-gate.md` dist mirrors per `scripts/lib/build/targets.ts`, plus the carried plan file at `documentation/plans/plan-fix-docs-condense-src-references-merge-gate-md-within-the-606-loc-v-contentgate.md` and regenerated `documentation/INDEX.md`. No new `documentation/` concern doc beyond this plan (search-before-write checked `documentation/INDEX.md`).

## Task Steps

- [ ] **1. Baseline verification**: Run `bun test scripts/verify.content-gates.test.ts` and `bun run verify` (or targeted check) on `e79ce046c` to confirm `V-CONTENTGATE-01` fails solely on `src/references/merge-gate.md` (615 LOC > 606 LOC).
- [ ] **2. Condense `src/references/merge-gate.md` to `<= 600` LOC (prose-tightening only)**: Tighten wrapped multi-line prose paragraphs across `L3–L20` (intro & `leave-open` bypass), `L28–L45` (CI-wait poller contract), `L115–L140` (Condition 3), `L162–L168` (cycle detection), `L187–L223` (forge-drift & `leave-open` carve-out/restack), `L246–L249` (batch summary), `L286–L309` (review artifact gate), `L347–L352` (`pipelineVerdict`), `L378–L390` & `L453–L459` (stacked-child repair & PATCH read-back), `L476–L517` (§ 8 base guard), and `L613–L615` (`## Consulted by` closing note) to trim ~18–22 lines so `wc -l src/references/merge-gate.md` is `<= 600` (and every `##` section stays well below `267` LOC). Preserve verbatim:
  - All `##` / `###` headings (`## 7. Stacked-child tip capture and post-merge repair (issue #794)`, `## 9. Batched verification — opt-in, one consumer run per merge batch`, etc.).
  - `Stacking is the only behavior (`queue-dag.md` Step 3b)` (`V-STACK-03` / `scripts/verify.stacking-only.test.ts`).
  - `Gate Content Contract` citations (`V-GATECONTENT-01` / `scripts/checks/gate-content-contract.check.ts`).
  - § 7 recovery route table (`L424–L428`) verbatim (`scripts/lib/stack-lifecycle.test.ts:98`).
  - § 7 `parent-landed` and the single line containing `--is-ancestor` with `never` (`scripts/stack-docs-contract.test.ts:47-63`).
  - § 9 markers `batch_verify`, `batch_gate_allows`, `merge-batch.ts`, `Stale-verdict guard`, `head SHA`, `integration_base_sha`, `Integration-base guard`, `Gate-dropout guard`, `merge-batch.ts dropout` (`scripts/pr-sizing-docs-contract.test.ts:34-56`).
  - Every V-code (`V-INT-02`, `V-PARETO-01`, `V-CI-01`, `V-MERGE-01` BLOCK, `V-MERGE-02` WARN, `V-DRY-01`), every CLI command/flag/exit code, and every `## Edge cases` / `## Consulted by` row.
- [ ] **3. Rebuild compiled targets**: Run `bun run build` so all 9 generated `merge-gate.md` mirrors listed in Touch-Paths update from `src/references/merge-gate.md`.
- [ ] **4. Verify all checks & doc-contract tests**: Run `bun run verify` (must pass `117/117`), `bun test scripts/verify.content-gates.test.ts scripts/stack-docs-contract.test.ts scripts/pr-sizing-docs-contract.test.ts scripts/lib/stack-lifecycle.test.ts scripts/verify.stacking-only.test.ts`, and `wc -l src/references/merge-gate.md` (`<= 600`). Confirm `git diff --name-only` touches only declared Touch-Paths.
