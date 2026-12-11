---
type: plan
summary: "Narrow mergeTreeVerdict conflicts to files both PRs touched so a stale-base older PR cannot force a false V-STACK-02"
status: archived
outcome: implemented
review_trigger: "on issue-close #2270"
created: 2026-12-11
last_updated: 2026-12-11
related:
  - documentation/decisions/ADR-051-stacking-only-overlap-strategy.md
---

# Plan - Issue #2270

## Objective
Stop `mergeTreeVerdict` reporting `'conflict'` (and so `pickParent` forcing a false `V-STACK-02`) when `git merge-tree` conflicts only on files that are not changed by both PRs (stale-base trunk drift). A conflict on a mutually touched, non-regenerated file must still report `'conflict'`.

Approach: `mergeTreeVerdict` gains an optional trailing `touched?: ReadonlySet<string>` (the intersection of both PRs' changed files). After the existing empty-list guard, the conflicted paths are narrowed to `touched` before `withoutRegenerated`; when `touched` is omitted behaviour is unchanged. Both production call sites pass the intersection of `me.files` and `other.files`.

## Touch-Paths
- `scripts/lib/stack-overlap.ts` (add `touched` to `mergeTreeVerdict` and `verifiedPrMergeTree`)
- `scripts/lib/stack-overlap.test.ts`
- `scripts/stack-check.ts` (pass the intersection in the `conflicts` callback)
- `scripts/stack-parent.ts` (pass the intersection in the `recheck` callback)

## Documentation Impact
None — internal verdict-filter refinement; ADR-051/ADR-055 semantics (merge-tree decides, shared file is a prefilter) are unchanged.

## Task Steps
1. Red first: in `scripts/lib/stack-overlap.test.ts` (real-git block near line 272) build a temp repo where branch `old` is based on a stale commit, `main` advances editing `trunk.txt`, branch `fresh` (from advanced main) edits `shared.txt` lines far from `old`'s edit and `old` also edits `shared.txt` plus conflicts on `trunk.txt` via the base drift. Assert `mergeTreeVerdict(run, 'fresh', 'old', undefined, undefined, false, new Set(['shared.txt']))` is `'clean'` and, through `pickParent` with a `conflicts` callback using it, the result is `{ kind: 'none' }`. **AC**: test fails before the code change and passes after.
2. Second test: both branches edit the same `shared.txt` line (mutual conflict) with the same `touched` set; assert `'conflict'` and `pickParent` returns `kind: 'stack'`. **AC**: passes before and after (guards over-filtering).
3. In `scripts/lib/stack-overlap.ts` add the optional `touched` parameter to `mergeTreeVerdict`: keep the `conflicted.length === 0 -> 'conflict'` guard, then `const relevant = touched ? conflicted.filter((f) => touched.has(f)) : conflicted;` feed `relevant` to `withoutRegenerated` and the appendOnly check (empty `relevant` is clean). Thread `touched` through `verifiedPrMergeTree`. **AC**: both new tests green; existing `mergeTreeVerdict` tests unchanged and green.
4. Wire callers: in `scripts/stack-check.ts` and `scripts/stack-parent.ts` pass `new Set(me.files.filter(f => other.files.includes(f)))` (null files already excluded upstream by `pickParent`; treat null as omitted, i.e. no narrowing). **AC**: `bun test scripts/lib/stack-overlap.test.ts scripts/stack-check.test.ts scripts/stack-parent.test.ts` pass (run only those; CI runs the full suite).
5. Scout Check inside the diff; add a one-line doc comment on the `touched` param (single canonical rationale, no issue numbers).

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change; `mergeTreeVerdict` gains an optional trailing parameter, backward compatible)
- ADVISORY: rename/delete conflicts name the old path only; the intersection filter could miss a rename-vs-edit conflict where only one side lists the old path. Accepted: the file-overlap prefilter already requires a shared changed path, and `git diff --name-only` lists rename sources as deletions.
- Data-structure orientation: `touched` is consumed with `.has(path)` on conflicted path strings (call site `mergeTreeVerdict` filter above), matching `REGENERATED_PATHS.has(f)` in `withoutRegenerated`.
- Pareto: Gain 7, Effort 3, Priority 56 (>= 30).
