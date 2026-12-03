---
type: plan
summary: "scripts/gh-budget.ts reads gh api rate_limit and prints an ok / back-off / stop / unavailable verdict with configurable thresholds and consumer gh-budget.sh precedence"
status: archived
outcome: implemented
review_trigger: "on file change"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1870

## Objective
Add `scripts/gh-budget.ts` (+ `scripts/lib/gh-budget.ts`): read the free `gh api rate_limit` call (REST `resources.core`), compute remaining/limit, print a JSON verdict `ok` (>= 30%), `back-off` (< 30%), `stop` (< 10%) with the `reset` epoch. A consumer-shipped `scripts/gh-budget.sh` takes precedence when present. Any gh error or unreadable output is `unavailable`, never `ok` and never data. Thresholds configurable, registered in `config-template.md`. Pareto: Gain 7, Effort 3, Priority 56 (>= 30).

## Touch-Paths
- `scripts/gh-budget.ts`
- `scripts/lib/gh-budget.ts`
- `scripts/gh-budget.test.ts`
- `src/references/config-template.md`
- `scripts/checks/argv-flags-adoption.check.ts` (add `scripts/gh-budget.ts` to its closed allowlist; V-ARGV-01 permanent guard)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/config-template.md` (new config rows, the only doc; generated copies follow from the build). No ADR, no new `documentation/` file beyond the staged plan.

## Task Steps
1. `scripts/lib/gh-budget.ts` (pure, no process.exit): `DEFAULT_GH_BUDGET = { backOffPct: 30, stopPct: 10 }`; `resolveGhBudgetThresholds(config)` reading `resource_policy.gh_budget.{back_off_pct,stop_pct}` exactly like `resolvePaceGateThresholds` (`scripts/lib/pace-gate.ts:155`): absent => defaults, wrong type throws naming the key path, and `stop_pct` must be `< back_off_pct` and within (0,100]; `parseRateLimit(stdout)` => `{limit, remaining, reset}` from `resources.core` or `null` on invalid JSON / missing or non-numeric fields / `limit <= 0`; `evaluateGhBudget(rate, thresholds)` => `{verdict, remaining, limit, pct, reset, source}` where pct = remaining/limit*100 and `stop` when pct < stopPct, `back-off` when pct < backOffPct, else `ok` (30% exactly is `ok`, 10% exactly is `back-off`); null rate => `{verdict:'unavailable', reason, reset: null}`.
2. `scripts/gh-budget.ts` CLI: `parseFlags` from `./lib/argv-flags.ts` (V-ARGV-01), flags `[--config <path>] [--repo-root <path>]`; resolve config like `scripts/pace-gate.ts` (default `.blackhole/config.json`, malformed => stderr + exit 2). If `<repo-root>/scripts/gh-budget.sh` exists (default repo-root = cwd), run it via `spawnSync('bash', [path])`, parse its stdout JSON with the same validator (must carry a known `verdict` string; otherwise `unavailable`), set `source: "consumer"`; else run `gh api rate_limit` via `spawnSync('gh', ['api','rate_limit'])`, `source: "gh"`. Non-zero exit, spawn error, or unparseable output => `unavailable` with reason. Always print one JSON line on stdout; exit 0 on any verdict, 2 on bad usage/config (same contract as pace-gate). Doc references to it use the source path `bun run scripts/gh-budget.ts` (V-INVOKE-01), never a package.json alias.
3. `scripts/gh-budget.test.ts` (bun:test, no network, stub `gh` as an executable shell script in a temp dir placed first on `PATH`): ok at 100% and exactly 30%; back-off just below 30% and exactly 10%; stop just below 10% and at 0 remaining; `unavailable` on gh non-zero exit, on invalid JSON, on missing `resources.core`, on `limit: 0`; `reset` echoed; consumer `scripts/gh-budget.sh` in a temp repo-root wins over the `gh` stub (stub made to fail to prove it is not called); consumer script emitting garbage => `unavailable`; configured thresholds change boundaries; wrong-typed threshold => exit 2.
4. `src/references/config-template.md`: add rows `resource_policy.gh_budget` (with the `**Resolution**` sentence: absent block or key => defaults 30 / 10; wrong type throws with the key path; `gh` error or unreadable output => `unavailable`, never `ok`; consumer `scripts/gh-budget.sh` takes precedence), `resource_policy.gh_budget.back_off_pct` (default `30`) and `resource_policy.gh_budget.stop_pct` (default `10`), placed after the `resource_policy.pace.*` rows. Do not restate another gate's Resolution clause (V-GATE-02).
5. Add `'scripts/gh-budget.ts'` to the allowlist in `scripts/checks/argv-flags-adoption.check.ts` (alphabetical) and update its count wording if the header/test pins the number.
6. Run `bun run build` to regenerate dist trees (commit the generated output). Do not run the test suite locally; CI verifies.

## Acceptance Criteria
- **AC**: `scripts/gh-budget.test.ts` covers ok / back-off / stop at the 30% and 10% boundaries, `unavailable` on error, and consumer-script precedence, using a stubbed `gh`; CI `bun test scripts/gh-budget.test.ts` green.
- **AC**: `resource_policy.gh_budget`, `.back_off_pct`, `.stop_pct` rows exist in `src/references/config-template.md` with a `**Resolution**` sentence; CI `config-registration` and `gate-resolution-citation` checks pass.
- **AC**: `scripts/gh-budget.ts` imports and calls `parseFlags` from `scripts/lib/argv-flags.ts`; V-ARGV-01 check passes with the file in its allowlist; any prose invocation is `bun run scripts/gh-budget.ts` (V-INVOKE-01 check passes).
- **AC**: dist trees regenerate with no diff after `bun run build` (CI build-drift check green).

## Codebase Conventions
- Script + lib split with thin CLI, pure lib: `scripts/pace-gate.ts` / `scripts/lib/pace-gate.ts`; threshold resolver `resolvePaceGateThresholds` (`scripts/lib/pace-gate.ts:155`) is the pattern to mirror (V-INT-02: reuse `readJsonFile` from `scripts/lib/fs.ts`).
- Exit contract: 0 on any verdict, 2 on bad usage/config; stderr for diagnostics, one JSON line on stdout.
- Subprocess in tests via `spawnSync('bun', ['run', script, ...], { env: { PATH } })` as in `scripts/usage-probe.test.ts:313`.
- The verdict is read-only and stateless: no new queue/ledger/state file, no orchestrator wiring in this issue (consumers are other children of #1846).
