---
issue: #1627
plan_base_commit: 3f73bbd1bd0010400438582a7f42b87c6b1987af
track: standard
task_type: bugfix
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
package_root: null
rulings_checked_at: null
ruling_conflicts: []
---
# Plan: derive the squash-replay merge base from the merged parent PR head (issue #1627)

## Objective
`scripts/stack-repair.ts repair` refuses any child whose `parent_tip_sha` is null (`planRepair`, stack-repair.ts:101-107). Owner, cross-session and external `stacked_on_pr` children therefore always fall back to manual rounds. Resolve the merge base from the merged parent PR's head (`refs/pull/<N>/head`, which survives branch deletion) when no tip was captured, and keep a captured tip as a cross-check.

Pareto: Gain 8, Effort 4, Priority 56 (>= 30). Root cause (V-FIX-01): the merge base is read only from queue state written at stack creation; nothing reconstructs it from the forge afterwards.

## Touch-Paths
- scripts/stack-repair.ts
- scripts/stack-repair.test.ts
- scripts/lib/stack-merge.ts (only if the resolver helper lives there; else new scripts/lib/parent-tip.ts + parent-tip.test.ts)
- src/references/merge-gate.md (§ 7 prose: fallback and cross-check) plus all generated dist trees per `scripts/lib/build/targets.ts`
- documentation/ entry staged for docs_impact (carry-step owned)

## Design
1. New pure/injectable `resolveParentTip({ captured, parentPr, fetchPrHead, isAncestor })` returning `{ tip, source: 'captured'|'forge', crossCheck: 'agree'|'captured-ancestor-of-head'|'diverged'|'none' }` or `{ refusal }`. `fetchPrHead` is injected: real impl runs `git fetch origin refs/pull/<N>/head` then `rev-parse FETCH_HEAD` (REST/git only, no `gh pr`/GraphQL); tests inject a fake and never call the forge.
2. Order: captured tip present -> use it; cross-check it is an ancestor of (or equal to) the PR head when the head is readable; diverged (force-push) -> refuse with a message naming both SHAs. Captured absent -> use PR head (tip source `forge`); unreadable ref -> refuse with the existing manual-recovery message plus the reason. Never silently pick the forge head over a captured one.
3. `planRepair` stops refusing on a null tip when a parent PR is known; the parent PR comes from the child's `stacked_on_pr` or the parent issue's `pr` (existing `effectiveParent`/queue lookup). `applyOneRepair` resolves the tip once, then the existing `isAncestor(tip, child)` guard and `replayMerge` guards run unchanged (a head that is not an ancestor of the child is refused as `not-ancestor`, never replayed).
4. Batching: each child already gets exactly one commit and one `push` from `replayMerge`; add a test asserting one push per child across multiple children, no code change expected. Dry-run output shows the resolved tip and its source.
5. Prose: merge-gate.md § 7 gains the fallback sentence and the cross-check rule; no token-ceiling-affecting growth beyond a few lines.

## Task Breakdown (tests first, shown failing before the fix)
1. **Resolver unit tests** (red first): captured only; forge only; both agree; captured behind head; diverged -> refusal; unreadable ref -> refusal. **AC**: `bun test scripts/stack-repair.test.ts` (or parent-tip.test.ts) runs these and each fails before the resolver exists.
2. **planRepair/applyOneRepair wiring**: null tip with known parent PR no longer refused; null tip and no parent PR still refused. **AC**: the existing refusal test (stack-repair.test.ts:107) is updated to the no-parent-PR case and passes; a new test with a parent PR produces a command plan.
3. **End-to-end fixture** with real git in a temp repo and an injected `fetchPrHead`: squashed parent on main, parent branch deleted, child with extra commits, conflicting overlap. **AC**: a clean overlap yields one merge commit with parents [child, main], one push, own-diff file count unchanged; the conflicting overlap returns `conflict` and pushes nothing.
4. **Batch**: two children replayed in one run yield exactly one push each. **AC**: push-call count asserted equal to child count with an injected git runner.
5. **Prose + mirrors**: edit merge-gate.md § 7, run one build through `with-test-lock` if generated mirrors require it. **AC**: `bun run scripts/stack-docs-contract.test.ts` target (scoped) passes.

## Dependency Blast-Radius
Consumers of `planRepair`/`applyOneRepair`/`findStackedChildren`: stack-repair.ts only plus stack-repair.test.ts and phase-loop.md Step 0.7/4.6 prose (dry-run exit semantics: a previously REFUSED null-tip child now plans OK; Step 0.7 STOP condition narrows to "unresolvable from both sources"). Executed check at implement time: `grep -rn "planRepair\|parent_tip_sha" scripts src` before and after.

## Codebase Conventions
- Inject forge and git (`GitRunner` in stack-merge.ts, `PrRowFetcher` in forge-adapter/pr-landing.ts); never call the real forge in tests.
- REST/git only; no `gh pr edit` or GraphQL (stack-repair.ts:96-100 comment).
- Reuse `isAncestor`, `replayMerge`, `effectiveParent`; do not reimplement (V-INT-02).
- `parseFlags`/`requireFlag` from argv-flags.ts for any new flag (V-ARGV-01).

## Critical Files
- `scripts/stack-repair.ts`
- `scripts/lib/stack-merge.ts`
- `src/references/merge-gate.md`

## Execution Strategy & Stop Conditions
- Run only the changed test files through `with-test-lock` after `free -m` MemAvailable >= 2500 MB; CI runs the rest.
- If `refs/pull/<N>/head` cannot be fetched on Gitea (no equivalent ref) then stop and keep the refusal for that forge, filing a follow-up issue instead of guessing.
- If the implementer or reviewer token ceilings would be exceeded then split the prose change into its own PR rather than raising them.
- If the forge head is not an ancestor of the child then abort the replay with the existing `not-ancestor` refusal.

## Documentation Impact
merge-gate.md § 7 (fallback + cross-check); stage a documentation/ note only if the carry-step finds a companion doc listing the refusal.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no queue schema change; `parent_tip_sha` stays optional)
- ac_mapping: PASS
- critical_files_exist: PASS
- mitigation_concrete: PASS

## Scope Amendments
- widen: scripts/lib/forge-adapter/pr-landing.ts (+ pr-landing.test.ts) — `readPrHeadSha` reads the parent PR head the resolver needs; the read channel lives there.
- widen: src/references/phase-loop.md — Step 0.7 prose said the base is recoverable only while the parent branch exists, which the derivation falsifies; reworded (capture preferred, derivation fallback).
- widen: src/references/queue-dag.md — the `parent_tip_sha` field description now names the derivation fallback.
- widen: scripts/lib/parent-tip.ts + parent-tip.test.ts — the resolver extracted per the plan's "else new scripts/lib/parent-tip.ts" clause.
