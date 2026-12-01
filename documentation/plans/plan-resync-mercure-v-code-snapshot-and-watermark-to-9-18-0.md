---
type: plan
summary: "Resync the mercure V-code snapshot and reviewed-version watermark to 9.18.0 (issue 1702)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1702"
created: 2026-12-01
last_updated: 2026-12-01
---
# Plan - Issue #1702

## Objective
Release-mode `prj-mercure-sync` (SKILL.md Release mode, steps 10-11) for mercure `v9.16.1` -> `v9.18.0`. The research (`.blackhole/plans/issue-1702-research.md`) found one new V-code, `V-STACK-01` (HIGH), and a reworded `V-TEST-08` (MEDIUM, unchanged). Resync the vendored V-code snapshot, bump the `REVIEWED_MERCURE` watermark, and append a run-log entry. Pareto: Gain 5 x (11 - Effort 2) = 45 (>= 30).

## Touch-Paths
- `documentation/audits/mercure-vcode-snapshot.json` (`:2-3` synced_at/mercure_version; `:408-410` V-TEST-08; new `V-STACK-01` row) - regenerate with the script, never hand-edit
- `scripts/lib/mercure-compat.ts` (`:7` `REVIEWED_MERCURE`)
- `documentation/audits/mercure-sync.md` (append `## Run 7` before `## Design note for future runs` at `:381`; update frontmatter `last_updated`)

No `src/**` source is touched, so no generated dist tree changes. No `templates/hooks/**`.

## Documentation Impact
- `documentation/audits/mercure-sync.md`: run-log entry plus `last_updated`; its root `documentation/INDEX.md` row (`:32`) derives from frontmatter `summary`/`type`/`status`/`review_trigger`, none of which change, so `generate-doc-index.ts --check` stays clean.
- `documentation/audits/mercure-vcode-snapshot.json`: not an indexed doc (JSON).
- `documentation/audits/mercure-parity-matrix.md`: None - research found no matrix row touched; V-STACK-01 is a structural-class gap with no ADOPT item (see Task 3 verdict).

