---
type: plan
summary: "Quick-track bugfix plan for issue #2068: isolate host-detection and usage-probe environment variables in scripts/lib/campaign-status/campaign-dashboard.test.ts"
status: archived
outcome: implemented
review_trigger: "on issue-close #2068"
created: 2026-12-08
last_updated: 2026-12-08
---

# Plan - Issue #2068

## Objective
Isolate ambient host-detection and usage-probe environment variables across all `collectStatusReport` tests in `scripts/lib/campaign-status/campaign-dashboard.test.ts` so `ANTIGRAVITY=1 bun test scripts/lib/campaign-status/campaign-dashboard.test.ts` (and runs inside any Antigravity, Claude, Cursor, GrokBot, or Unharnessed session) passes quickly with 0 failures, never spawns `agy -p /usage`, and resolves `host unknown`.

Root cause verified in source:
- `scripts/campaign-status.ts:170` (`collectStatusReport`, when `opts?.summaryOnly` is not `true`) calls `readBudgetPanel(config as Record<string, unknown>, resolveHost(campaignDir, process.env), undefined, path.join(campaignDir, USAGE_HISTORY_FILE))`.
- All 6 `collectStatusReport(copy(...), ...)` tests in `scripts/lib/campaign-status/campaign-dashboard.test.ts` (`:208`, `:226`, `:261`, `:272`, `:281`, `:291`) omit `opts.summaryOnly`, and `copy('full')` / `copy('full', 'gitea')` (`:193-203`, copied from `fixtures/campaign-status/full`) contain no `run-context.json`.
- `resolveHost(campaignDir, process.env)` (`scripts/lib/usage-source.ts:261`) returns `readRecordedHost(campaignDir) ?? detectHost(process.env)`. Without `run-context.json`, `detectHost(process.env)` (`scripts/lib/run-context.ts:90` -> `detectHostFromAdapters` at `scripts/lib/host-adapter.ts:187`) reads ambient `process.env` directly in-process.
- When `ANTIGRAVITY=1` (or `ANTIGRAVITY_CLI`, `ANTIGRAVITY_AGENT`, `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_LS_VERSION`) is set in `process.env` (and not shadowed by higher-priority `unharnessed`, `claude`, or `cursor` keys), `HOST_ADAPTERS.antigravity.detect` (`scripts/lib/host-adapter.ts:97-99`, priority 30) matches, routing `usageSourceFor` (`scripts/lib/usage-source.ts:208`) to `antigravityProvider(defaultAgyUsageRunner)` -> `runAgyUsage(process.env, spawnSync)` (`scripts/lib/agy-usage.ts:179-197`), which reads `AGY_BIN` (`:167-168`) and spawns `agy -p /usage --output-format json` with a 60s timeout across all 6 tests. Likewise, ambient `CLAUDECODE` / `CLAUDE_*` / `CURSOR_*` / `GROKBOT*` / `UNHARNESSED_*` keys leak host identity or Claude rate-limit cache reads (`scripts/lib/rate-limit-cache.ts:31-38`) into `report.budget`.

Pareto: `Gain 6 × (11 - Effort 2) = 54` (>= 30).

## Touch-Paths
- `scripts/lib/campaign-status/campaign-dashboard.test.ts`

## Documentation Impact
None — test-only hermeticity fix (staged durable plan carried into `documentation/plans/` and `documentation/INDEX.md` regenerated at Step 4 via `scripts/carry-staged-artifacts.ts`).

