---
type: adr
summary: "usage-budget.ts becomes the only usage gate: its stop lines are always on (five-hour 85/90, weekly 92/95), sizing workers by the quota left stays opt-in, a stale reading allows one worker, and the pace gate with its day and session limits, its slowdown rules and its baseline file is removed; wrapping both gates or only switching the limits off is rejected"
status: accepted
review_trigger: "on a change to plan usage windows, the default stop lines, or the usage-budget.ts output"
created: 2026-12-28
last_updated: 2026-12-28
decision_kind: architecture
related:
  - documentation/audits/analysis-over-engineering.md
  - documentation/decisions/ADR-054-catchup-mode-quota-pacing.md
  - documentation/decisions/ADR-137-usage-history-rows-keyed-by-account.md
  - documentation/decisions/ADR-140-computed-parallelism.md
---

# ADR-148: One gate reads plan usage

## Status

accepted. The owner chose the approach, the default lines and the removal of the weekly slowdown on 2026-12-28. Nothing is
implemented.

## Context

Two gates read the same rate-limit windows before every spawn round, about 1,390 lines in seven files with their helpers.

| | `pace-gate.ts` | `usage-budget.ts` |
|---|---|---|
| Active | Always | Only with `usage_budget.enabled: true` |
| Stops | Five-hour 85%, weekly 92%, or a day or session that spent its share | Two lines per window, set by the owner |
| Slows to one worker | Five-hour 80%, weekly pace above 1.2, stale reading | Never |
| Sizes the wave | No | Yes, from the quota left |

An owner who raises the budget lines is still stopped by the fixed ones, and nothing says so. In the 73 rounds logged in this
repository from 2026-11-23 to 2026-12-26 the pace gate slowed one round that the budget gate allowed and stopped none. This is
weak evidence: a round that spawned nothing may not be logged, and catchup runs skip the day and session limits.

## Requirements

- One gate and one command per round.
- A repository without a `usage_budget` block still stops before it exhausts a window, and keeps its worker count.
- An unreadable reading keeps today's behaviour: carry on, with a reason.
- Catchup (`--floor`) keeps working.
- A configuration that set the old lines gets a clear message, and never runs with looser limits than it asked for.

## Decision

```mermaid
flowchart LR
  R[Usage reading] --> L[Stop lines, always on]
  L --> S[Sizing, only when enabled]
  S --> P[wave-plan.ts]
```

### 1. Stop lines are always on

| Window | First line | Second line |
|--------|-----------|-------------|
| Five-hour | 85%: start no worker | 90%: stop workers |
| Weekly | 92%: start no new work, continue what is started | 95%: stop the campaign |

These are the defaults for every line a repository leaves out. `usage_budget.enabled: false` does not turn them off, as it
never turned the pace gate off.

When a repository sets one line of a window, the missing one is its default if that keeps the first line below the second.
Otherwise a missing first line is the second less the default gap (5 points five-hour, 3 weekly), and a missing second line is the
first plus that gap, at most 100. No valid configuration becomes invalid, and a line the owner wrote is never changed.

The five-hour line holds even when the weekly one is also crossed: the order is `STOP-CAMPAIGN`, `STOP-WORKERS`, `NO-SPAWN`,
`NO-NEW-STARTS`. With a weekly target, `PACE-WAIT` at the weekly first line keeps its later wake. Today the budget gate checks
`NO-NEW-STARTS` first, and only the pace gate stops started work at 85%.

| Answer | `wake_at` | What the run does |
|--------|-----------|-------------------|
| `NO-SPAWN` (first five-hour line) | Five-hour reset | Lets workers finish, then waits and wakes |
| `STOP-WORKERS` | Five-hour reset | As today |
| `NO-NEW-STARTS` (first weekly line) | Weekly reset | Continues started work; arms the wake only when nothing is left to continue |
| `STOP-CAMPAIGN` | None | Ends the run; the owner starts it again |

Catchup (`--floor`) keeps replacing these lines with its floor and its own five-hour caps.

### 2. Sizing stays opt-in

