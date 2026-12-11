---
type: plan
summary: "Quick-track bugfix plan for issue #2065: isolate host-detection and usage-probe environment variables in scripts/campaign-status.test.ts subprocess helpers"
status: archived
outcome: implemented
review_trigger: "on issue-close #2065"
created: 2026-12-08
last_updated: 2026-12-08
---

# Plan - Issue #2065

## Objective
Isolate ambient host-detection, surface-detection, usage-probe, and peer/plugin environment variables across all subprocess helpers and `spawnSync` calls in `scripts/campaign-status.test.ts` so `ANTIGRAVITY=1 bun test scripts/campaign-status.test.ts` (and runs inside any Antigravity, Claude, Cursor, GrokBot, or Unharnessed session) passes with 0 failures and never shells out to `agy -p /usage` or reads ambient host caches.

Root cause verified in source:
- `scripts/campaign-status.ts:413, 418` (`printLaunchSummary`) and `scripts/campaign-status.ts:170` (`collectStatusReport` when `!summaryOnly`, used by `--data` and `--db-batch`) call `resolveHost(campaignDir, process.env)` (`scripts/lib/usage-source.ts:261`).
- Fixture `fixtures/campaign-status/full` (`FULL`) and `tempCampaign({})` contain no `run-context.json`, so `resolveHost` falls back to `detectHost(process.env)` (`scripts/lib/host-adapter.ts:187`).
- When `ANTIGRAVITY=1` (or `ANTIGRAVITY_CLI`, `ANTIGRAVITY_AGENT`, `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_LS_VERSION`) is inherited from `process.env`, `HOST_ADAPTERS.antigravity.detect` (`scripts/lib/host-adapter.ts:97-99`) matches, routing `usageSourceFor` (`scripts/lib/usage-source.ts:208`) to `antigravityProvider` -> `runAgyUsage` (`scripts/lib/agy-usage.ts:179-197`), which invokes `agy -p /usage --output-format json` with a 60s timeout against a temp `HOME`.
- In `scripts/campaign-status.test.ts`, `HERMETIC` (`:850`, `:1195`), `summary` (`:851-858`), `homeWithRow` (`:860-869`), `summaryWithEnv` (`:870-871`), and `status` (`:1196-1197`) spread `process.env` without stripping host/usage env vars; additionally, the `--data` (`:1047`) and `--db-batch` (`:1063`, `:1078`) `Bun.spawnSync` calls omit `env` entirely and also invoke `collectStatusReport` without `summaryOnly`. (Note: `scripts/campaign-status.test.ts` has no `--html` subprocess helper; `--data`, `--db-batch`, and `status` are its non-`--summary` CLI subprocess calls.)

Pareto: `Gain 6 × (11 - Effort 2) = 54` (>= 30).

## Touch-Paths
- `scripts/campaign-status.test.ts`

## Documentation Impact
None — test-only hermeticity fix

## Task Steps
1. **TDD Baseline & Root-Cause Reproduction (`V-FIX-01`)**:
   - Inspect `scripts/campaign-status.test.ts` (`:761-871`, `:1044-1240`) and confirm `bun test scripts/campaign-status.test.ts` baseline behavior vs failure/timeout when `ANTIGRAVITY=1` (or `ANTIGRAVITY_AGENT=1` + `AGY_BIN` sentinel) is set in the environment.
2. **Write Failing Regression Test (`V-TEST-01/02`, `V-TEST-11`)**:
   - Add a regression test in `scripts/campaign-status.test.ts` that temporarily sets ambient host/usage env vars on `process.env` (e.g. `ANTIGRAVITY='1'`, `ANTIGRAVITY_AGENT='1'`, `AGY_BIN='/nonexistent/agy'`, `CLAUDECODE='1'`, `CLAUDE_CONFIG_DIR='/nonexistent/claude'`, `CURSOR_TRACE_ID='trace'`, `GROKBOT='1'`, `UNHARNESSED_KERNEL_OWNER_PID='1'`) inside `try/finally` and asserts that `summary('--campaign-dir', FULL, '--json')`, `summaryWithEnv(homeWithRow('999.0.0'), '--campaign-dir', FULL, '--json')`, and `status('--summary', '--no-gh', '--campaign-dir', FULL, '--json')` all exit `0` quickly with `budget` reporting `'host unknown'` (not shelling out to `agy` or reading `~/.claude`).
   - Run `bun test scripts/campaign-status.test.ts -t "<test name>"` to confirm it fails before the fix (`V-TEST-11`).
