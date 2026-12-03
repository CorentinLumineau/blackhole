---
type: plan
summary: "Wire the gh-budget verdict into the spawn-round gates and the pace log"
status: archived
outcome: implemented
review_trigger: "on issue-close #1871"
created: 2026-12-03
last_updated: 2026-12-03
related: []
---

# Plan: Wire GitHub budget verdict into spawn-round gates and pace log (#1871)

## Objective

Feed the `gh-budget` verdict (`ok` / `back-off` / `stop` / `unavailable`, produced by `scripts/gh-budget.ts`, issue #1870) into the spawn-round gates and the pace log. `back-off` lowers the round's effective worker concurrency, `stop` makes it 0 and starts no bulk forge scan until the verdict's `reset`, `unavailable` and `ok` change nothing. Gain 7, Effort 3, Priority 56 (passes the V-PARETO-03 gate). Part of #1846.

## Touch-Paths

- `scripts/lib/pace-log.ts` (gh-budget input type, validator, cut in `buildPaceRecord`, `formatPaceLine`)
- `scripts/lib/pace-log.test.ts`
- `scripts/pace-log.ts` (`--gh-budget '<json>'` flag, usage line)
- `src/references/orchestrator-runtime.md` (Spawn steps 1 and 3, resume step 5)
- `src/references/claude-code-native.md` (Spawn-round gates item)
- `src/references/blackhole-state.md` (`pace-log.jsonl` row mentions the verdict)
- `src/references/config-template.md` (only a one-line cross-reference to the `gh-budget` thresholds and the optional consumer `scripts/gh-budget.sh` override, if #1870 left none)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Codebase Conventions

- Gate cut pattern: `scripts/lib/pace-log.ts` `buildPaceRecord` collects one count per gate into `counts` and takes `Math.min`; `USAGE_CUTS`/`USAGE_PAUSES` show how a verdict joins the cut and the `rate_limit_stop` pause flag. Follow it, no new mechanism (V-INT-04).
- Validators `isPaceVerdict`/`isResourceVerdict`/`isUsageRecordVerdict` plus `parseVerdict` in `scripts/pace-log.ts` guard every CLI input; add `isGhBudgetVerdict` the same way. A record without the new field must still parse (the `usage` field set this precedent).
- `scripts/pace-log.ts` uses `parseFlags` (V-ARGV-01). Docs invoke scripts by source path `scripts/<file>.ts` (V-INVOKE-01).
- Thresholds (30%/10%) are owned by `config-template.md` and `scripts/lib/gh-budget.ts`; the playbook cites them, never restates them (V-DRY-01).
- Tests: `bun:test`, `makeTempDir` from `./fs.ts`, as in `scripts/lib/pace-log.test.ts`.
- CI verifies; run no suite locally.

## Dependency

Depends on #1870 (`scripts/gh-budget.ts`, verdict shape). Read its merged verdict type from `scripts/lib/gh-budget.ts` first and import the type instead of redeclaring it. Expected fields: `verdict` (`ok|back-off|stop|unavailable`), `reset` (epoch seconds), `reasons`. If the shape differs, adapt the validator to it.

## Task Steps

1. Red: in `scripts/lib/pace-log.test.ts` add tests (TDD, before code).
   - **AC**: `buildPaceRecord(NOW, 3, pace-HOLD, null, null, {verdict:'back-off',...}).effective === 1`; `stop` gives `effective === 0` and `rate_limit_stop === true`; `unavailable` and `ok` give the same `effective`/`rate_limit_stop` as no gh-budget input; the reasons carry the gh-budget reasons; the record stores `gh_budget` (verdict, reset), and a legacy record without it still parses through `readLatestPaceRecord`.
2. In `scripts/lib/pace-log.ts`: add `gh_budget` (`{verdict, reset}` or null) to `PaceRecord`, an optional sixth `ghBudget` parameter to `buildPaceRecord` (`back-off` pushes 1, `stop` pushes 0 and sets `rate_limit_stop`), `isGhBudgetVerdict`, and a `gh-budget <verdict>` segment in `formatPaceLine` only when present.
   - **AC**: `bun test scripts/lib/pace-log.test.ts` is green in CI; `formatPaceLine` output for a record with no `gh_budget` is byte-identical to today's (existing test unchanged and passing).
3. In `scripts/pace-log.ts`: accept `--gh-budget '<json>'` (optional) via `parseVerdict`, extend the usage string and header comment.
   - **AC**: `--gh-budget` with an invalid verdict shape exits 2 (test through `parseVerdict`/validator in the lib test); omitting it leaves today's output unchanged.
4. Playbook: in `src/references/orchestrator-runtime.md` Spawn step 1 add one gate row set: run `bun run scripts/gh-budget.ts` first, `back-off` lowers the target to one, `stop` spawns nothing and runs no bulk forge scan (`ci-capacity-read.ts`, run/job scans) until the verdict's `reset`, `unavailable` or non-zero exit changes nothing and logs the reason; cite `config-template.md` for thresholds and the optional consumer `scripts/gh-budget.sh` override. Step 3 passes `--gh-budget`; resume step 5 lists `stop` among the pause causes (`rate_limit_stop`), pause not failure. Update `claude-code-native.md` item 3 and the `blackhole-state.md` row with one clause each.
   - **AC**: `grep -c "scripts/gh-budget.ts" src/references/orchestrator-runtime.md` shows the gate cited once in Spawn step 1 (other mentions are pointers, no numeric thresholds: `grep -nE "30%|10%" ` on the added lines returns nothing); `bun run verify` playbook checks (V-INVOKE-01, V-CONFIG-02, content-gate budgets) pass in CI.
5. Rebuild: `bun run build` regenerates every dist tree per `scripts/lib/build/targets.ts`.
   - **AC**: CI `bun run verify` shows no build drift.

## Documentation Impact

`orchestrator-runtime.md`, `claude-code-native.md`, `blackhole-state.md`, and the `config-template.md` cross-reference (consumer `scripts/gh-budget.sh` override). No ADR needed.

## Scout Check

Improve one thing inside the diff (for example tighten a `pace-log.ts` header comment) and record "code already clean" if nothing applies.
