---
type: plan
summary: "Ship the mercure review watermark in the plugin, warn at every campaign start, show a status-page row, and file one deduplicated upstream issue per mercure minor (option B)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1406"
created: 2026-11-30
last_updated: 2026-11-30
---
# Plan: ship the mercure review watermark, warn at every campaign start, file one upstream issue (option B)

## Objective
Owner decision 2026-11-29 (`/blackhole decide`, issue comment): "Concept approved (B + upstream issue): mercure watermark shipped in the plugin, launch warning and status-page row, one deduplicated upstream issue on drift." Design: `.blackhole/designs/issue-1406.md` option B. This plan replaces the earlier quick plan (repo-local `V-MPARITY-03` plus doctor `D-MERCURE-01`), which the design drops because it runs only in the blackhole checkout (`documentation/` and `scripts/checks/` never ship) and is never restated at launch.

Behavior, all advisory, exit codes unchanged, a missing mercure is a silent skip (ADR-013 zero runtime mercure dependency):
1. The installed plugin carries the one fact "which mercure I was reviewed against" (`scripts/lib/mercure-compat.ts`). `prj-mercure-sync` bumps it; the `last_reviewed_mercure_version` frontmatter field in `documentation/audits/mercure-sync.md` is retired and replaced by a citation of the constant.
2. `scripts/run-context.ts` (runs at every campaign start in every repo; the launch gate restates its `warn:` lines verbatim) reads the installed mercure version and prints one `warn:` line when its `major.minor` is newer than the reviewed one. `run-context.json` gains `companions.mercure: {installed, reviewed, unreviewed}`; the status page run panel shows that row.
3. Owner's "plus an upstream issue": when `unreviewed` is true, the launch gate runs `scripts/mercure-drift-issue.ts`, which upserts ONE issue on the blackhole plugin repo, deduplicated by title per mercure `major.minor`.
4. Contract half (`schema_version`, #1402's `resolveDocContract`) is NOT built here: #1402 has not landed on main (no `scripts/lib/doc-contract.ts`). Wiring is a follow-up recorded in the ADR; the compat record is keyed by companion name so it is data, not a rewrite.

## Upstream issue this feature files (listed per the owner's approval)
Filed on `CorentinLumineau/blackhole` by `scripts/mercure-drift-issue.ts`, never by hand, at most one per mercure `major.minor`:
- Title: `[Upstream] mercure <major.minor> is newer than the reviewed 9.x, run prj-mercure-sync`
- Dedup key: the prefix `[Upstream] mercure <major.minor> ` matched against issues in state `all` (a closed one still blocks re-filing).
- Body (no consumer repo name, path or user data): installed version, reviewed version and date, host, the sentence "framework changes may surface as `V-INT-01` ambiguous fallbacks", and the fix "run `prj-mercure-sync` in the blackhole repo". Carries a `Pareto:` line from `scripts/pareto-file.ts` (gain 4, effort 3).
- Forge failure, no auth, or no write access: print one line and exit 0 (never blocks a launch).
- The mercure-side half (`schema_version` on the shared contract, G-04) is already filed on the mercure repo per the issue body; nothing to file there.

## Touch-Paths
- `scripts/lib/mercure-compat.ts` (new: `REVIEWED_MERCURE`, `{version, reviewed_at}`) and `scripts/lib/mercure-drift.ts` (new: pure `mercureDrift(reviewed, installed)` and `readInstalledMercure`) with `scripts/lib/mercure-drift.test.ts` (new)
- `scripts/lib/plugin-drift.ts` and `scripts/plugin-drift.test.ts` (generalise the hardcoded `PLUGIN_MARKETPLACE` through an optional marketplace and plugin-name parameter; default behavior identical)
- `scripts/run-context.ts` and `scripts/run-context.test.ts` (warn line, `companions.mercure` in the record)
- `scripts/mercure-drift-issue.ts` (new) and `scripts/mercure-drift-issue.test.ts` (new)
- `scripts/lib/campaign-status/run-state.ts` and `scripts/lib/campaign-status/run-state.test.ts` (run panel row); the dashboard template only if the row needs markup (implementer reads `dashboard-template.test.ts` and `status-coverage.check.ts` first)
- `src/references/run-context.md` (paragraph beside "Plugin version"), `src/references/launch-gate.md` (step 2: restate the warn line, run the upstream filer)
- `.claude/skills/prj-mercure-sync/SKILL.md` (steps 1 and 10: read and bump the constant)
- `documentation/audits/mercure-sync.md` (retire `last_reviewed_mercure_version`, cite `mercure-compat.ts`)
- `documentation/reference/product-principles.md` (new ruling, bump `rulings_revision`)
- ADR staged at `.blackhole/staged/1406/ADR-073-mercure-compatibility-watermark-ships-in-the-plugin.md`, carried to `documentation/decisions/` plus its `documentation/decisions/INDEX.md` row; take the next free ADR number at implement time (067, 070, 072 are claimed by other plans, 066 is on main)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerate with `bun run build`; no hand edits)

