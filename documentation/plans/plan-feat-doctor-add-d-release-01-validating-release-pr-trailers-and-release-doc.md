---
type: plan
summary: "Extend the D-RELEASE-01 doctor check to validate release.pr_trailers and a release.doc path that must exist (issue #2290), reusing readReleaseContract"
status: archived
outcome: implemented
review_trigger: "on issue-close #2290"
created: 2026-12-12
last_updated: 2026-12-12
---

# Plan - Issue #2290

## Objective
Extend the existing `D-RELEASE-01` doctor check (`checkVersionBump`, `scripts/doctor.ts:228`) so it also validates `release.pr_trailers` and `release.doc`. Today it reads only `version_bump` and `hold_paths`; a malformed `pr_trailers` or a missing `doc` file surfaces only at launch as `Release contract: invalid`. Priority 32 (gain 4, effort 3) passes the Pareto gate.

The check id and severity (`WARN`, never blocks) are unchanged; the check is widened, not duplicated. Validation reuses `readReleaseContract` (`scripts/lib/version-bump-model.ts:149`), which already throws with the key path for a non-array or invalid `pr_trailers` entry and for an invalid `doc` path; the only new logic is that `doc` exists on disk under the repo root.

## Touch-Paths
- `scripts/doctor.ts`
- `scripts/doctor.test.ts`
- `src/references/config-template.md` (the `release` row, line 104) plus all generated dist trees per `scripts/lib/build/targets.ts`

Not touched: `scripts/lib/version-bump-model.ts` (reused as is), launch card, discovery, merge-risk.

## Documentation Impact
- `src/references/config-template.md:104`: the row says `doctor` reports only an invalid `version_bump` or `hold_paths` as `D-RELEASE-01` and that `pr_trailers`/`doc` show only at launch; update it to say `D-RELEASE-01` covers all four keys, including a `release.doc` path that does not exist.
- No other doc lists D-codes (`grep -rn "D-RELEASE-01" src documentation/reference` finds only this row); ADRs, ARCHITECTURE.md, DESIGN.md: None, no decision changes.

## Task Steps
1. Baseline: run `bun test scripts/doctor.test.ts`.
2. Failing tests first, in the `checkVersionBump (D-RELEASE-01)` describe (`doctor.test.ts:399`), using a temp dir as repo root:
   - valid `pr_trailers: ['Release-Note']` plus an existing `release.doc` passes and the detail names both;
   - `pr_trailers` not an array, an empty string `''`, and a non-string entry each fail with a detail containing `release.pr_trailers`;
   - `release.doc` naming a missing file fails with a detail containing `release.doc`; `release.doc` naming an existing file passes;
   - absent `release` block still passes with the `at-cut`/`default` detail (existing test, unchanged); `exitCodeFromChecks` stays `0` for every failure (severity `WARN`).
3. Implement in `scripts/doctor.ts`: change `checkVersionBump(config)` to `checkVersionBump(config, repoRoot)`; call `readReleaseContract(config)` (replaces the separate `readVersionBump`/`readReleaseHoldPaths` calls, import updated), keep the existing detail text, append `; release.pr_trailers N name(s)` and `; release.doc <path>` when set; when `doc` is set and `fs.statSync(path.join(repoRoot, doc))` is not a file, return `ok: false` with detail `release.doc: <path> does not exist`. Update the call site at `doctor.ts:672` to pass `repoRoot`.
4. Docs: edit `src/references/config-template.md:104`, then `bun run build`.
5. Verify: `bun test scripts/doctor.test.ts`, then `bun run verify`; quote the output.

## Codebase Conventions
- Checks are pure functions returning `DoctorCheck` `{ id, severity, ok, detail }` and catch resolver errors into `ok: false` with `error.message` (see `checkPrSizing`, `checkVersionBump` at `doctor.ts:212-240`); follow that shape.
- `readReleaseContract` is the single resolver for the release block (`version-bump-model.ts:1-4`); do not re-parse `pr_trailers` or `doc` in doctor (`V-INT-02`, issue's own hint).
- `doc` is already normalized to a repo-relative POSIX path by `readReleaseDoc`; resolve it against `repoRoot` only for the existence test.

## Database/API Schema Changes
None. `checkVersionBump` gains a second parameter `repoRoot: string` (internal to `scripts/doctor.ts`, one caller at `doctor.ts:672`, tests updated); config schema unchanged.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change)
- Threat screen: inert (`route.security_review_required=false`); UI gate: inert (`route.ui=false`)

## Task Breakdown (acceptance)
- **AC1**: `bun test scripts/doctor.test.ts -t D-RELEASE-01` has a case per malformed `pr_trailers` shape and a missing `release.doc`, each asserting `ok: false` and the key path in `detail`; the cases fail before step 3 and pass after.
- **AC2**: an absent `release` block still returns `ok: true` (existing test passes unchanged).
- **AC3**: `bun run verify` is green.
