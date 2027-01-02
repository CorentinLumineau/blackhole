---
type: plan
summary: "Milestone 2 of over-engineering-reduction (issue #4036): implement ADR-148 steps 1 to 3 — tolerant pace-log.jsonl readers, always-on usage stop lines (five-hour 85/90, weekly 92/95) with missing-line rule, wake_at, stale-reading 1-worker cap, tokensFit and launch/status rows, and moving DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS to rate-limit-cache.ts"
status: current
review_trigger: "when ADR-148 M2 (#4036) lands or M3 (#4037) removes pace-gate.ts"
created: 2026-12-29
last_updated: 2026-12-29
related:
  - documentation/decisions/ADR-148-one-usage-gate.md
  - documentation/milestones/_active/over-engineering-reduction/README.md
---

# Plan: Keep the usage lines always on (ADR-148 steps 1 to 3, M2)

Issue #4036 (Milestone 2 of `over-engineering-reduction`). Keeps `scripts/pace-gate.ts` and `--pace` working while implementing ADR-148 steps 1–3 so M3 (#4037) can remove the pace gate cleanly.

## Touch-Paths

- `scripts/lib/pace-log.ts`, `scripts/lib/pace-log.test.ts`
- `scripts/lib/rate-limit-cache.ts`, `scripts/lib/rate-limit-cache.test.ts`
- `scripts/lib/pace-gate.ts`
- `scripts/lib/usage-source.ts`, `scripts/lib/usage-source.test.ts`
- `scripts/lib/usage-budget.ts`, `scripts/lib/usage-budget.test.ts`
- `scripts/usage-budget.ts`, `scripts/usage-budget.test.ts`
- `scripts/lib/pareto-order.ts`, `scripts/lib/pareto-order.test.ts`
- `scripts/lib/campaign-status/usage-caps.ts`
- `scripts/lib/campaign-status/budget.ts`, `scripts/lib/campaign-status/budget.test.ts`
- `scripts/lib/campaign-status/launch-budget-rows.ts`, `scripts/lib/campaign-status/launch-budget-rows.test.ts`
- `scripts/lib/campaign-status/launch-config-rows.ts`, `scripts/lib/campaign-status/launch-config-rows.test.ts`
- `scripts/lib/campaign-status/launch-summary.test.ts`
- `scripts/lib/campaign-status/types.ts`, `scripts/lib/campaign-status/collect.test.ts`, `scripts/lib/campaign-status/html.test.ts`
- `scripts/campaign-status.test.ts`
- `src/agents/coordinator.md`, `src/references/orchestrator-runtime.md`, `src/references/phase-stop.md`, `src/references/config-template.md`, `src/references/launch-gate.md`, `src/references/coordinator-dashboard.md`
- Generated build outputs from `bun run build` and `documentation/INDEX.md`

## Scope Amendments

- `src/references/status-page.md`, `src/references/multitask-mode.md`, `src/references/project-thread-mode.md`: synced remaining doc descriptions of the usage gate (always-on stop lines on the status panel, stale-reading 1-worker cap and 92%/95% weekly defaults in multitask mode, and `NO-SPAWN`/`NO-NEW-STARTS` wake routines in project-thread mode).
- `scripts/lib/campaign-status/launch-flags.ts`, `scripts/lib/campaign-status/launch-flags.test.ts`: updated `fiveHourStop` so `--stop-workers-at` matches the active five-hour stop line when `usage_budget.enabled` is false.
- `scripts/public-commands.test.ts`: added an `unavailable` sample to `pinned('usage-budget', ...)` so `hours_to_reset: null | number` stays exercised under schema v1 now that `--usage` without `enabled: true` evaluates stop lines.
- `fixtures/campaign-status/full/launch-summary.expected.md`: refreshed the committed launch summary fixture for the 92/95% weekly defaults.
- `fixtures/evals/fixtures.lock.json`: refreshed eval prompt hashes after updating agent/reference prompt sources.

## Step 1 — Tolerant `pace-log.jsonl` readers

1. Make `PaceRecord.pace` optional in `scripts/lib/pace-log.ts`.
2. Update `isRecord` to accept rows without `pace` (validating `at`, `effective`, and `usage` when `pace` is absent/null) while staying backwards compatible with rows that carry `pace`.
3. Update `formatPaceLine` so rows without `pace` format from `usage` (and never dereference `r.pace.verdict` when absent).
4. Verify all downstream readers (`readLatestPaceRecord`, `readPreviousScale`, `readLatestScale`, `readLastServed`, `appendPaceLog`, `campaign-status/collect.ts`, `campaign-status/html.ts`, `ci-drain.ts`) handle rows without `pace`.

## Step 2 — Always-on stop lines, missing-line rule, wake rules, and consumers

1. **Defaults & missing-line rule (`scripts/lib/usage-budget.ts`)**:
   - Change default weekly stop lines from `78`/`80` to `92`/`95` (`FIVE_HOUR_DEFAULT_GAP = 5`, `WEEKLY_DEFAULT_GAP = 3`).
   - Add `resolveLinePair(first, second, defaultFirst, defaultSecond, gap)`: if one line is set and the default for the other keeps `first < second`, keep the default; otherwise missing first = `Math.max(0, second - gap)` and missing second = `Math.min(100, first + gap)`. Never mutate a line the owner wrote.
   - Exception: when `usage_budget.enabled === true` and `weekly.target_at_reset !== null`, missing weekly lines continue to default to `target_at_reset`.
