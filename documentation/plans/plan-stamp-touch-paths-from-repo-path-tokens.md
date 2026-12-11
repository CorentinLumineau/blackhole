---
type: plan
summary: "Stamp queue touch_paths from repo path tokens in the issue title and body between the label map and default_touch_paths (issue #2225, PR #2226)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2225"
created: 2026-12-11
last_updated: 2026-12-11
---

# Plan - Issue #2225

Retroactive plan: describes the diff already on PR #2226 (`blackhole/issue-2225`, head `48903d65a`, fix round 1 applied). It adds no work beyond that diff.

## Objective
Ingest and reconcile in `scripts/lib/forge-sync.ts` stamp `touch_paths` from `touch_paths_by_label`, else `default_touch_paths`. Issues in disjoint trees with no mapped label therefore all collide on the default and `planWave` holds them `overlap`. Add a middle tier: repo path tokens in the issue title and body, extracted with `extractPathTokens`. Stamp order becomes label map, then path tokens, then `default_touch_paths`. A planner-authored `touch_paths` stays preserved on reconcile. Pareto: gain=5 effort=4 priority=35 (>= 30, passes the gate).

## Touch-Paths
- `scripts/lib/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `scripts/lib/backlog-hygiene.ts`
- `src/references/config-template.md`
- `src/references/forge-sync.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`. The same rebuild also refreshed stale mirrors of `scripts/merge-train.ts`, `scripts/peer-campaigns.ts` and `scripts/lib/build/paths.ts` that already differ from their sources on `main`. That is build output, not a hand edit.

## Documentation Impact
`src/references/config-template.md` (`touch_paths_by_label` row), `src/references/forge-sync.md` (ingest template and `touch_paths` stamp paragraph). Both are updated in the PR, as the documentation-integration-floor ruling requires. No `ARCHITECTURE.md`, `DESIGN.md` or ADR change.

## Task Steps
1. `backlog-hygiene.ts`: export `extractPathTokens` (was module-private).
2. `forge-sync.ts`: add `extractRepoTouchPaths(text)`. It filters `extractPathTokens` output (no URLs, absolute, parent or `~` paths, labels or prose). It keeps files, `dir/**` globs and known workspace roots, normalizing a bare workspace dir to `dir/**`.
3. `forge-sync.ts`: `stampTouchPaths(labels, config, byLabel, text?)` tries mapped labels, then extracted tokens, then `default_touch_paths`. `ingest` and `reconcile` pass `title + body`. `reconcile` re-stamps only when the stored value equals the text-aware stamp, the labels-only stamp, or `default_touch_paths`. Anything else is a planner's and is kept.
4. Update the two reference docs (`config-template.md`, `forge-sync.md`) to describe the three-tier order.
5. Tests in `forge-sync.test.ts` (below), written red-first.

## Acceptance Criteria (each mapped to a test in the PR)
- AC1: with no mapped label, ingest stamps repo path tokens from title and body (file, `dir/**`, workspace dir normalized to `dir/**`). URLs, absolute paths and prose slashes are ignored. A text with no repo path falls back to `default_touch_paths`. Test: `scripts/lib/forge-sync.test.ts::path-token fallback extracts repo paths from title/body before falling back to default_touch_paths`.
- AC2: disjoint extracted paths let `planWave` schedule the issues as separate units instead of an `overlap` hold. Test: the same test (the `planWave` assertion `units.map(u => u.issue)` equals `[2, 1, 3]`).
- AC3: the label map beats path tokens on ingest. Test: `the label map beats path tokens in the title or body on ingest`.
- AC4: the label map beats path tokens on reconcile (a text-stamped entry is re-stamped to the mapped paths). Test: `on reconcile the label map still beats path tokens: a text-stamped entry is re-stamped to the mapped paths`.
- AC5: reconcile upgrades a legacy `default_touch_paths` entry via path tokens. A planner-authored `touch_paths` is preserved even when the labels change. Test: `reconcile upgrades legacy default_touch_paths via path-token fallback while preserving planner-authored touch_paths`.
- AC6: the docs state the three-tier order (`config-template.md`, `forge-sync.md`; `queue-dag.md` keeps main's wording, which stays accurate, to avoid a V-STACK-02 overlap with #2199). No code test. Verified by `bun run build` mirror parity plus `bun run verify`.

## Task Breakdown
- [x] **TDD Baseline Verification**: run the suite before changes. — **AC**: baseline pass counts quoted in the completion evidence.
- [x] **Write Failing Tests**: the four new tests in `forge-sync.test.ts` (AC1-AC5). — **AC**: tests fail before the `forge-sync.ts` change and pass after.
- [x] **Implement Minimal Logic**: `extractPathTokens` export, `extractRepoTouchPaths`, the three-tier `stampTouchPaths`, and the reconcile guard. — **AC**: AC1-AC5 tests pass; only Touch-Paths files modified.
- [x] **Docs and build**: update the two `src/references/*.md` files (`config-template.md`, `forge-sync.md`) and run `bun run build`. — **AC**: generated mirrors match `scripts/lib/build/targets.ts`; the `--check` verify step is clean.
- [ ] **Verify Integrity**: `bun test scripts/lib/forge-sync.test.ts` plus `bun run verify`. — **AC**: green output quoted in the completion evidence (CI per the repo's delegation policy).

## Sprint Contract
Per-task ACs above are the definition of done. Review risks, not a plan scope change: (a) `extractRepoTouchPaths` is a heuristic filter, so a false-positive path only narrows scope. (b) The reconcile triple-equality check is what keeps planner-authored paths safe, and it is covered by AC5.