No owner-gated paths: this repo has no `contributor-contract.json`; no workflow, secret or gate-code path is touched. No new V-code and no `VCODE_TABLE_ROW_COUNT` change.

## Documentation Impact
`src/references/run-context.md`, `src/references/launch-gate.md`, `documentation/audits/mercure-sync.md`, `documentation/reference/product-principles.md`, the new ADR and its index row. Search-before-write considered: no existing doc covers where mercure compatibility is recorded (`mercure-sync.md` only holds the retired field). `README.md` only if it lists run-context warn lines (implementer greps, edits only then).

## Critical Files
- `scripts/run-context.ts`
- `scripts/lib/plugin-drift.ts`
- `scripts/lib/forge-adapter/index.ts`
- `src/references/launch-gate.md`
- `documentation/reference/product-principles.md`

## Codebase Conventions
- Reuse, do not write a second reader (`V-INT-02`): `readInstalledPluginRows`, `parseVersion`, `compareVersions`, `listCachedVersions`, `readPluginVersion` in `plugin-drift.ts`. Mercure on Claude: `installed_plugins.json` key `mercure@mercure` and `~/.claude/plugins/cache/mercure/mercure/<ver>`; Cursor: `~/.cursor/plugins/local/mercure` read through `readPluginVersion` (path per `scripts/cloud-agent-plugins.sh`). An unreadable or missing source yields `installed: null`.
- Drift rule: `unreviewed` only when installed `major.minor` is strictly newer than reviewed. Patch-only, equal, older, unparsable and `null` are all not unreviewed.
- Advisory idiom: `run-context.ts` prints `  warn: <line>` and never changes its exit code; the record is written through the existing `.tmp` plus rename.
- Forge writes go through `createForgeAdapter` (`scripts/lib/forge-adapter/index.ts`), never a raw `gh` spawn; dedup by title prefix over `issueList({state: 'all'})`; labels omitted (they may not exist on the plugin repo). The plugin repo comes from `REPO_URL` in `scripts/project-identity.ts` (derive `owner/name`, no second literal).
- Playbook prose invokes scripts by source path `bun run scripts/<file>.ts` (`V-INVOKE-01`), never a `package.json` alias.
- Comment Discipline: rationale once at the definition (`mercure-compat.ts`), no issue numbers in source comments.
- Tests: `bun:test`, temp dirs, injected `readFile`/`listDir`, as in `scripts/plugin-drift.test.ts`.

## Database/API Schema Changes
`run-context.json` gains an additive object `companions.mercure: {installed: string|null, reviewed: string, unreviewed: boolean}`. Existing keys (`context`, `route`, `usage`, `keep_awake`, `plugin`) are unchanged; readers go through `readJsonOrNull` and ignore unknown keys. `REVIEWED_MERCURE` is `{version: string, reviewed_at: string}`; initial value `9.16.1` (the truth today), so the first run after merge warns for mercure 9.18.0, which is the point.

## Execution Strategy & Stop Conditions
Order: tests first, then helpers, then `run-context.ts`, then the filer, then prose, then build.
- If widening `plugin-drift.ts` changes the outcome of any existing `scripts/plugin-drift.test.ts` case, then stop and revert the signature change; add a separate reader instead.
- If `bun run scripts/mercure-drift-issue.ts` can exit non-zero on a forge or auth failure in any test, then abort and fix before continuing; the filer must always exit 0.
- If `bun run verify` fails on `status-coverage` or `dashboard-template` after the run-panel row, then halt the row and keep the warn line plus record only; report the row as deferred.
- If a second `bun run build` leaves a diff, then stop and report which generated tree differs.
- If another open PR touches `scripts/run-context.ts` or `src/references/launch-gate.md` (`V-STACK-02`), then stack on it instead of rebasing over it.