`usage_budget.enabled: true` means that the worker count follows the quota left. Without it, a reading below the lines answers
`GO` with `parallel_max`, so no repository changes its worker count by upgrading. `weekly.target_at_reset` is the one way to
spread usage over the week. It belongs to sizing: it needs `enabled: true`, and then each missing weekly line defaults to
the target, as today, instead of following the rule of § 1.

### 3. Readings

| Reading | Answer |
|---------|--------|
| Fresh | The lines, then the sizing |
| Stale rate-limit cache | `unavailable` with one worker, also with a `scaling` block, a CI reading or a slot cap |
| None, or a host with no source | `unavailable` with `parallel_max` |

### 4. Removed

`scripts/pace-gate.ts` and its library; the day and session limits; the slowdown at 80% of the five-hour window and at 1.2
times the even weekly pace; `pace-baseline.json`; the `pace` term of `decideScale`; the `--pace` flag of `wave-plan.ts` and
`pace-log.ts`.

### 5. Kept, and moved

- The maximum age of a reading (600 seconds) moves next to the cache reader, `scripts/lib/rate-limit-cache.ts`.
- `resource_policy.pace.cache_path` keeps its name, because status line commands outside this repository write that file.
- `pace-log.jsonl` keeps its name and its old rows. New rows have no `pace` field, and readers accept both.

### 6. Configuration

| Key | Result |
|-----|--------|
| `resource_policy.pace.stop_pct` | Refused with a message that names `usage_budget.five_hour` and `usage_budget.weekly`: `doctor` and the launch gate stop on it, and a running campaign gets `NO-SPAWN` with that reason. Not exit 2, because the orchestrator reads a failed gate as "no cut" |
| `resource_policy.pace.baseline_path` | Retired key, reported and ignored |

## Behaviour that changes

1. A repository with `enabled: true` and no target gets the new weekly defaults for each line it leaves out: from 78/80 to 92/95
   with none set, and a campaign stop at 95 instead of 80 when it sets only the first. The release note must say so.
2. Lines written in a `usage_budget` block with `enabled: false`, or without `enabled`, start to apply.
3. Lines set above 85 (five-hour) or 92 (weekly) start to apply; the pace gate no longer stops earlier.
4. At 92% weekly, started work continues until 95%. Today everything stops at 92% and wakes at the reset; at 95% the campaign now
   ends and the owner restarts it.
5. Nothing slows a repository without a weekly target that spends its week early. The owner accepted this.
6. Between 80% and 85% of the five-hour window, a wave is no longer cut to one worker.
7. Under catchup, the floor and the catchup five-hour caps are the only stops. A floor above 92 then takes effect.

## Principles check

| Principle | Result | Note |
|-----------|--------|------|
| Single responsibility | Pass | One module answers "may work start, and how much" from usage |
| Open/closed, Liskov, interface segregation, dependency inversion | Pass | No new interface; the usage source stays injected |
| DRY | Pass | One set of lines, one reader |
| KISS | Pass | A net removal |
| YAGNI | Pass | Drops limits with no demonstrated use |
| Separation of concerns, Law of Demeter | Pass | The gate gives a limit; `decideScale` still decides the count |
| Fail fast | Pass | Bad lines and retired lines are refused at start |
| Composition over inheritance | Pass | Pure functions |

No design pattern is needed.

## Alternatives Considered

Scores are weighted, out of 120: simplicity 5, safety 5, maintainability 4, DRY 4, reversibility 3, effort 3.

| Option | Score | Why not |
|--------|-------|---------|
| **Budget gate only (chosen)** | 100 | Removes the most; needs a log and status page migration |
| Keep both, day and session limits off | 67 | Two gates and conflicting lines remain |
| One command around both rule sets | 62 | No rule goes away, and "the stricter answer" is not defined between a full stop, a partial stop and one worker |

A critic attacked all three. It showed that turning the budget gate on as it is would cut unconfigured repositories to two
workers and lose the stale-reading rule. §§ 2 and 3 answer both. A later review of this record against the code added the rule for a
missing line, the wake rules and five of the behaviour changes.

## Refactoring impact

