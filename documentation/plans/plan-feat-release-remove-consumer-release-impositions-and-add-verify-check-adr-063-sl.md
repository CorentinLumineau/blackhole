---
type: plan
summary: "Remove consumer-facing Blackhole release impositions (ADR-063 slice 5), add release.hold_paths support in merge-risk, and enforce V-RELEASE-01 in verify"
status: archived
outcome: implemented
review_trigger: "on issue-close #2022"
created: 2026-12-08
last_updated: 2026-12-08
related:
  - documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md
  - documentation/decisions/ADR-072-version-bump-is-each-repos-declared-release-model.md
  - documentation/plans/plan-feat-release-move-the-v-plugin-01-version-bump-from-feature-prs-to-the-release-c.md
  - documentation/plans/plan-docs-release-adr-060-banner-runbook-and-manual-path-cleanup-adr-063-slice-3.md
---

# Plan - Issue #2022

## Objective
Implement **ADR-063 Slice 5** (part of #1535; rows 3 and 4 previously landed in #1696 and #1699): remove remaining consumer-facing Blackhole release impositions (audit rows 1, 2, 5, 6), add optional `release.hold_paths` support in `merge-risk` / `config-template.md`, and add a blocking `bun run verify` check (`scripts/checks/consumer-release-imposition.check.ts`, V-code `V-RELEASE-01`) so Blackhole-only release tooling strings never re-enter shipped `src/agents/**` or `src/references/**` prose.

Constraints:
- Preserve Blackhole's own maintainer release governance in `.github/rules/release-milestone-governance.mdc` (and repo-local `AGENTS.md` / `.claude/skills/prj-create-release/SKILL.md`); do not touch `.github/workflows/**`.
- Preserve generic release tooling patterns (`.releaserc*`, `release-please*`, `semantic-release*`), `release.version_bump` behavior (`at-cut` vs `per-pr`), and `scripts/release-claims.ts` references across shipped playbooks.
- Pareto: Gain = 7, Effort = 3, Priority = 7 × (11 - 3) = 56 (>= 30, proceed).

## Touch-Paths
- `src/agents/coordinator.md`
- `src/references/{merge-risk,config-template,decision-parking,forge-channels,blackhole-vcodes}.md`
- `scripts/lib/merge-gate/merge-risk*.ts`
- `scripts/merge-risk.ts`
- `scripts/lib/version-bump-model*.ts`
- `scripts/doctor*.ts`
- `scripts/checks/consumer-release-imposition.check.ts`
- `scripts/verify.consumer-release-imposition.test.ts`
- `scripts/checks/check-utils.ts`
- `scripts/lib/build/facts.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
Shipped agent/reference docs updated in place (`src/agents/coordinator.md`, `src/references/merge-risk.md`, `src/references/config-template.md`, `src/references/decision-parking.md`, `src/references/forge-channels.md`, `src/references/blackhole-vcodes.md`) and rebuilt across all target trees via `bun run build`. Search-before-write checked under `documentation/plans/` (no existing plan doc covers ADR-063 slice 5 or issue #2022); the durable plan body is staged at `.blackhole/staged/2022/plan-feat-release-remove-consumer-release-impositions-and-add-verify-check-adr-063-sl.md` for `implementer` carry into `documentation/plans/` with automatic `documentation/INDEX.md` regeneration. `.github/rules/release-milestone-governance.mdc` and `AGENTS.md` already carry Blackhole's maintainer release rule and remain unchanged.

## Critical Files
- `src/agents/coordinator.md`
- `src/references/merge-risk.md`
- `src/references/config-template.md`
- `src/references/decision-parking.md`
- `src/references/forge-channels.md`
- `src/references/blackhole-vcodes.md`
- `scripts/lib/merge-gate/merge-risk.ts`
- `scripts/merge-risk.ts`
- `scripts/lib/version-bump-model.ts`
- `scripts/doctor.ts`
- `scripts/lib/build/facts.ts`
- `scripts/checks/check-utils.ts`
- `.github/rules/release-milestone-governance.mdc`

## Codebase Conventions
- **Config readers (`V-DRY-01` / `V-INT-02`)**: Keep `release` config parsing in `scripts/lib/version-bump-model.ts` alongside `readVersionBump(config)`, reusing its `isObject` / `describe` guards so `readReleaseHoldPaths(config)` validates `release.hold_paths` identically (`undefined` ⇒ `[]`, non-array or empty/non-string entries or invalid `Bun.Glob` patterns throw `Error` prefixed with `release.hold_paths:`), and wire `readReleaseHoldPaths(config)` into `scripts/doctor.ts`'s `checkVersionBump` (`D-RELEASE-01`) and `scripts/merge-risk.ts` (`--config`).
- **Config registration & status coverage (`V-CONFIG-02`, `V-CONFIG-03`, `V-CONFIG-04`)**: Register `release.hold_paths` in `src/references/config-template.md`'s field table and mention it in the `release` block's `## Status page coverage` Reason cell (`none`, `Other config` unchanged).
- **Check module structure & budgets (`V-CONTENTGATE-01`, `V-BLASTRADIUS-01`, `V-UNFALSIFIABLE-01`)**: `scripts/checks/consumer-release-imposition.check.ts` imports `{ root, type CheckResult }` from `./check-utils.ts` and `walkMdFiles` from `../lib/check-common.ts`, exports pure detectors above a single `checkConsumerReleaseImposition` declaration (`CHECK_TS_SECTION_PATTERN`, section `<= 68` LOC, whole file `<= 218` LOC), fails closed when any sweep directory has zero `.md` files, and exports `runChecks()`. Stage the new check file (`git add`) and re-derive the live `git ls-files` consumer count in `scripts/checks/check-utils.ts`'s header comment for `V-BLASTRADIUS-01`.
- **V-code allocation & facts SSOT (`V-GROUND-01`, `V-GROUND-02`, `V-CITE-01..03`)**: Allocate `V-RELEASE-01` (`BLOCK`) in `src/references/blackhole-vcodes.md` citing `scripts/checks/consumer-release-imposition.check.ts` without embedding raw forbidden strings in the table row; re-derive `VCODE_TABLE_ROW_COUNT` in `scripts/lib/build/facts.ts` from the live `parseVcodeTableRows` / `^\| V-` scan at implement time rather than a plan-time literal.
- **Test pairing & build idempotency (`V-TEST-01/02`, `V-BUILD-01`)**: Pair `scripts/checks/consumer-release-imposition.check.ts` with `scripts/verify.consumer-release-imposition.test.ts`; run `bun run build` twice (second run clean), commit source + dist, then run `bun run verify`.

## Database/API Schema Changes
None for a database. Interfaces and config schema changes:
- `.blackhole/config.json` (`src/references/config-template.md`): optional `release.hold_paths?: string[]` (default `[]`) — repo-relative paths or `Bun.Glob` patterns (trailing `/` matches directory prefixes) held as `release-tag` in `merge-risk`.
- `scripts/lib/version-bump-model.ts`: export `readReleaseHoldPaths(config: unknown): string[]`.
- `scripts/lib/merge-gate/merge-risk.ts`: `classifyMergeRisk` input gains optional `holdPaths?: readonly string[]` (default `[]`); `PATH_RULES` `release-tag` retains only `/(^|\/)(\.releaserc|release-please|semantic-release)/i`; `holdPaths` entries add `release-tag` under both `at-cut` and `per-pr`.
- `scripts/merge-risk.ts`: `--config` resolves both `readVersionBump` and `readReleaseHoldPaths` and forwards `holdPaths` to `classifyMergeRisk`.
- `scripts/doctor.ts`: `checkVersionBump` (`D-RELEASE-01`) also invokes `readReleaseHoldPaths(config)` so malformed `release.hold_paths` reports a `WARN` check failure.
- `src/references/blackhole-vcodes.md`: allocate `V-RELEASE-01` (`BLOCK`, primary site `scripts/checks/consumer-release-imposition.check.ts`).

## Dependency Blast-Radius
Consumers of `classifyMergeRisk`, `scripts/merge-risk.ts --config`, `readVersionBump` / `version-bump-model.ts`, and `D-RELEASE-01` (`checkVersionBump`) found via `grep -rn` across `scripts/` and `src/`:

| Consumer (`file:line`) | Classification | Note | Verification |
|---|---|---|---|
| `scripts/merge-risk.ts:63` | TRANSPARENT | Passes optional `holdPaths` from `--config` into `classifyMergeRisk` | `executed: bun test scripts/lib/merge-gate/merge-risk.test.ts → pass (covered in 235-test baseline)` |
| `scripts/lib/merge-gate/merge-risk.test.ts:42-45,130` | BREAKING | Existing test cases assert hardcoded blackhole paths return `release-tag`; update to generic release tooling + explicit negative/holdPaths tests | `executed: bun test scripts/lib/merge-gate/merge-risk.test.ts → pass (covered in 235-test baseline)` |
| `src/references/phase-loop.md:190` | TRANSPARENT | Already passes `--config <abs .blackhole/config.json>` to `scripts/merge-risk.ts` | `reasoned: prose invocation unchanged; --config flag already supplied` |
| `scripts/doctor.ts:192-200` | TRANSPARENT | Calls `readReleaseHoldPaths(config)` alongside `readVersionBump(config)` inside `checkVersionBump` | `executed: bun test scripts/doctor.test.ts → pass (covered in 235-test baseline)` |
| `scripts/doctor.test.ts:358-380` | TRANSPARENT | Existing `D-RELEASE-01` assertions stay compatible; add invalid `release.hold_paths` test | `executed: bun test scripts/doctor.test.ts → pass (covered in 235-test baseline)` |
| `scripts/lib/campaign-status/launch-config-rows.test.ts:298` | TRANSPARENT | Calls `readVersionBump(LEGACY)` directly; signature unchanged | `executed: bun test scripts/lib/campaign-status/launch-config-rows.test.ts → pass (covered in 235-test baseline)` |

Baseline run executed on `plan_base_commit` (`439cca54fba501031e916f0cd00555eb622d57bb`): `bun test --cwd /Users/morphism/Documents/git/blackhole scripts/lib/merge-gate/merge-risk.test.ts scripts/lib/version-bump-model.test.ts scripts/doctor.test.ts scripts/lib/campaign-status/launch-config-rows.test.ts scripts/verify.ground-truth.test.ts scripts/verify.config-registration.test.ts scripts/verify.status-coverage.test.ts scripts/verify.retired-config-keys.test.ts scripts/verify.vcode-citation.test.ts scripts/verify.check-utils-blast-radius.test.ts` → `235 pass, 0 fail, 755 expect() calls`.

## Execution Strategy & Stop Conditions
- If any test in the baseline run (`merge-risk.test.ts`, `version-bump-model.test.ts`, `doctor.test.ts`, `verify.status-page-wiring.test.ts`, `verify.config-registration.test.ts`, `verify.status-coverage.test.ts`) fails before edits begin, then stop and report the pre-existing failure without modifying files.
- If removing hardcoded Blackhole paths from `merge-risk.ts` affects `release.version_bump` (`at-cut` vs `per-pr`) or generic release tooling (`.releaserc*`, `release-please*`, `semantic-release*`) verdicts, then revert that change and isolate the `release-tag` path rule.
- If `consumer-release-imposition.check.ts` false-positives on `scripts/release-claims.ts` citations in `src/references/` (`phase-stop.md`, `orchestrator-dispatch.md`, `config-template.md`, `phase-loop.md`) or on its own `V-RELEASE-01` row in `blackhole-vcodes.md`, then halt and tighten the word boundaries / wording before running `bun run verify`.
- If `V-CONTENTGATE-01` fails on `consumer-release-imposition.check.ts` (section `> 68` LOC or file `> 218` LOC) or `V-BLASTRADIUS-01` fails on `check-utils.ts`, then stop and extract helpers above `checkConsumerReleaseImposition` and re-derive the `check-utils.ts` consumer count after `git add`.
- If `bun run build` modifies tracked files on its second consecutive run (non-idempotent), then abort and inspect `src/` before committing.

## Task Breakdown
- [ ] **T1. TDD Baseline Verification**: Run the relevant existing tests (`bun test scripts/lib/merge-gate/merge-risk.test.ts scripts/lib/version-bump-model.test.ts scripts/doctor.test.ts scripts/verify.status-page-wiring.test.ts scripts/verify.config-registration.test.ts scripts/verify.status-coverage.test.ts scripts/verify.retired-config-keys.test.ts scripts/verify.vcode-citation.test.ts scripts/verify.check-utils-blast-radius.test.ts scripts/verify.ground-truth.test.ts`) before making any edits. — **AC**: baseline suite passes with zero failures and pass/fail counts are quoted in completion evidence.
- [ ] **T2. Write Failing Tests (TDD Red)**: (a) In `scripts/lib/version-bump-model.test.ts`, add failing tests for `readReleaseHoldPaths` (absent `release` / `hold_paths` returns `[]`; valid string[] normalized; non-array / `null` / empty-string / non-string / invalid glob throws with `release.hold_paths:`). (b) In `scripts/lib/merge-gate/merge-risk.test.ts`, replace the 4 hardcoded blackhole `release-tag` fixtures with generic tooling (`.releaserc.json`, `release-please-config.json`, `semantic-release.config.js`), add negative assertions that `scripts/release.ts`, `scripts/release-cadence.ts`, `scripts/lib/release-cadence.ts`, `.github/releases/v1.0.0.md`, `git-create-release/SKILL.md`, and `prj-create-release/SKILL.md` are NOT `release-tag` without `holdPaths`, add positive tests for `holdPaths` (exact path, trailing `/` dir prefix, glob) under both `at-cut` and `per-pr`, and add CLI `--config` tests for valid and invalid `release.hold_paths` (exit 2 on invalid). (c) In `scripts/doctor.test.ts`, add `D-RELEASE-01` test for valid and invalid `release.hold_paths`. (d) Create `scripts/verify.consumer-release-imposition.test.ts` testing `findConsumerReleaseImpositions` (flags `bun run release`, `bun run release prepare`, `.github/releases/v1.0.0.md`, `prj-create-release`, `git-create-release`, `scripts/release.ts`, `scripts/release-cadence.ts`, `scripts/lib/release-cadence.ts`; ignores `scripts/release-claims.ts` and neutral consumer routing), fail-closed missing/empty sweep dir, and live `runChecks()` returning `V-RELEASE-01`. — **AC**: running `bun test` on the four modified/new test files fails for the expected pre-implementation reasons (`readReleaseHoldPaths` missing, hardcoded `release-tag` paths still matching, `consumer-release-imposition.check.ts` missing).
- [ ] **T3. Implement Row 1, Row 5, Row 6 (Prose Cleanups)**: (a) In `src/agents/coordinator.md`, replace `## Maintainer release routing` (removing `prj-create-release`, `bun run release prepare|validate|tag|push`, `.github/releases/vX.Y.Z.md`, and `gh release view`) with consumer-neutral `## Release routing` that routes release requests to the repository's own declared release contract, skill, or repo-local maintainer rule if present, and otherwise declines explaining that cutting or publishing a release is not Blackhole's responsibility. Leave `.github/rules/release-milestone-governance.mdc` intact. (b) In `src/references/decision-parking.md`, remove `, the release permission` from the `Allowed without asking:` list. (c) In `src/references/forge-channels.md`, update the `Create release` row to state explicitly that it is a forge capability only, never a campaign duty. — **AC**: `coordinator.md` carries consumer-neutral release routing; `decision-parking.md` omits `the release permission`; `forge-channels.md` `Create release` row notes `forge capability only, never a campaign duty`; `bun test scripts/verify.status-page-wiring.test.ts` passes.
- [ ] **T4. Implement Row 2 (`release.hold_paths` + `merge-risk` + `config-template.md`)**: (a) In `scripts/lib/version-bump-model.ts`, export `readReleaseHoldPaths(config: unknown): string[]` reusing `isObject` / `describe`, normalizing `\\` and leading `./`, validating non-empty string entries and `Bun.Glob` compilation, and throwing `Error` starting with `release.hold_paths:` on invalid input. (b) In `scripts/lib/merge-gate/merge-risk.ts`, remove the blackhole-specific regexes (`scripts/release.ts`, `scripts/release-cadence.ts`, `scripts/lib/release-cadence.ts`, `.github/releases/`, `git-create-release`, `prj-create-release`, `release.ts`) from `PATH_RULES`'s `release-tag` rule so only `/(^|\/)(\.releaserc|release-please|semantic-release)/i.test(p)` stays hardcoded; add optional `holdPaths?: readonly string[]` to `classifyMergeRisk` matching normalized changed paths via trailing-`/` prefix or `Bun.Glob`. (c) Update `scripts/merge-risk.ts` `--config` and `scripts/doctor.ts` `checkVersionBump` (`D-RELEASE-01`) to read and validate `release.hold_paths` via `readReleaseHoldPaths`. (d) Update `src/references/merge-risk.md` (`release-tag` row and `--config` note) and register `release.hold_paths` in `src/references/config-template.md` (field table + `release` row in `## Status page coverage`). — **AC**: `bun test scripts/lib/version-bump-model.test.ts scripts/lib/merge-gate/merge-risk.test.ts scripts/doctor.test.ts scripts/verify.config-registration.test.ts scripts/verify.status-coverage.test.ts scripts/verify.retired-config-keys.test.ts` all pass.
- [ ] **T5. Implement Verify Check & Allocate `V-RELEASE-01`**: (a) Create `scripts/checks/consumer-release-imposition.check.ts` scanning `src/agents/**` and `src/references/**` (`walkMdFiles`) for forbidden blackhole-specific release strings (`bun run release` excluding `-claims`, `.github/releases`, `prj-create-release` / `git-create-release`, `scripts/release.ts` / `release-cadence.ts`), failing closed on missing/empty dirs, keeping `checkConsumerReleaseImposition` `<= 68` LOC and whole file `<= 218` LOC, and emitting `{ id: 'V-RELEASE-01', ok, detail }`. (b) Add the `V-RELEASE-01` row (`BLOCK`, primary enforcement site `scripts/checks/consumer-release-imposition.check.ts`, phrased without embedding raw forbidden patterns) to `src/references/blackhole-vcodes.md`. (c) Re-derive `VCODE_TABLE_ROW_COUNT` in `scripts/lib/build/facts.ts` at implement time by running `parseVcodeTableRows` (or counting `^\| V-` lines) against the live `src/references/blackhole-vcodes.md` after adding `V-RELEASE-01` and setting it to that live count. (d) Stage (`git add`) `scripts/checks/consumer-release-imposition.check.ts`, re-derive the live `git ls-files` consumer count of `scripts/checks/check-utils.ts` across `scripts/**/*.ts`, and update the `Dependency blast-radius` header count in `scripts/checks/check-utils.ts`. — **AC**: `bun test scripts/verify.consumer-release-imposition.test.ts scripts/verify.ground-truth.test.ts scripts/verify.vcode-citation.test.ts scripts/verify.check-utils-blast-radius.test.ts scripts/verify.content-gates.test.ts` all pass; `grep -rnE "\bbun run release(?:-cadence)?\b(?!-claims)|\.github/releases\b|\b(?:prj|git)-create-release\b|(?:scripts/(?:lib/)?)?release(?:-cadence)?\.ts\b" src/agents src/references` returns zero matches (scope: `src/agents/**` and `src/references/**`; no exemptions).
- [ ] **T6. Carry Staged Artifacts, Rebuild & Verify Integrity**: Run `bun run --cwd <worktree-abs> scripts/carry-staged-artifacts.ts --manifest <main-repo-root>/.blackhole/staged/2022/manifest.json --repo-root <worktree-abs> --staging-root <main-repo-root>` to carry the durable plan into `documentation/plans/` and regenerate `documentation/INDEX.md`; run `bun run build` twice and confirm the second run leaves no `git status --porcelain` diff (idempotent across all generated dist trees per `scripts/lib/build/targets.ts`); stage/commit changes on the issue branch and run `bun run verify` and `bun test`. — **AC**: `bun run build` is idempotent on second run; `bun run verify` exits 0 with all checks green (including `V-RELEASE-01`, `V-GROUND-01/02`, `V-CITE-01..03`, `V-CONTENTGATE-01`, `V-BLASTRADIUS-01`, `V-CONFIG-02..04`, `V-BUILD-01`); `bun test` passes cleanly, with outputs quoted in completion evidence.

## Sprint Contract
All acceptance criteria for issue #2022 are satisfied when:
1. `src/agents/coordinator.md` contains consumer-neutral release routing and zero Blackhole-specific release instructions, while `.github/rules/release-milestone-governance.mdc` remains intact for Blackhole maintainers.
2. `src/references/merge-risk.md`, `scripts/lib/merge-gate/merge-risk.ts`, `scripts/merge-risk.ts`, `scripts/lib/version-bump-model.ts`, `scripts/doctor.ts`, and `src/references/config-template.md` remove hardcoded Blackhole paths from `release-tag`, preserve generic patterns + `release.version_bump`, and support validated optional `release.hold_paths` (registered and status-covered).
3. `src/references/decision-parking.md` removes `"the release permission"` and `src/references/forge-channels.md` notes `Create release` is a forge capability only, never a campaign duty.
4. `scripts/checks/consumer-release-imposition.check.ts` + `scripts/verify.consumer-release-imposition.test.ts` enforce `V-RELEASE-01` across `src/agents/**` and `src/references/**`, `blackhole-vcodes.md` + `facts.ts` (`VCODE_TABLE_ROW_COUNT`) + `check-utils.ts` (blast-radius count) are re-derived and synced, `bun run build` is idempotent across two runs, and `bun run verify` + `bun test` pass cleanly.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS (`plan-quality-gate.ts`: `ac_mapping: true`) |
| `critical_files_exist` | PASS (`plan-quality-gate.ts`: `critical_files_exist: true`) |
| `mitigation_concrete` | PASS (`plan-quality-gate.ts`: `mitigation_concrete: true`) |
| `ac_sweep_conflict` | PASS (`findSweepRetainConflicts`: `[]`) |
| `ac_sweep_scope` | PASS (`findUnscopedSweepACs`: `[]`) |
| `touch_paths_ssot_gap` | PASS (`findTouchPathSsotGaps`: `[]`) |
| `plan_over_budget` | PASS (`plan_budget`: `{files: 11, domains: 2, tasks: 6, over: []}`) |
| `ac_facts_literal_bump` | PASS (`findFactsLiteralBumps`: `[]`) |