## Task Steps
1. **Pre-check the mercure source.** In `~/Documents/Git/ai/mercure` (checkout is `v9.18.0-36`, plugin.json `4: "version": "9.18.0"`), run `git diff v9.18.0 HEAD --stat -- mercure-plugin/rules/references/v-codes-*.md`. Empty means the working tree equals the tag for V-code tables; run the script against it. Non-empty means create a throwaway worktree at tag `v9.18.0` outside the repo and use that as `--mercure-root` (the script reads the working tree, not a tag).
2. **TDD red.** Before any edit, record: `jq -r '.codes["V-STACK-01"].severity // "absent"' documentation/audits/mercure-vcode-snapshot.json` prints `absent`; `jq -r '.mercure_version'` prints `9.16.1`.
3. **Resync snapshot** via the existing script (`scripts/lib/mercure-vcode-snapshot.ts:70-80`, SKILL step 11): `bun run scripts/lib/mercure-vcode-snapshot.ts --mercure-root <path>`. It asserts exactly 8 `v-codes-*.md` files and aborts otherwise (stop condition below).
4. **Bump watermark**: `scripts/lib/mercure-compat.ts:7` -> `{ version: '9.18.0', reviewed_at: '2026-12-01' }`. Single-line edit; `mercure-drift.test.ts:36-37` asserts only shape, and the `9.16.1` literals in `mercure-drift.test.ts`, `run-state.test.ts` are injected fixtures independent of the constant, so they stay.
5. **Append run-log** `## Run 7 - 2026-12-01 (release-mode sweep, v9.16.1 -> v9.18.0)` to `mercure-sync.md` following Run 6's shape (Scope, Mechanism inventory table, V-code snapshot refresh, Outcome): tags v9.17.0 (2026-11-12) and v9.18.0 (2026-11-19); V-STACK-01 HIGH new, V-TEST-08 description rewritten (ADR-132), 115 -> 116 codes, no severity change on any shared code; rules restructure (enforcement contract to `rules/references/`, `error-handling`/`scout-protocol` deleted) with no blackhole citation; 4 agent files changed, none deleted/renamed; V-INT-01 causal claim in the issue unsupported (detector scripts unchanged between tags). Verdict for V-STACK-01: blackhole's stacking-only overlap strategy (ADR-051, `V-STACK-02/03`) already covers the concern; no new ADOPT/ADAPT item, 0 issues filed. Watermark `v9.16.1` -> `v9.18.0`. Update the "Design note for future runs" watermark sentence (currently "The watermark is now `v9.16.1` (Run 6)").
6. **Parity confirm**: `V-STACK-01` exists in mercure only, so `checkVcodeParitySeverity` (`vcode-parity.check.ts:65-71`, skips ids absent from blackhole's table) emits no `V-MPARITY-01`; no allowlist entry is needed. If a finding appears, STOP (see below).

## Task Breakdown (acceptance criteria)
- **T1 Snapshot resync** - **AC**: `jq -r '.mercure_version' documentation/audits/mercure-vcode-snapshot.json` = `9.18.0`; `jq '.codes|length'` = 116; `jq -r '.codes["V-STACK-01"].severity'` = `HIGH`; `jq -r '.codes["V-TEST-08"].description'` contains `E2E-dominated` and not `<50% unit`; `synced_at` starts `2026-12-01`; `git diff --stat` on the file shows only those rows, `mercure_version`, `synced_at` (and `mercure_commit` if the script fills it) changed - scope: that one file, no exemptions.
- **T2 Watermark** - **AC**: `grep -n "version: '9.18.0', reviewed_at: '2026-12-01'" scripts/lib/mercure-compat.ts` matches line 7 exactly once; `bun test scripts/lib/mercure-drift.test.ts scripts/lib/campaign-status/run-state.test.ts scripts/mercure-drift-issue.test.ts` passes (scoped, one file set).
- **T3 Run log** - **AC**: `grep -c "^## Run 7 - 2026-12-01" documentation/audits/mercure-sync.md` = 1, placed before `## Design note for future runs`; entry names V-STACK-01, V-TEST-08, the 115 -> 116 count, and "0 issues filed"; no stale "watermark is now `v9.16.1`" remains in that file's design note (scope: `mercure-sync.md`; Run 6's historical rows are exempt).
- **T4 Parity green** - **AC**: the `vcode-parity` check run (scoped, via the check's module or `bun run verify` once before push) reports no `V-MPARITY-01`/`V-MPARITY-02` finding; `bun run scripts/generate-doc-index.ts --check` exits 0.

## Test Plan (TDD)
No new production logic, so no new unit test (V-YAGNI-01). Red-before-green is the T1 `jq` pre/post assertion (absent -> HIGH, 9.16.1 -> 9.18.0) plus the existing guards: `mercure-vcode-snapshot.test.ts` (script shape), `mercure-drift.test.ts:36-37` (constant shape), `vcode-parity.check.ts` (severity parity + 90-day staleness). Per CI-first policy: run only those scoped files locally under `with-test-lock` (free memory >= 2500 MB); the full `bun run verify` at most once before push, never concurrently.

## Execution Strategy & Stop Conditions
- If the script aborts because the v-codes file count is not 8, then stop and report; do not hand-edit the JSON.
- If the vcode-parity check reports a `V-MPARITY-01` finding after resync, then stop and revise this plan (a shared-id severity divergence would need an allowlist or a severity decision).
- If the mercure working tree differs from tag `v9.18.0` in `v-codes-*.md`, then use a tag-pinned worktree as in step 1 rather than the dirty checkout.

## Quality Gate Results
Quick track: `touch_paths_declared` PASS; `ac_mapping` PASS (every task carries an AC marker); `clarification_limit` PASS (0 markers); `base_commit` PASS. `schema_baseline` n/a.