| Changed | Consumers | Impact |
|---------|-----------|--------|
| `DEFAULT_PACE_GATE.maxAgeSeconds` | `usage-source.ts`, `campaign-status/budget.ts`, `campaign-status/launch-config-rows.ts` | BREAKING: new import |
| `PaceGateVerdict`, `--pace` | `pareto-order.ts`, `scale.ts`, `wave-plan.ts`, `pace-log.ts` and its library | BREAKING: input removed; the log and the ramp memory key on `usage` |
| `pace` in log rows | Status page (`campaign-status/collect.ts`, `html.ts`), ramp memory | BREAKING without the tolerant reader; it lands first |
| `tokensFit` | `pareto-order.ts` | BREAKING: must honour a lower count on `unavailable` even when `fit` is present |
| Meaning of `enabled: false` | `usage-budget.ts`, `campaign-status/budget.ts`, `launch-budget-rows.ts`, `launch-config-rows.ts`, `usage-caps.ts`, `coordinator.md` | BREAKING: they say that no limit applies; they must show the lines in force |
| Retired key | `retired-config-keys.json`, `config-template.md` § Retired config keys | TRANSPARENT |
| Spawn prose | `orchestrator-runtime.md`, `phase-stop.md`, `multitask-mode.md`, `status-page.md`, `run-context.md`, `claude-code-native.md`, `project-thread-mode.md`, `phase-catchup.md`, `config-template.md`, `document-locations.md`, `queue-dag.md` | BREAKING: one command instead of two, the new wake rules and the new default lines |
| `stop-mode.check.ts` | Requires the usage gate at each spawn site | TRANSPARENT if the `usage-budget.ts` citations stay |
| `usage-budget.ts` output | Callers of the public command | Same shape. A repository without `enabled` now gets a real answer instead of `unavailable` |

More than five consumers change, so the migration is phased.

## Implementation order

1. Readers of `pace-log.jsonl` accept rows without `pace`.
2. `usage-budget.ts`: lines always on, new defaults and the rule for a missing line, `wake_at`, one worker on a stale reading.
   In the same change: `tokensFit`, the status and launch rows, and the wake rules in `orchestrator-runtime.md` and
   `phase-stop.md`. A `GO` without sizing reports `fit` as `parallel_max`, never `scaling.cap`; a stale reading reports `fit: 1`.
   `reconcileWeekly` in `usage-caps.ts` uses the rule for a missing line and never deletes one the owner wrote. Tests: a stale
   reading with a scaling block and with a CI reading; `stop_campaign_at: 90` alone, also through an Adjust answer; weekly 93% with
   five-hour 87% gives `NO-SPAWN`. Both gates still run, so the old stop still catches a mistake.
3. Move the maximum age next to the cache reader.
4. Remove `--pace` from the planner and the pace step from the prose, refuse `stop_pct`, delete the pace gate, and add
   `baseline_path` to the retired keys. One change: until the pace gate is gone, `stop_pct` is still its setting.

To undo step 4, revert it: old log rows are still valid.

## Key assumptions

| Assumption | Mark | Evidence |
|------------|------|----------|
| The planner honours fewer workers on `unavailable` | ✗ Incorrect, corrected | `tokensFit` in `scripts/lib/pareto-order.ts` ignores them when `fit` is present; step 2 fixes it |
| `NO-NEW-STARTS` lets started work continue | ✓ Validated | It is not in `USAGE_PAUSE`, same file |
| The day and session limits are not needed | ~ Contestable | Weak log evidence; accepted by the owner, and `target_at_reset` covers the need |
| 92/95 suits every plan | ~ Contestable | 92 is today's fixed line; each repository can set its own |

## Risks

| Risk | Impact | Mitigation |
|------|--------|------------|
| An unconfigured run spends the week early | Medium | Accepted; documented beside `target_at_reset` |
| Status page or worker ramp goes blank after the log change | Medium | Tolerant readers land first |
| An enabled repository is surprised by looser weekly lines | Medium | Release note; the launch summary prints the lines in force |

## Decisions this record changes

| Record | Change |
|--------|--------|
| ADR-140 | The `pace` term is removed. `forge-api` keeps its limit of one worker |
| ADR-054 | Catchup no longer runs a second gate with `--catchup`, so the fixed 85/92 stops no longer apply to it |
