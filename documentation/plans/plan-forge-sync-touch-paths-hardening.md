---
type: plan
status: archived
outcome: implemented
summary: "Harden extractRepoTouchPaths and reconcile against prose pairs, line suffixes and stale text stamps"
review_trigger: "on issue-close #2267"
created: 2026-12-11
last_updated: 2026-12-11
---

# Plan - Issue #2267

## Objective
Harden `extractRepoTouchPaths` and `reconcile` in `scripts/lib/forge-sync.ts` so a text-derived `touch_paths` stamp is never wrong or stale. Pareto: gain=5 effort=2 priority=45 (>= 30, passes).

## Touch-Paths
- `scripts/lib/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `src/references/forge-sync.md` (only the `touch_paths` stamp paragraph)

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
`src/references/forge-sync.md` `touch_paths` stamp paragraph: note the line-suffix strip, the prose/version rejections and the re-stamp-on-edit rule. No ARCHITECTURE.md, DESIGN.md or ADR change.

## Task Steps
1. (Red first) Add failing tests in `scripts/lib/forge-sync.test.ts`, one per case. Run `bun test scripts/lib/forge-sync.test.ts` and see them fail.
   - `ci/cd` yields `[]`.
   - `org/repo.git` and `node/v1.2` yield `[]`.
   - `see scripts/lib/foo.ts:42 and src/a.ts` yields `['scripts/lib/foo.ts', 'src/a.ts']`; also `foo.ts:42:7` and `foo.ts:42-50`.
   - Regression: `apps/voyage`, `apps/voyage/`, `src/a.ts` and a `/**` glob still extract.
   - Reconcile: an entry ingested from body text A whose forge body is edited to text B gets B's stamp. A planner-rewritten `touch_paths` is still preserved after the body edit. A label-mapped stamp is unaffected.
2. In `extractRepoTouchPaths`, strip a trailing `:<line>[:<col>|-<line>]` (`/:\d+(?:[:-]\d+)?$/`) from each token before the `includes('/')`/`CLEAN_REPO_PATH_RE` checks.
3. Reject prose pairs: remove `ci` from `WORKSPACE_ROOT_SEGMENTS` (`.github` already covers workflows; a real `ci/foo.yml` file still passes via the file rule). A bare `ci/` directory token is no longer stamped, which is acceptable for a narrow stamp: a missed narrow stamp falls back to `default_touch_paths`, the safe side.
4. Tighten `FILE_EXT_RE` so the extension has at least one letter and is not `git` (`/\.(?!git$)[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]{0,7}$/`). This rejects `v1.2` and `repo.git`.
5. Stale stamp: `ingest` records `touch_paths_stamp` (a copy of the stamp it wrote). `reconcile` treats the entry as re-stampable when the held `touch_paths` JSON equals `entry.touch_paths_stamp` (unchanged since ingest, so not a planner's), in addition to the existing three equality tests. It then writes both the new `touch_paths` and the new `touch_paths_stamp`. The field lives on `SyncedEntry` (`Record<string, unknown>`), so no schema change. A planner rewrite makes held differ from the recorded stamp and so preserves it.
6. Update the `src/references/forge-sync.md` paragraph, run `bun run build`, then `bun test scripts/lib/forge-sync.test.ts` and typecheck/lint.

## Acceptance Criteria
- **AC**: `extractRepoTouchPaths('ci/cd')`, `('org/repo.git')`, `('node/v1.2')` each return `[]` (tests in `forge-sync.test.ts`).
- **AC**: `extractRepoTouchPaths('see scripts/lib/foo.ts:42 and src/a.ts')` returns `['scripts/lib/foo.ts','src/a.ts']`.
- **AC**: reconcile after a body edit re-stamps an unchanged ingest stamp and keeps a planner-authored stamp; verified by two reconcile tests citing `forge-sync.ts` `reconcile` (production consumer of `stampTouchPaths`).
- **AC**: `bun test scripts/lib/forge-sync.test.ts` exits 0 and `bun run build` leaves no uncommitted dist drift.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change; one extra optional queue-entry field `touch_paths_stamp`)
- ac_mapping / critical_files_exist / mitigation_concrete: n/a (Quick Track, sections not emitted)

## Risks
- If the existing reconcile tests fail after step 5, then revert the step and re-plan rather than weakening the planner-preserved rule.