2. **Verdict priority, `wake_at`, and opt-in sizing (`scripts/lib/usage-budget.ts`)**:
   - Order: `STOP-CAMPAIGN`, `STOP-WORKERS`, `PACE-WAIT` (when `enabled && target_at_reset !== null` and weekly first line crossed, preserving the later weekly-reset wake), `NO-SPAWN`, `NO-NEW-STARTS`.
   - `wake_at`: `NO-SPAWN` -> five-hour reset, `STOP-WORKERS` -> five-hour reset, `NO-NEW-STARTS` -> weekly reset, `STOP-CAMPAIGN` -> `null`.
   - When `enabled: false`, stop lines still apply; below the lines, return `GO` with `workers: parallelMax` (no token sizing, no weekly target pacing).
3. **CLI & stale reading (`scripts/usage-budget.ts`)**:
   - Always read usage and evaluate stop lines regardless of `usage_budget.enabled`.
   - On a stale rate-limit cache, return `unavailable` with `workers: Math.min(1, parallelMax)` and `fit: Math.min(1, parallelMax)` even when a `scaling` block, CI reading, or slot cap is present.
   - On missing cache / no host source, return `unavailable` with `parallelMax`.
   - On `GO` with `enabled: false`, report `fit: parallelMax`, never `scaling.cap`.
   - Keep catchup (`--floor`) behaviour unchanged.
4. **Planner (`scripts/lib/pareto-order.ts`)**:
   - Update `tokensFit` so `unavailable` honours a lower worker count via `const count = usage.fit ?? usage.workers; return count < parallelMax ? count : null;` even when `fit` is present.
5. **Adjust reconciliation (`scripts/lib/campaign-status/usage-caps.ts`)**:
   - Update `reconcileWeekly` to use `resolveLinePair` and never delete a line the owner wrote (preserving `stop_campaign_at: 90` alone through Adjust; opening the default gap if both were explicitly equal from a prior target).
6. **Status & launch surfaces (`budget.ts`, `launch-budget-rows.ts`, `launch-config-rows.ts`, docs)**:
   - Evaluate `workersAllowed` in `budget.ts` even when `enabled: false`.
   - Show the active stop lines in `launch-budget-rows.ts` and `launch-config-rows.ts` when `usage_budget` is absent or `enabled: false`; reserve `No usage limit:` for invalid config, unprobed usage, or no current window.
   - Update `src/agents/coordinator.md`, `src/references/orchestrator-runtime.md`, `src/references/phase-stop.md`, `src/references/config-template.md`, `src/references/launch-gate.md`, and `src/references/coordinator-dashboard.md` for always-on stop lines and the new wake rules, keeping `scripts/checks/stop-mode.check.ts` green.

## Step 3 — Move `maxAgeSeconds` (600 s) next to `rate-limit-cache.ts`

1. Export `DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS = 600` from `scripts/lib/rate-limit-cache.ts` (zero relative imports preserved).
2. Point `DEFAULT_PACE_GATE.maxAgeSeconds` in `scripts/lib/pace-gate.ts` to `DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS`.
3. Update `scripts/lib/usage-source.ts`, `scripts/lib/campaign-status/budget.ts`, and `scripts/lib/campaign-status/launch-config-rows.ts` to import `DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS` from `rate-limit-cache.ts` instead of `DEFAULT_PACE_GATE`.

## Test Plan (TDD)

- **Step 1**: rows without `pace` in `pace-log.test.ts` (parsing, `readLatestPaceRecord`, `formatPaceLine`, `readPreviousScale`, `readLatestScale`, `readLastServed`, `appendPaceLog`), plus status collection & HTML rendering tests.
- **Step 2**:
  - `scripts/lib/usage-budget.test.ts`: new `92/95` defaults, missing-line rule (`stop_campaign_at: 90` alone -> `87/90`, `no_new_starts_at: 95` alone -> `95/98`, `no_spawn_at: 90` alone -> `90/95`, `stop_workers_at: 80` alone -> `75/80`, target exception only when `enabled: true`), verdict priority (weekly 93% + five-hour 87% -> `NO-SPAWN`; with weekly target `PACE-WAIT` keeps weekly-reset wake), `wake_at` on `NO-SPAWN` / `NO-NEW-STARTS` / `STOP-WORKERS` / `STOP-CAMPAIGN`, `enabled: false` enforces stop lines and returns `GO` with `parallelMax`.
  - `scripts/usage-budget.test.ts`: `enabled: false` / omitted `usage_budget` enforces lines and returns `GO` with `fit: parallel_max` (never `scaling.cap`), stale rate-limit cache returns `unavailable` with `workers: 1` and `fit: 1` (plain, with `scaling`, with `--ci-capacity`, with `--slot-cap`), missing cache / Cursor returns `unavailable` with `parallel_max`.
  - `scripts/lib/pareto-order.test.ts`: `tokensFit` honours stale `unavailable` (`workers: 1, fit: 1`) with a `scaling` block and with a CI reading; still respects `fit` when CI alone lowers `workers` on a non-stale `unavailable`.
  - `scripts/lib/campaign-status/launch-summary.test.ts` & `scripts/campaign-status.test.ts`: `stop_campaign_at: 90` alone through Adjust preserves `90` (resolves `87/90`); `reconcileWeekly` never deletes owner lines.
  - `scripts/lib/campaign-status/budget.test.ts`, `launch-budget-rows.test.ts`, `launch-config-rows.test.ts`: `enabled: false` / absent shows active stop lines instead of "no usage limit".
- **Step 3**: `scripts/lib/rate-limit-cache.test.ts` exports `DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS === 600` and keeps zero relative imports; `usage-source.ts`, `budget.ts`, `launch-config-rows.ts` no longer import `pace-gate.ts`.
- **Checks & build**: `bun run build`, `bun run scripts/generate-doc-index.ts --check`, `scripts/verify.stop-mode.test.ts`, and targeted `bun test` across all touched modules.