## Task Breakdown
- [ ] **TDD Baseline Verification**: before editing, run `with-test-lock bun test scripts/plugin-drift.test.ts scripts/run-context.test.ts` after the host-protection check (MemAvailable at least 2500 MB, load ratio at most 2.0). — **AC**: pass counts for both files quoted in the completion evidence.
- [ ] **T1 failing tests, drift helpers** (`scripts/lib/mercure-drift.test.ts`): `9.18.0` vs reviewed `9.16.1` is unreviewed; `9.16.9` vs `9.16.1` is not; equal, installed older, `null`, `garbage` are not; `readInstalledMercure` takes the newest of installed row, cache dir and Cursor local plugin, and returns `null` when all are absent or unreadable. — **AC**: `bun test scripts/lib/mercure-drift.test.ts` fails before T2 (module missing) and passes after.
- [ ] **T2 implement helpers**: add `scripts/lib/mercure-compat.ts` and `scripts/lib/mercure-drift.ts`; add optional `{marketplace, pluginName}` parameters in `plugin-drift.ts` with the current values as defaults. — **AC**: `bun test scripts/plugin-drift.test.ts` passes with no existing assertion edited; `bun run typecheck` exits 0.
- [ ] **T3 run-context**: tests then code in `run-context.ts`: warn line names both versions, the effect (`V-INT-01` ambiguous fallbacks) and the fix (`prj-mercure-sync` in the blackhole repo); record carries `companions.mercure`; no mercure installed prints nothing and records `installed: null`. — **AC**: `bun test scripts/run-context.test.ts` includes cases drifted, patch-only, absent and unreadable, each asserting exit code 0.
- [ ] **T4 upstream filer**: tests then `scripts/mercure-drift-issue.ts` with an injected fake adapter: creates one issue when none matches; no-op when an open or closed issue carries the same prefix; an adapter throw prints one line and exits 0; the body contains no consumer repo name (asserted against a sentinel string); not unreviewed means no adapter call. — **AC**: `bun test scripts/mercure-drift-issue.test.ts` passes, including a test asserting `issueCreate` is called 0 times for the dedup and not-unreviewed cases.
- [ ] **T5 status page row**: `run-state.ts` exposes the mercure row from `run-context.json` `companions`; an absent record shows nothing. — **AC**: `bun test scripts/lib/campaign-status/run-state.test.ts scripts/lib/campaign-status/dashboard-template.test.ts` passes with a case each for drifted and absent.
- [ ] **T6 prose**: `run-context.md` paragraph, `launch-gate.md` step 2 (restate the line verbatim, then run `bun run scripts/mercure-drift-issue.ts --campaign-dir .blackhole` when `unreviewed`), `prj-mercure-sync/SKILL.md` steps 1 and 10, `mercure-sync.md` field retirement, the ruling in `product-principles.md` with `rulings_revision` incremented. — **AC**: `grep -c "last_reviewed_mercure_version" documentation/audits/mercure-sync.md .claude/skills/prj-mercure-sync/SKILL.md` returns 0 for both files; `grep -c "mercure-drift-issue" src/references/launch-gate.md` returns 1.
- [ ] **T7 ADR carry**: the staged ADR reaches `documentation/decisions/` with the next free number and an `INDEX.md` row; it records that the contract half waits on #1402. — **AC**: `bun run verify` exits 0 (V-ADR-01..05 and V-DOCHEALTH pass), output quoted.
- [ ] **Verify Integrity**: `bun run build` twice, then `bun run verify`, each through `with-test-lock`. — **AC**: the second build leaves `git status --short` identical to the first; it lists only Touch-Paths plus generated trees; verify exit 0 quoted.

Do not bump `VCODE_TABLE_ROW_COUNT` or any `facts.ts` literal: no V-code is added.

## Sprint Contract
Done when a drifted mercure shows one restated launch warning plus a status-page row in any repo, one upstream issue exists per mercure minor, an absent mercure is silent, no exit code changed, and CI is green on the pushed head. Local runs are scoped test files only; CI runs the full suite.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |
