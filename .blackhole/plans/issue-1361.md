---
issue: #1361
plan_base_commit: 2e3160f7
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
---

# Plan - Issue #1361

## Objective
`usage.ts --usage <file>`, `pace-floor.ts --usage <file>` and `usage-budget.ts --usage-file <file>` must accept the raw desktop `get_usage` payload (`{plan:{status,plan:"Max",windows:[{label,percentUsed,resetsAt}],extraUsage}}`) exactly as `usage-probe.ts --from-ccd-usage` does, through ONE shared row-conversion, and the docs must say so.

Root cause: `normalizeUsagePayload` (`scripts/lib/usage-normalize.ts`) only knows the `windows[{name,used_pct,resets_at}]` shape and the top-level `five_hour`/`seven_day` keys. In the desktop payload `plan` is an object, so `windows` is nested at `plan.windows` with `label`/`percentUsed`/`resetsAt` rows; no window is found and `mapPlan(object)` gives `unknown`, hence "carries no window and its plan is not none" (exit 2). The probe has its own private label mapping (`CCD_LABELS`, `normalizeLabel`, row validation in `ccdUsageToRateLimits`), so two parsers exist for one shape.

## Touch-Paths
- `scripts/lib/usage-normalize.ts` (new exported row converter plus desktop branch in `normalizeUsagePayload`)
- `scripts/lib/usage-normalize.test.ts`
- `scripts/usage-probe.ts` (drop private `CCD_LABELS`/`normalizeLabel`/row validation, call the shared converter)
- `scripts/usage-probe.test.ts` (only if an error message changes; prefer none)
- `scripts/usage.test.ts`, `scripts/pace-floor.test.ts`, `scripts/usage-budget.test.ts` (desktop-payload specs; create `pace-floor.test.ts` only if absent, else extend it)
- `src/references/phase-catchup.md` (step 2)
- `src/references/run-context.md` (usage sources paragraph)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/phase-catchup.md` step 2 and `src/references/run-context.md` (the `--usage` file shapes sentence and the desktop-app source row) state the desktop shape is accepted by the file readers; generated copies are re-emitted by `bun run build`, never hand-edited. No ADR or companion-file change (no new decision; this restores documented behavior).

## Task Steps (tests first)
1. RED: add specs feeding the exact desktop payload (windows `5-hour limit`, `Weekly · all models`, `Weekly · Fable`, `extraUsage:{enabled:false}`, `plan:"Max"`, future `resetsAt`) to `normalizeUsagePayload`, `usage.ts --usage`, `pace-floor.ts --usage`, and `usage-budget.ts --usage-file`. Run each spec once, expect failure with the current message.
2. In `usage-normalize.ts` add and export `ccdRowsToWindows(rows): ReportWindow[]`: label match (`5-hour limit` to `five_hour`, `Weekly · all models` to `seven_day`, same normalization as the probe today; other rows such as per-model ignored), `percentUsed` 0-100, `resetsAt` ISO or epoch seconds, throwing `UsageFileError`. Move the label table and `normalizeLabel` here from the probe (subtract before add).
3. In `normalizeUsagePayload`, when `payload.plan` is a record with a `windows` array, take rows from `payload.plan.windows`, `plan` name from `payload.plan.plan`, extra usage from `payload.plan.extraUsage` (reuse `extraUsage()`, which also accepts `enabled`). Existing branches stay first-class and unchanged.
4. In `usage-probe.ts` rewrite `ccdUsageToRateLimits` as: parse JSON, require `plan.windows` array, call `ccdRowsToWindows`, drop windows with `resets_at <= now`, build `RateLimits`, keep `NoCurrentWindow` when none remain. No second label table or row validator left in the probe (V-PAT-05).
5. Docs: `phase-catchup.md` step 2 and `run-context.md` say the `--usage` / `--usage-file` file may hold the raw desktop `get_usage` output as is (rows `5-hour limit`, `Weekly · all models`; per-model rows ignored, same as the probe), and name the shared converter's behavior in one place. Run `bun run build` to re-emit generated copies.

## Acceptance Criteria (measurable)
- **AC1**: `bun test scripts/lib/usage-normalize.test.ts` exits 0 with a case proving the desktop payload yields `plan: 'max'`, windows `five_hour` (19) and `seven_day` (27) with epoch `resets_at`, and `extra_usage` `{enabled:false}`; it failed before step 2-3.
- **AC2**: `echo '<desktop payload>' > f; bun run scripts/usage.ts --usage f` exits 0 and prints one JSON line with `source:"usage-file"` and `windows` containing `five_hour` and `seven_day` (spec in `scripts/usage.test.ts`); same file with `bun run scripts/pace-floor.ts --usage f` exits 0 and prints a `status`/`floor_pct` line (spec in pace-floor test); `bun run scripts/usage-budget.ts --parallel-max 2 --usage-file f` exits 0.
- **AC3 (regression, already-accepted shapes)**: existing specs for the normalized `windows[{name,used_pct,resets_at}]` shape, top-level `five_hour`/`seven_day`, `rate_limits` nesting, `utilization` 0-1, and the `plan:"none"` empty-window case pass unmodified: `bun test scripts/lib/usage-normalize.test.ts scripts/lib/usage-source.test.ts scripts/usage.test.ts scripts/usage-budget.test.ts scripts/usage-probe.test.ts` exits 0.
- **AC4**: `bun test scripts/usage-probe.test.ts` exits 0 unmodified (probe behavior and error messages unchanged; NoCurrentWindow still exit as before).
- **AC5 (single path)**: `grep -n "CCD_LABELS\|normalizeLabel" scripts` over `scripts/**/*.ts` (scope: `scripts/`, exemptions: none) matches only `scripts/lib/usage-normalize.ts` (and its test).
- **AC6**: a desktop payload with no current window or a `percentUsed` of 101 still exits 2 from `usage.ts --usage` with a message naming the row, not the old "plan is not none" text (spec).
- **AC7 (docs)**: `grep -n "usage-file\|--usage" src/references/phase-catchup.md src/references/run-context.md` shows the desktop shape stated as accepted by file readers; `bun run build` then `bun run verify` is run by CI on the pushed head and is green (no local full run).

## Execution Strategy & Stop Conditions
- If the probe's existing error-message assertions in `scripts/usage-probe.test.ts` cannot stay unchanged after step 4, stop and keep the messages byte-identical by passing the message through the shared converter rather than editing the test.
- If a window label other than the two mapped ones must be mapped to satisfy a spec, stop and return blocked for owner input (scope is the probe's existing two labels).

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change; one internal exported helper added)
- Quick track: Critical Files / Execution-strategy gate script not applicable