## Reuse Check
- **Why `scripts/campaign-status.test.ts` is left untouched**: `scripts/campaign-status.test.ts` is currently modified by open, unmerged PR #2067 (issue #2065, awaiting owner merge). Editing `scripts/campaign-status.test.ts` or extracting a shared helper into/from it in `#2068` would create a merge conflict between PR #2068 and PR #2067. Keeping `#2068` strictly scoped to `scripts/lib/campaign-status/campaign-dashboard.test.ts` eliminates cross-PR merge conflicts while keeping a single local `HOST_ENV_PATTERN` + `beforeEach`/`afterEach` helper inside that file.
- **Why an in-process hook is required here instead of child-process `env`**: `scripts/campaign-status.test.ts` exercises CLI subprocesses (`Bun.spawnSync`), whereas `scripts/lib/campaign-status/campaign-dashboard.test.ts` invokes `collectStatusReport` in-process, reading `process.env` directly (`scripts/campaign-status.ts:170`). `scripts/lib/test-fixtures.ts` has no host-env isolation helper on `main`, and introducing a new shared file solely for one test file would be premature (`V-KISS-01`).

## Bugfix Gate
- **Root-Cause Verification gate (`V-FIX-01`, BLOCK)**: Because `task_type: bugfix` is set, produce a Root-Cause Decision Record (`Root cause identified` / `Alternatives considered` / `Why this fix`) before the first edit, append it as a `decision_records[]` entry with `kind: "root-cause"`, and include it under `## Root-Cause Decision Record` in the PR body (validated with `scripts/check-pr-body.ts --body-file <body file> --plan <repo_root>/.blackhole/plans/issue-2068.md`).
- **Escalation triggers**: Halt and return `status: blocked` (`escalation_trigger: "failed_attempts"`) after 2 distinct failed fix attempts, or (`escalation_trigger: "touch_paths_overrun"`) if 3+ files beyond `Touch-Paths` are needed.

## Task Steps
1. **TDD Baseline & Root-Cause Verification (`V-FIX-01`)**:
   - Inspect `scripts/lib/campaign-status/campaign-dashboard.test.ts` (`:1-296`), `scripts/campaign-status.ts:122-178`, `scripts/lib/host-adapter.ts:51-188`, `scripts/lib/agy-usage.ts:167-211`, and `scripts/lib/usage-source.ts:200-261`.
   - Produce the Root-Cause Decision Record (`Root cause identified` / `Alternatives considered` / `Why this fix`).
   - Run baseline `bun test scripts/lib/campaign-status/campaign-dashboard.test.ts` and observe behavior under `ANTIGRAVITY=1 AGY_BIN=/nonexistent/agy`.
   - **AC**: Baseline test counts and `ANTIGRAVITY=1` reproduction observed before any edit; Root-Cause Decision Record written before first edit.
