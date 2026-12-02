---
type: plan
summary: "Fix pace-gate catchup defects: burn-ASAP bypass of compartments, non-Claude baseline path, wake_at on STOP-NEW (issue #1775)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1775"
created: 2026-12-02
last_updated: 2026-12-02
---
# Plan - Issue #1775

## Objective
Fix three pace-gate defects seen in unattended `catchup --lane antigravity --host antigravity` runs (issue has no comments; the body is the spec):
1. A burn-ASAP catchup (`usage_budget.weekly.target_at_reset: null`) must not be stopped by the per-day / per-5h-session compartments in `scripts/lib/pace-gate.ts` `compartmentBreaches`, while `usage-budget.ts --floor` says GO. Add an explicit `--burn-asap` flag to `scripts/pace-gate.ts` (catchup passes it); compartments are skipped only when the flag is set AND `usage_budget.weekly.target_at_reset` is null. Default (non-catchup) behaviour is unchanged. The `stop_pct` window stop still applies.
2. On `--host cursor|antigravity` the baseline file defaults to `pace-baseline.json` beside the config (`.blackhole/`), not beside the Claude cache path (`~/.claude/cache/`). Claude host and an explicit `resource_policy.pace.baseline_path` keep today's behaviour.
3. `STOP-NEW` carries a `wake_at` (epoch s) so an unattended supervisor sleeps instead of relaunching: the latest time at which every stopping cause clears (window `resets_at` for a `stop_pct` breach, next day boundary for the day compartment, five-hour `resets_at` for the session compartment). `null` for all other verdicts. Orchestrator prose treats a `STOP-NEW` with `wake_at` as drain-and-wake (`phase-stop.md` § Usage stop).

## Touch-Paths
- `scripts/pace-gate.ts`
- `scripts/lib/pace-gate.ts`
- `scripts/lib/pace-gate.test.ts`
- `src/references/orchestrator-runtime.md`
- `src/references/phase-catchup.md`
- `src/references/config-template.md`

plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/config-template.md` (`resource_policy.pace.baseline_path` default per host; `--burn-asap` bypass note), `src/references/orchestrator-runtime.md` (STOP-NEW wake_at drain-and-wake), `src/references/phase-catchup.md` (step 4 passes `--burn-asap` to the sibling pace gate; replaces "pace-gate.ts is unchanged"). No new `documentation/` file. No owner-gated paths: no `contributor-contract.json` exists in the checkout.

## Task Steps
1. **Tests first** (`scripts/lib/pace-gate.test.ts`), red before green:
   - `evaluatePaceGate` STOP-NEW from a window at `stop_pct` returns `wake_at` = that window's `resets_at`; with both windows over, the later one; HOLD/THROTTLE/SCALE-UP/unavailable return `wake_at: null`.
   - Compartment breach: day -> `weekStart + (index+1)*86400`; session -> five-hour `resets_at`.
   - CLI: `--burn-asap` with a config where `usage_budget.weekly.target_at_reset` is null and a spent day compartment -> not STOP-NEW, reasons contain "compartments skipped"; no baseline file written. Same inputs without the flag -> STOP-NEW (existing test stays). `--burn-asap` with a numeric `target_at_reset` -> compartments still enforced. `--burn-asap` with window >= `stop_pct` -> still STOP-NEW.
   - CLI: `--host antigravity` (usage via the existing agy runner seam or `--usage-file` if the CLI exposes one; otherwise assert through an extracted `resolveBaselinePath(host, config, cachePath, configPath)` unit) puts the baseline beside the config, never under the cache dir; `--host claude` keeps it beside the cache; explicit `baseline_path` wins.
2. **Lib** (`scripts/lib/pace-gate.ts`): add `wake_at: number | null` to `PaceGateVerdict`; have the stop causes carry a wake time (add `compartmentBreachDetails` returning `{reason, wakeAt}[]`; keep `compartmentBreaches` as its reason-only map so existing callers/tests are untouched); STOP-NEW `wake_at` = max of the stop causes' wake times; add and export `resolveBaselinePath`.
3. **CLI** (`scripts/pace-gate.ts`): parse `--burn-asap` (update the usage string and header comment); when set and `config.usage_budget.weekly.target_at_reset` is null skip baseline read/write and pass `compartments` undefined, appending the reason `compartments skipped: burn-ASAP catchup` to the verdict; use `resolveBaselinePath`.
4. **Prose**: update the three `src/references/*.md` files named above; then `bun run build` (second run leaves no diff).

## Acceptance Criteria (machine-verifiable)
- **AC1**: `bun test scripts/lib/pace-gate.test.ts` passes with the new cases above; each new case fails on origin/main code (red-before-green recorded in the PR).
- **AC2**: `echo` of the CLI under `--burn-asap` + null target + spent day compartment prints verdict != `STOP-NEW`; without the flag it prints `STOP-NEW`.
- **AC3**: `bun run scripts/pace-gate.ts --host antigravity ...` creates no file under `~/.claude/cache/`; the baseline path is `<config dir>/pace-baseline.json` (asserted in test via a temp config dir; cite production call site `scripts/pace-gate.ts` baselinePath assignment `file:line` in the PR).
- **AC4**: every `STOP-NEW` verdict JSON has a numeric `wake_at` > `now`; non-STOP verdicts have `wake_at: null` (`bun test` assertion).
- **AC5**: `grep -n "pace-gate.ts. is unchanged" src/references/phase-catchup.md` returns nothing (scope: that file, no exemptions); `bun run build` twice leaves no diff; `bun run verify` passes.

## Codebase Conventions
- `scripts/pace-gate.ts` flag parsing uses `parseFlags` from `scripts/lib/argv-flags.ts` (V-ARGV-01); do not hand-roll.
- Pure logic stays in `scripts/lib/pace-gate.ts`; the CLI is I/O only. Epoch seconds everywhere. `usage-budget.ts` verdicts already expose `wake_at` and `pace-log.ts` records `wake_at` for usage verdicts (`scripts/lib/pace-log.ts:57`); reuse the same field name, do not invent another (V-INT-02). Extending `pace-log.ts` to record the pace `wake_at` is out of scope unless trivial; if skipped, file a follow-up issue.
- Config keys documented once in `config-template.md` (V-CONFIG-02); no new config key is added (flag only).
- Tests use `makeTempDir`, the `run()` CLI helper and `limits()`/`cacheFile()` fixtures already in `pace-gate.test.ts`.
- Run only the scoped test file through `with-test-lock`, then `bun run build` and `bun run verify`; never the full suite.

## Scope Notes
- Burn-ASAP detection is deliberately an explicit flag, not config-only: `target_at_reset: null` is the default for ordinary campaigns, and config-only detection would silently disable compartments everywhere (strongest alternative considered and rejected).
- Pareto: Gain 8, Effort 4 -> Priority 56 (>= 30).