3. **Add Shared `hermeticEnv` Helper & Isolate All Subprocess Callers (`V-DRY-01`, `V-KISS-01`)**:
   - Define one module-level `hermeticEnv(overrides: Record<string, string> = {}): Record<string, string>` helper in `scripts/campaign-status.test.ts` that clones `process.env`, deletes all host/surface/usage/peer/plugin env vars verified in `scripts/lib/host-adapter.ts`, `scripts/lib/agy-usage.ts`, `scripts/lib/rate-limit-cache.ts`, `scripts/peer-campaigns.ts`, and `scripts/unharnessed-worker.ts`:
     - Exact keys: `ANTIGRAVITY`, `ANTIGRAVITY_CLI`, `ANTIGRAVITY_AGENT`, `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_LS_VERSION`, `AGY_BIN`, `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_PROJECTS_SESSION`, `CLAUDE_CODE_REMOTE`, `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_PID`, `CURSOR_AGENT`, `CURSOR_TRACE_ID`, `GROKBOT`, `GROKBOT_AGENT`, `UNHARNESSED_KERNEL_OWNER_PID`, `UNHARNESSED_CODING_AGENT_DIR`, `UNHARNESSED_BIN`
     - Plus prefix strip matching `/^(?:ANTIGRAVITY|AGY|CLAUDE|CURSOR|GROKBOT|UNHARNESSED)(?:_|$)/` so runtime session markers (e.g. `ANTIGRAVITY_TRAJECTORY_ID`, `ANTIGRAVITY_AGENTAPI_EXE`, `CLAUDE_AGENT_SDK_VERSION`) are also cleared.
     - Sets `GIT_CEILING_DIRECTORIES: root`, then spreads `overrides`.
   - Replace both duplicate `HERMETIC` constants (`:850`, `:1195`) and update:
     - `summary` (`:851-858`) -> `env: hermeticEnv()`
     - `homeWithRow` (`:860-869`) -> return `{ HOME: home }` (never spread raw `process.env`)
     - `summaryWithEnv` (`:870-871`) -> `env: hermeticEnv(env)`
     - `status` (`:1196-1197`) -> `env: hermeticEnv()`
     - Remaining `Bun.spawnSync` / `childProcess.spawnSync` calls in `scripts/campaign-status.test.ts` (`:762` `--stale-check`, `:812` & `:833` `main()`, `:1047` `--data`, `:1063` & `:1078` `--db-batch`, `:1102` `usage-budget.ts`, `:1137` `usage-caps`, `:1233` `target`) -> pass `env: hermeticEnv()`.
   - When `host` resolves to `'unknown'`, `usageSourceFor` uses `UNKNOWN_HOST_USAGE` (`scripts/lib/host-adapter.ts:52-56`), avoiding `agy` subprocesses and `~/.claude` cache reads.
4. **Carry Staged Artifacts & Verify**:
   - Carry staged durable plan via `scripts/carry-staged-artifacts.ts` (promotes into `documentation/plans/` with `status: archived`, `outcome: implemented`, and regenerates `documentation/INDEX.md`).
   - Run `ANTIGRAVITY=1 bun test scripts/campaign-status.test.ts`, `bun test scripts/campaign-status.test.ts`, `bun test`, and `bun run verify`; confirm 0 failures and no timeout.
   - Include the Root-Cause Decision Record in the PR body (`V-FIX-01`).