2. **Write Failing Regression Test (`V-TEST-01/02`, `V-TEST-11`)**:
   - Define `const HOST_ENV_PATTERN = /^(?:ANTIGRAVITY|AGY|CLAUDECODE|CLAUDE|CURSOR|GROKBOT|UNHARNESSED)(?:_|$)/;` in `scripts/lib/campaign-status/campaign-dashboard.test.ts` covering every host-detection, surface-detection, usage-probe, and peer/plugin env key across `scripts/lib/host-adapter.ts`, `scripts/lib/agy-usage.ts`, `scripts/lib/rate-limit-cache.ts`, `scripts/peer-campaigns.ts`, and `scripts/unharnessed-worker.ts`.
   - Inside `describe('collectStatusReport — the forge path', ...)` (`campaign-dashboard.test.ts:186-211`), add `agyCalls` checking `(spy?.mock.calls ?? []).filter((c) => c[0] === 'agy' || String(c[0]).endsWith('/agy') || (Array.isArray(c[1]) && c[1][0] === '-p' && c[1][1] === '/usage'))` and strengthen `test('--no-gh makes no forge call at all', ...)` to assert `expect(agyCalls()).toHaveLength(0)`, `expect(report.budget.probed).toBe(false)`, and `expect(report.budget.reason).toMatch(/^host unknown:/)` (preserving `ghCalls()` rather than total `spy.mock.calls` length because `resolveForgeForRepo` -> `readOriginUrl` at `scripts/campaign-status.ts:139` invokes `git`).
   - Add a regression test outside `describe('collectStatusReport — the forge path', ...)` (so `beforeEach` does not mask the simulated parent env and `-t` targeting prevents recursion) that clones `process.env`, deletes any pre-existing `HOST_ENV_PATTERN` keys (so an outer Claude/Cursor/Unharnessed session cannot shadow Antigravity's lower `detectPriority: 30`), injects `ANTIGRAVITY: '1'`, `ANTIGRAVITY_AGENT: '1'`, `AGY_BIN: '/nonexistent/agy'`, spawns `[process.execPath, 'test', import.meta.path, '-t', '--no-gh makes no forge call at all']` (`cwd: path.resolve(import.meta.dir, '../../..')`), and asserts `exitCode === 0` (plus a sibling child assertion with `CLAUDECODE: '1'`, `CLAUDE_CONFIG_DIR: '/nonexistent/claude'`, `CURSOR_TRACE_ID: 'trace'`, `GROKBOT: '1'`, `UNHARNESSED_KERNEL_OWNER_PID: '1'`).
   - Run `bun test scripts/lib/campaign-status/campaign-dashboard.test.ts -t "<regression test name>"` BEFORE adding the `beforeEach`/`afterEach` fix and confirm it fails (`V-TEST-11`: `report.budget.reason` reports `antigravity:` / `unharnessed:` and `/nonexistent/agy` is spawned).
   - **AC**: Regression test fails as expected before the `beforeEach`/`afterEach` fix (`V-TEST-11`).
3. **Add `beforeEach`/`afterEach` Host-Env Isolation (`V-DRY-01`, `V-KISS-01`)**:
   - Import `beforeEach` from `'bun:test'` in `scripts/lib/campaign-status/campaign-dashboard.test.ts:1`.
   - Inside `describe('collectStatusReport — the forge path', ...)`:
     - In `beforeEach`: snapshot all existing `process.env` keys matching `HOST_ENV_PATTERN` into a `Map<string, string | undefined>`, then `delete process.env[key]` for each matching key so all 6 `collectStatusReport(copy(...), ...)` tests (`:208`, `:226`, `:261`, `:272`, `:281`, `:291`) resolve `host === 'unknown'` and `UNKNOWN_HOST_USAGE` (`scripts/lib/host-adapter.ts:52-56`) without calling `agy` or reading `~/.claude`.
     - In `afterEach`: call `spy?.mockRestore(); spy = undefined;`, delete any `HOST_ENV_PATTERN` keys added during the test, and restore all snapshotted keys back onto `process.env`.
   - Leave `scripts/campaign-status.test.ts` untouched (open PR #2067 overlap constraint).
   - **AC**: Regression test and all tests in `scripts/lib/campaign-status/campaign-dashboard.test.ts` pass with 0 `agy` spawns and `host unknown`; `scripts/campaign-status.test.ts` is untouched.
4. **Carry Staged Artifacts & Verify**:
   - Carry the staged durable plan via `bun run scripts/carry-staged-artifacts.ts` (promotes `.blackhole/staged/2068/plan-fix-tests-isolate-antigravity-and-host-usage-env-in-campaign-dashboard-test-ts.md` into `documentation/plans/plan-fix-tests-isolate-antigravity-and-host-usage-env-in-campaign-dashboard-test-ts.md` with `status: archived`, `outcome: implemented`, and regenerates `documentation/INDEX.md`).
   - Run verification commands serially under `.blackhole/config.json` `resource_policy.testlock_carveout` (`MemAvailable >= 2000MB`):
     - `ANTIGRAVITY=1 AGY_BIN=/nonexistent/agy bun test scripts/lib/campaign-status/campaign-dashboard.test.ts`
     - `ANTIGRAVITY=1 bun test scripts/lib/campaign-status/campaign-dashboard.test.ts`
     - `bun test scripts/lib/campaign-status/campaign-dashboard.test.ts`
     - `bun test`
     - `bun run verify`
   - Verify the PR body passes `scripts/check-pr-body.ts` with `## Root-Cause Decision Record` (`V-FIX-01`).
   - **AC**: All verification suites (`ANTIGRAVITY=1 bun test ...`, `bun test`, `bun run verify`), staged-plan carry, and `check-pr-body.ts` pass cleanly.
