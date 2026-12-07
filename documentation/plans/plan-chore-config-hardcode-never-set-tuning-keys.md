---
type: plan
summary: "Retire 23 never-set config tuning keys (resource_policy gate/pace/gh_budget, pr_sizing budgets, usage_budget.coordination.peer_floor, ci_capacity.queue_allowance, catchup.claim_lease_hours): readers use their module default constants, legacy configs still load"
status: current
review_trigger: "on issue-close #2037"
created: 2026-12-07
last_updated: 2026-12-07
related:
  - documentation/investigations/investigate-config-optional-surface-live-readers.md
plan_base_commit: 481549ddc0993bdc3550c1642ba95eec374dad6f
---

# Plan: retire 28 never-set config tuning keys (slice A of 3)

> **Scope amendment (owner, 2026-12-07):** 23 keys, not 28. `resource_policy.pace.stop_pct` and the four `usage_budget.rates.*` stay configurable because `perso/monorepo` sets them deliberately. Where a task, table, file list or proof below still names those 5 keys, this note wins: leave them, their readers and their template rows in place, do not add them or the `usage_budget.rates` parent to the retired list, and drop `stop_pct` and `usage_budget.rates` from the reader-proof `rg` patterns.

## Objective

Issue #2037 (slice A; #2038 and #2039 are later slices and out of scope). Twenty-eight tuning keys
have a default constant in their own module and are set by no campaign run. For each key:

1. its reader stops consulting `config.json` and uses the module's existing default constant;
2. the dotted key is appended to `src/references/retired-config-keys.json` `keys`;
3. its `config-template.md` field row is removed (block rows go too when the block is fully gone);
4. a per-invocation CLI flag, where one exists, stays (`claim.ts --lease-hours`,
   `usage-budget.ts --ci-capacity '{..."queue_allowance":n}'`).

A legacy `config.json` that still carries any of these keys must load and behave as if they were
absent: ignored, never rejected (the `REMOVED_CATCHUP_KEYS` throw at `scripts/lib/catchup.ts:35-39`
is the pattern NOT to copy; `scripts/legacy-config-retired-keys.test.ts` is the contract).

Keys, grouped for execution (28):

| # | Group | Keys | Reader | Default constant |
|---|-------|------|--------|------------------|
| 1 | resource gate (5) | `resource_policy.gate.{defer_below_mem_mb,full_above_mem_mb,defer_above_load_ratio,full_below_load_ratio,defer_above_dstate}` | `scripts/lib/resource-gate.ts` `resolveResourceGateThresholds` + `CONFIG_KEYS` | `DEFAULT_RESOURCE_GATE` |
| 2 | pace gate (5) | `resource_policy.pace.{max_age_seconds,stop_pct,throttle_pct,throttle_ratio,scale_up_ratio}` | `scripts/lib/pace-gate.ts` `resolvePaceGateThresholds` + `CONFIG_KEYS` | `DEFAULT_PACE_GATE` |
| 3 | gh budget (2) | `resource_policy.gh_budget.{back_off_pct,stop_pct}` | `scripts/lib/gh-budget.ts` `resolveGhBudgetThresholds` | `DEFAULT_GH_BUDGET` |
| 4 | PR sizing budgets (9) | `wave_scheduling.pr_sizing.{max_loc,max_files,max_issues,max_criteria,max_domains,join_threshold,mean_threshold,weights,size_loc}` | `scripts/lib/pr-sizing.ts` `readPrSizing` | `PR_SIZING_DEFAULTS` |
| 5 | usage rates (4) | `usage_budget.rates.{orchestrator_pct_per_hour,worker_pct_per_hour,orchestrator_weekly_pct_per_hour,worker_weekly_pct_per_hour}` | `scripts/lib/usage-budget.ts` `resolveUsageBudget` | `DEFAULT_USAGE_BUDGET.rates` |
| 6 | peer floor (1) | `usage_budget.coordination.peer_floor` | `scripts/lib/usage-budget.ts` | `DEFAULT_USAGE_BUDGET.coordination.peer_floor` |
| 7 | CI queue allowance (1) | `ci_capacity.queue_allowance` | `scripts/lib/ci-capacity-reader.ts:19` | `DEFAULT_QUEUE_ALLOWANCE` (`scripts/lib/ci-capacity.ts:18`) |
| 8 | claim lease (1) | `catchup.claim_lease_hours` | `scripts/lib/lane.ts` `readLaneConfig`, `scripts/lib/catchup.ts:63` | `DEFAULT_CLAIM_LEASE_HOURS` (`lane.ts:9`, `catchup.ts:22-28`) |

Pareto note (design challenge): the alternative to retiring is leaving them as documented "advanced"
rows. That costs a template row, a validator branch, a launch-surface cell and tests per key for a
knob nobody turns, and the repo already took this route for toggles (`scripts/lib/config-defaults.ts`).
Retiring wins, with one caveat the audit missed: see the Blast Radius finding on `perso/monorepo`.

## Task Breakdown

TDD red-first throughout: the first edit of each group is the retired-keys list plus a test that
fails against the current reader. Execution order is binding: the pilot block `resource_policy`
(T1-T3) end to end, pushed, CI read, then T4-T8.

### T0. RED harness (before any reader change)

Extend `scripts/legacy-config-retired-keys.test.ts`:

- add a second legacy fixture that sets every NEW retired key to a NON-DEFAULT valid value (numbers
  for numeric keys, plain objects for `weights`/`size_loc`, an integer for `peer_floor` and
  `queue_allowance`) and assert the resolved result equals the same call on a config without them,
  per consumer: launch-summary resource row (shows `2500`, not the configured value),
  `resolveUsageBudget`, `readPrSizing`, `readLaneConfig`/catchup reader, ci-capacity reader;
- the existing string-valued `withRetiredKeys` path already turns RED the moment the keys are listed
  (readers throw on a non-number): keep it as the second RED signal;
- add the pr_sizing crash case: `{ pr_sizing: { max_loc: 1, weights: { epic: 0 }, size_loc: {} } }`
  loads and equals defaults, while `{ pr_sizing: { max_locc: 1 } }` (a typo) still throws
  `wave_scheduling.pr_sizing.max_locc: unknown key`.

Acceptance: the new tests fail on `origin/main` readers for the expected reason (quote the failing
test names), then pass after the owning group lands. Per-group slices of these tests are added
inside T1-T8 so each push stays green.

### T1. Pilot: resource gate (group 1)

- `scripts/lib/resource-gate.ts`: delete `CONFIG_KEYS` (38-44) and `resolveResourceGateThresholds`
  (198-208); `scripts/resource-gate.ts:33` and `launch-config-rows.ts:86` use `DEFAULT_RESOURCE_GATE`.
- `scripts/lib/campaign-status/launch-config-rows.ts:84-88,135-153`: the row reads the constant; drop
  the config plumbing that only existed to carry the thresholds.
- Tests: rewrite `scripts/lib/resource-gate.test.ts:127-139,202-205` (resolve-from-config cases)
  to assert the default constant and delete the config-override cases; update
  `launch-config-rows.test.ts:56,292`. `fixtures/.../launch-summary.expected.md:14` shows the
  default and must stay byte-identical (acceptance, not an edit).
- `retired-config-keys.json`: add the 5 leaves plus parent `resource_policy.gate`.
- `config-template.md`: delete rows 119-124 (block row included, the block is gone); remove the
  matching entry from the § Status page coverage / `LAUNCH_ROW_CLAIMS` source if it names the
  block (V-CONFIG-03; locate with `rg -n "resource_policy.gate" scripts src`).
- Prose: remove or reword any `resource_policy.gate.*` mention under `src/` that the V-CONFIG-04
  lexical scan hits.

Acceptance: `bun test scripts/lib/resource-gate.test.ts scripts/lib/campaign-status/launch-config-rows.test.ts`
passes (single files, through `with-test-lock`); `rg -n "resource_policy\.gate|defer_below_mem_mb|full_above_mem_mb|defer_above_load_ratio|full_below_load_ratio|defer_above_dstate" src scripts rules agents --glob '!**/*.test.ts' --glob '!src/references/retired-config-keys.json' --glob '!src/references/config-template.md'`
returns no line that reads config (bare identifiers inside `DEFAULT_RESOURCE_GATE` camelCase are
not matches).

### T2. Pilot: pace gate (group 2)

- `scripts/lib/pace-gate.ts`: delete `CONFIG_KEYS` (38-44) and `resolvePaceGateThresholds` (158-168);
  callers `scripts/pace-gate.ts:51`, `lib/campaign-status/budget.ts:180`, `lib/usage-source.ts:201`
  and `launch-config-rows.ts:79` use `DEFAULT_PACE_GATE`. KEEP `resolveBaselinePath` and the
  `pace.cache_path` / `pace.baseline_path` reads (template rows 125-127 stay).
- Display: `launch-config-rows.ts:77-82,99-100,148` and `types.ts:469` (the `stop_pct` value on the
  launch row) read the constant.
- Tests: `pace-gate.test.ts:107,112`, `launch-config-rows.test.ts:57,174`; fixture
  `launch-summary.expected.md:9` unchanged.
- Prose: `src/references/status-page.md:242,250`, `run-context.md:83`, `phase-catchup.md:44`.
- Retired list: 5 leaves (NOT the `resource_policy.pace` parent); template rows 128-132 removed.
- Resolved (owner, 2026-12-07): `resource_policy.pace.stop_pct` stays configurable (monorepo sets 100 on purpose). T2 retires the other four pace keys only; `resolvePaceGateThresholds` keeps reading `stop_pct`.

Acceptance: `bun test scripts/lib/pace-gate.test.ts scripts/lib/campaign-status/launch-config-rows.test.ts`
passes; a legacy config with `pace.stop_pct: 100` yields the 95 threshold in the launch row; the
`rg` in T1 repeated for the pace key names shows no reader.

### T3. Pilot: gh budget (group 3)

- `scripts/lib/gh-budget.ts:30-44`: delete `resolveGhBudgetThresholds` including the range/order
  validation (it validated config only; the constant `DEFAULT_GH_BUDGET` is valid by construction);
  `scripts/gh-budget.ts:37` uses `DEFAULT_GH_BUDGET`.
- Tests: `scripts/gh-budget.test.ts:58-59,164-171`: drop the config-validation cases, keep the
  verdict-evaluation cases.
- Retired list: 2 leaves plus parent `resource_policy.gh_budget`; template rows 133-135 removed.
- Remove the `resource_policy` prose in the template's retired-block references if any mentions the
  gate/pace/gh_budget trio together (`rg -n "resource_policy.gh_budget" src`).

Acceptance: `bun test scripts/gh-budget.test.ts` passes; `rg -n "gh_budget\.|back_off_pct" src scripts --glob '!**/*.test.ts'`
shows no config read (`GhBudgetThresholds.backOffPct` is a camelCase field and does not match).

### T3b. Pilot checkpoint (gate to T4)

Run the three config checks through `with-test-lock` (`bun run scripts/checks/retired-config-keys.check.ts`,
`config-registration.check.ts`, `status-coverage.check.ts`, or their `verify` single-check runner),
`bun run build`, commit build outputs, `bun run scripts/generate-doc-index.ts --write` if a doc
changed, push, and read the CI run on the pushed head (`list_failing_jobs`, `get_failing_step_logs`).
Do not start T4 until the pilot head is green. On red: diagnose from the job log, reproduce only the
one failing spec locally, fix, push once.

Acceptance: CI on the pilot head shows every required job green; quote job names and statuses in the
PR body `## Proof`.

### T4. PR sizing budgets (group 4)

- `scripts/lib/pr-sizing.ts`:
  - `readPrSizing` (98-135) no longer reads `SCALARS` (91), `weights` (116) or `size_loc` (117):
    those fields are filled from `PR_SIZING_DEFAULTS` via `fresh()`; delete `integer`, `group`
    and `SCALARS` when no live key uses them.
  - Retired keys must be IGNORED, not thrown: `rejectUnknown(ROOT, raw, ...)` (103) receives
    `[...Object.keys(PR_SIZING_DEFAULTS) minus the retired names, ...RETIRED_PR_SIZING_KEYS]`; a
    module-level `RETIRED_PR_SIZING_KEYS` constant (bare names, no dotted path, so V-CONFIG-04's
    lexical scan does not hit it) lists the 9 names. Typos still throw with the full key path.
  - Add a drift test in `pr-sizing.test.ts`: every
    `wave_scheduling.pr_sizing.<name>` in `retired-config-keys.json` is in `RETIRED_PR_SIZING_KEYS`
    and vice versa.
  - The `PrSizing` type and `PR_SIZING_DEFAULTS` stay; downstream (`wave-group.ts`, `unit-size.ts`,
    `group-plan.ts`, `batch-verify.ts:17`, `doctor.ts:185` `checkPrSizing`, `wave-plan.ts:68-70`)
    keep receiving a `PrSizing` object and need no change.
- Tests that varied budgets through config become direct injection of a `PrSizing`
  (`{ ...PR_SIZING_DEFAULTS, max_loc: 100 }`, passed as the existing `sizing` parameter) or are
  dropped when they only tested the config override:
  `doctor.test.ts:343-345`, `group-check.test.ts:23-52`, `group-plan.test.ts:69-90`,
  `pr-sizing.test.ts:38-72`, `wave-group.test.ts:28-48`, `wave-plan.test.ts:206-228,323-333`,
  `plan-quality-gate.test.ts:279-290`. Where a test needs a non-default budget end to end through a
  CLI (`plan-quality-gate.ts --budget`, `group-check.ts`), keep it only if the CLI has a flag;
  otherwise inject at the pure-function seam.
- Prose: `src/references/worker-schemas.md:69`; template rows 100-108 removed. KEEP block row 95
  (reword its Resolution sentence: "an unknown key ... is refused" now excludes the 9 retired names)
  and live rows 96-99, 109-110.
- Retired list: the 9 keys.

Acceptance: `bun test scripts/lib/pr-sizing.test.ts` includes the three new assertions (retired keys
ignored and equal to defaults, typo throws, drift guard); the other listed test files, run one at a
time, pass; the two `e2e/scenarios/*/seed/.blackhole/config.json` seeds (they set only `mode`,
`consumer_gate_ready`, `ac_tag_pattern`) are unchanged.

### T5. Usage rates (group 5)

- `scripts/lib/usage-budget.ts:99,120-125`: `rates` block comes from `DEFAULT_USAGE_BUDGET.rates`
  (56); `section(block, 'rates')` goes. Consumers at `usage-budget.ts` 204-217, 250 and
  `catchup.ts:179-180` already read the resolved object.
- Tests: `usage-budget.test.ts` (many: rewrite the rate-override cases to build a
  `UsageBudgetConfig` literal with custom `rates` and pass it to the pure function under test),
  `launch-summary.test.ts:279-281`, `campaign-status.test.ts:1145,1151`,
  `scripts/usage-budget.test.ts:234`.
- Template rows 143-146 removed; retired list: 4 leaves plus parent `usage_budget.rates`.
- Resolved (owner, 2026-12-07): `usage_budget.rates.*` stay configurable (monorepo calibrates them). T5 is dropped; only `peer_floor` (T6) leaves the usage_budget block.

Acceptance: `bun test scripts/lib/usage-budget.test.ts scripts/usage-budget.test.ts` passes;
`resolveUsageBudget({ usage_budget: { rates: { worker_pct_per_hour: 99 } } })` deep-equals
`resolveUsageBudget({})` in a new test.

### T6. Peer floor (group 6)

- `usage-budget.ts:129`: `peer_floor` is `DEFAULT_USAGE_BUDGET.coordination.peer_floor` (1). Display
  at `launch-summary.ts:274-280`, `run-state.ts:158-160`, `types.ts:559-560` keeps reading the
  resolved object (no change expected beyond the reader).
- Keep `usage_budget.coordination.role` and `manager_session` (template rows 147-148).
- Tests: `usage-budget.test.ts:130,178`, `launch-summary.test.ts:279,282`,
  `launch-config-rows.test.ts:65`, `run-state.test.ts:72` (these set `peer_floor` to prove display;
  build the resolved settings object instead).
- Prose: `src/references/multitask-mode.md:147,196,205,209,210,229,234,240` stop describing a
  configurable floor and state the fixed value by reference to `DEFAULT_USAGE_BUDGET` rather than
  restating the number where it is already stated once.
- Template row 149 removed; retired list: `usage_budget.coordination.peer_floor`.

Acceptance: `bun test scripts/lib/campaign-status/run-state.test.ts scripts/lib/campaign-status/launch-summary.test.ts`
passes; `rg -n "peer_floor" src` hits only prose that names the fixed constant, none that says
"configure".

### T7. CI queue allowance (group 7)

- `scripts/lib/ci-capacity-reader.ts:8,19,94`: `CiCapacityConfig` drops `queue_allowance`; line 94
  emits `DEFAULT_QUEUE_ALLOWANCE` into the reading. KEEP the `queue_allowance` field of the
  `--ci-capacity` reading (`ci-capacity.ts:13,30-39,71`, `scripts/ci-capacity-read.ts:10`,
  `scripts/usage-budget.ts:38`): it is runtime data, not config.
- Tests: `ci-capacity-reader.test.ts`, `ci-capacity.test.ts:45-62,111`,
  `launch-config-rows.test.ts:68,288,306`.
- Template row 155 removed (keep `enabled`, `lanes`; reword the block row's sub-key list); retired
  list: `ci_capacity.queue_allowance`.

Acceptance: `bun test scripts/lib/ci-capacity-reader.test.ts scripts/lib/ci-capacity.test.ts` passes;
a reading JSON with `"queue_allowance": 3` passed to `--ci-capacity` is still honoured (existing
`ci-capacity.test.ts` case stays green).

### T8. Claim lease (group 8)

- `scripts/lib/lane.ts:24-32` `readLaneConfig` drops the lease read and `LaneConfig` loses the field
  (or returns the constant: pick whichever leaves fewer unused members; no unused field, V-YAGNI);
  `scripts/lib/catchup.ts:19,27,63` drops `claim_lease_hours` from `CatchupConfig` and its `pick`.
  Consumers `claim.ts:47`, `forge-sync.ts:131`, `lib/forge-sync.ts:279`, `backlog-hygiene.ts:81,137`,
  `forge-adapter/claim.ts:49` use `DEFAULT_CLAIM_LEASE_HOURS`. KEEP `claim.ts --lease-hours`
  (precedence: flag, else constant).
- Do NOT add `claim_lease_hours` to `REMOVED_CATCHUP_KEYS` (that list throws); add it only to
  `retired-config-keys.json`.
- Tests: `claim.test.ts:36`, `lane.test.ts:30`, `catchup.test.ts:18-40`,
  `launch-config-rows.test.ts:287`, `verify.config-registration.test.ts:111`,
  `lane-claim-docs.test.ts:25`.
- Prose: `forge-sync.md:55,511`, `orchestrator-dispatch.md:365`; template row 163 removed.

Acceptance: `bun test scripts/claim.test.ts scripts/lib/lane.test.ts scripts/lib/catchup.test.ts`
passes; `claim.ts --lease-hours 2` still yields a 2 h lease; a legacy `catchup.claim_lease_hours: 99`
loads and the lease is 24.

### T9. Close-out

- `config-template.md` § Retired config keys: add one entry per group naming the module constant
  that now holds the value (pointer, not a copied number, V-DRY-04); update the template's
  `retired-config-keys.json` cross-reference.
- `bun run build` (regenerates the committed build trees) and commit the output.
- `bun run scripts/generate-doc-index.ts --write` so this plan and any touched doc keep a
  `documentation/INDEX.md` row (V-DOCHEALTH-02).
- Final proof set (see Sprint Contract), one push, read CI on the pushed head.

Acceptance: CI on the final head green; PR body carries `Closes #2037`, `## Proof` with the CI job
names and statuses, and `## Blast-Radius Evidence` with the executed lines below.

## Critical Files

| File | Change | Group |
|------|--------|-------|
| `src/references/retired-config-keys.json` | append 28 leaves + parents `resource_policy.gate`, `resource_policy.gh_budget`, `usage_budget.rates` | all |
| `src/references/config-template.md` | remove rows 100-108, 119-124, 128-135, 143-146, 149, 155, 163; reword block rows 95, 152; add § Retired config keys entries | all |
| `scripts/lib/resource-gate.ts`, `scripts/resource-gate.ts` | drop resolver | 1 |
| `scripts/lib/pace-gate.ts`, `scripts/pace-gate.ts`, `lib/campaign-status/budget.ts`, `lib/usage-source.ts` | drop resolver | 2 |
| `scripts/lib/gh-budget.ts`, `scripts/gh-budget.ts` | drop resolver + dead validation | 3 |
| `scripts/lib/campaign-status/launch-config-rows.ts`, `types.ts` | constants instead of resolvers | 1, 2, 7 |
| `scripts/lib/pr-sizing.ts` | ignore retired keys, keep typo rejection | 4 |
| `scripts/lib/usage-budget.ts` | rates, peer_floor from `DEFAULT_USAGE_BUDGET` | 5, 6 |
| `scripts/lib/ci-capacity-reader.ts` | queue_allowance from constant | 7 |
| `scripts/lib/lane.ts`, `scripts/lib/catchup.ts` | lease from constant | 8 |
| `scripts/legacy-config-retired-keys.test.ts` | extended RED harness | T0 |
| `src/references/{status-page,run-context,phase-catchup,worker-schemas,multitask-mode,forge-sync,orchestrator-dispatch}.md` | prose that names retired keys | 2, 4, 6, 8 |
| committed build trees | regenerated by `bun run build` | T9 |

## Codebase Conventions

| Touchpoint | Convention | Source | Required by |
|------------|------------|--------|-------------|
| Retiring a config key | list it in `retired-config-keys.json`, remove its template row, keep the reader on a module default constant; a legacy key is ignored, never rejected | `scripts/lib/config-defaults.ts:1-8` (header), `scripts/legacy-config-retired-keys.test.ts:11-14` | V-INT-01, V-INT-04 |
| V-CONFIG-04 scan | lexical substring on the dotted key over `src`, `scripts`, `rules`, `agents` (non-test, excluding the template and the list); a template-built path (`` `resource_policy.gate.${key}` ``) evades it, so acceptance carries an explicit `rg` | `scripts/checks/retired-config-keys.check.ts:9-12,26-44` | V-INT-01 |
| Loud rejection list | `REMOVED_CATCHUP_KEYS` throws; do not reuse for these keys | `scripts/lib/catchup.ts:35-39` | V-INT-03 (no third variant) |
| Unknown-key strictness for a live block | `rejectUnknown` with the full key path; retired names added to the accepted set, typos still throw | `scripts/lib/pr-sizing.ts:69-72,103` | V-INT-01 |
| Reader seam in tests | pure functions take a resolved object (`sizing`, `UsageBudgetConfig`); tests inject objects instead of writing config files | `scripts/lib/pr-sizing.ts` `checkUnitSize(..., sizing)` callers | V-TEST-05 |
| Atomic state write | not touched by this plan | `blackhole-state.md` § Write protocol | n/a |
| Comment discipline | no issue/PR numbers in source comments; rationale once at the constant | `mercure-implementation-rules.md` § Comment Discipline | V-DOC-05, V-DOC-06 |
| Build outputs | edit `src/` and `scripts/`, run `bun run build`, commit regenerated trees | `blackhole-protocol.md` § Campaign state vs. agent handoff dirs | V-TREE-01 |

## Dependency Blast-Radius

| Changed File | Downstream Consumers | Blast Radius |
|--------------|----------------------|-------------|
| `scripts/lib/pr-sizing.ts` | `wave-group.ts`, `unit-size.ts`, `group-plan.ts`, `batch-verify.ts`, `doctor.ts:185`, `epic-milestones.ts:33`, `group-check.ts:19`, `merge-batch.ts:74`, `overview.ts:112`, `plan-quality-gate.ts:41`, `wave-plan.ts:71` | MEDIUM (public shape `PrSizing` unchanged) |
| `scripts/lib/usage-budget.ts` | `catchup.ts`, `usage-budget.ts` CLI, `launch-summary.ts`, `run-state.ts`, status surfaces | MEDIUM |
| `scripts/lib/pace-gate.ts` | `pace-gate.ts` CLI, `budget.ts:180`, `usage-source.ts:201`, `launch-config-rows.ts` | MEDIUM |
| `scripts/lib/lane.ts` | `claim.ts`, `forge-sync.ts`, `backlog-hygiene.ts`, `campaign-status.ts:613`, `report.ts:353`, `merged-branch-cleanup.ts`, `phase-label.ts` | MEDIUM (only the lease field changes; `lane` stays) |
| `scripts/lib/resource-gate.ts`, `gh-budget.ts`, `ci-capacity-reader.ts` | one CLI each plus `launch-config-rows.ts` | LOW |

**Overall blast radius**: MEDIUM (no exported behaviour changes for a config that sets none of the 28 keys).

## Blast Radius

| Surface | Outside the diff | Why it matters |
|---------|------------------|----------------|
| Callers | none beyond the table above; resolvers `resolve{ResourceGate,PaceGate,GhBudget}Thresholds` are only called from files in the plan (grep of `scripts` run, 7 call sites: `resource-gate.ts:33`, `pace-gate.ts:51`, `gh-budget.ts:37`, `budget.ts:180`, `usage-source.ts:201`, `launch-config-rows.ts:79,86`) | a missed caller fails typecheck once the resolver is deleted |
| Consumers | installed plugin cache `~/.claude/plugins/cache/<marketplace>/blackhole/<version>/` (version-keyed; picks the change up at the next version cut, `at-cut`) | old cache keeps reading config until refreshed; both behaviours are safe for a config that sets none of the keys |
| Config | live `config.json` files: `perso/blackhole`, `ai/mercure`, `ai/workflows`, `sslcert/ssl-management` set none of the 28 keys; **`perso/monorepo/.blackhole/config.json` (and its worktree copy `perso/worktrees/monorepo-6834/.blackhole/config.json`) sets `resource_policy.pace.stop_pct` and all four `usage_budget.rates.*`** | the audit covered four configs and missed the fifth; behaviour of that campaign changes (see markers in T2, T5) |
| Data | none (no migration; `queue.json`, ledger untouched) | n/a |
| CI | `verify` runs V-CONFIG-02/03/04 and the doc-health checks; build-tree drift (V-TREE-01) if `bun run build` output is not committed | CI-first: pushed head is the evidence |

**Safety fact** (executed, 2026-12-07, search over the four configs the audit named for every leaf
key name plus the block names `gate`, `pace`, `gh_budget`, `ci_capacity`, `catchup`, `weights`,
`size_loc`, `rates`): matches were only `max_issues_per_wave` (`ai/mercure`, line 35, a different
key) and the `coordination` block headers (`ai/mercure` line 138, `perso/blackhole` line 126); no
line sets any of the 28 keys. The same search over `perso/monorepo/.blackhole/config.json` found
`resource_policy.pace.stop_pct: 100` (line 66) and the four `usage_budget.rates.*` (lines 113-116),
which is why T2 and T5 carry clarification markers. The implementer re-runs this as
`jq` over the five configs and quotes the output in `## Blast-Radius Evidence`:

```
for f in <the four named configs> perso/monorepo/.blackhole/config.json; do
  jq -r --arg f "$f" '[paths(scalars) | map(tostring) | join(".")]
    | map(select(test("^(resource_policy\\.(gate|gh_budget)\\.|resource_policy\\.pace\\.(max_age_seconds|stop_pct|throttle_pct|throttle_ratio|scale_up_ratio)$|wave_scheduling\\.pr_sizing\\.(max_|join_|mean_|weights|size_loc)|usage_budget\\.rates\\.|usage_budget\\.coordination\\.peer_floor$|ci_capacity\\.queue_allowance$|catchup\\.claim_lease_hours$)")))
    | "\($f): \(length) retired keys set \(.)"' "$f"
done
```

Expected: `0` for the four named configs, `5` for monorepo (`pace.stop_pct` plus four rates) until the
owner answers the T2/T5 markers.

## Edge Cases & Boundary Conditions

| Boundary Type | Scenario | Acceptance Criterion |
|---------------|----------|---------------------|
| Legacy value of wrong type | retired key written as a string or `null` | config loads, no throw, row reads the default (existing `withRetiredKeys` fixture) |
| Retired parent as scalar | `resource_policy.gate: "legacy"` | loads (`scalarParents` path of the legacy test) |
| `pr_sizing` typo beside a retired key | `{ max_loc: 1, max_locc: 2 }` | throws on `max_locc` only, with the full key path |
| `pr_sizing.weights` non-object | `weights: 5` | ignored, defaults used |
| Partially retired block | `ci_capacity: { enabled: true, lanes: ["x"], queue_allowance: 9 }` | `enabled` and `lanes` honoured, `queue_allowance` ignored in the config reader, still honoured when it arrives in the `--ci-capacity` JSON |
| Flag precedence | `claim.ts --lease-hours 2` with legacy `claim_lease_hours: 99` | lease is 2 h |
| Validation that vanished | `gh_budget` range/order check had no remaining input to validate | no dead validator left; `DEFAULT_GH_BUDGET` asserted `0 < stop < back_off <= 100` once in a test |

## Stop Conditions

> On encountering any condition below, halt and report rather than improvising.

1. **Scope drift**: if retiring a key requires editing a file not in Critical Files (for example a
   consumer repo's `config.json`), halt and report.
2. **Open markers**: if the owner has not answered the T2 or T5 marker, finish the other groups and
   leave those 5 keys (`resource_policy.pace.stop_pct`, the four `usage_budget.rates.*`) un-retired
   with their readers and template rows intact; do not retire them silently.
3. **Test regression**: a pre-existing test fails for a reason outside the retired-key behaviour
   (for example a launch-summary fixture other than `:9` and `:14` changes): halt, do not edit the
   fixture to match.
4. **Lexical scan fights the design**: if V-CONFIG-04 forces an allowlist entry in
   `retired-config-keys.json` for a live reader, halt: that means a reader still consults config.
5. **CI red twice** on the same job after targeted fixes: halt and report the job log excerpt.

## Agent-Asset Ripple

| Asset file | Type of update | Why |
|------------|----------------|-----|
| `src/references/multitask-mode.md` | wording | describes `peer_floor` as configurable |
| `src/references/status-page.md`, `run-context.md`, `phase-catchup.md`, `worker-schemas.md`, `forge-sync.md`, `orchestrator-dispatch.md` | wording | name retired keys |
| `src/references/config-template.md` | rows + § Retired config keys | SSOT for the field table |
| `documentation/INDEX.md` | regenerated row for this plan | V-DOCHEALTH-02 |

## Sprint Contract

### Machine-verifiable
- [ ] RED evidence: the new legacy-config tests fail on `origin/main` readers (quote test names), pass at the end.
- [ ] Per group, single focused test files pass through `with-test-lock` (files named in T1-T8).
- [ ] `bun run scripts/checks/retired-config-keys.check.ts` (V-CONFIG-04), `config-registration.check.ts` (V-CONFIG-02), `status-coverage.check.ts` (V-CONFIG-03) exit 0, run once locally, then confirmed in CI.
- [ ] Reader proof, no reader left: `rg -n -F -e "resource_policy.gate" -e "resource_policy.gh_budget" -e "usage_budget.rates" -e "peer_floor" -e "queue_allowance" -e "claim_lease_hours" src scripts rules agents --glob '!**/*.test.ts' --glob '!src/references/retired-config-keys.json' --glob '!src/references/config-template.md'` returns only: the `queue_allowance` runtime-reading field in `ci-capacity.ts`, `ci-capacity-read.ts`, `usage-budget.ts` CLI comment, the `peer_floor` resolved-object field, and the `--lease-hours` flag text. Every remaining line is classified in the PR body.
- [ ] Template-built paths grep: `rg -n '`(resource_policy|wave_scheduling\.pr_sizing|usage_budget)\.[a-z_.]*\$\{' scripts` shows no template-literal key path for a retired key.
- [ ] `rg -n "pace\.(max_age_seconds|stop_pct|throttle_pct|throttle_ratio|scale_up_ratio)" src scripts --glob '!**/*.test.ts' --glob '!src/references/retired-config-keys.json' --glob '!src/references/config-template.md'` returns no line.
- [ ] Pilot head CI green before T4 starts; final head CI green (quote job names and statuses).
- [ ] `bun run build` produces no uncommitted diff; `bun run scripts/generate-doc-index.ts --check` passes (CI).
- [ ] The `jq` safety-fact script output quoted in the PR body.

### Human-verifiable
- [x] Owner answered the T2 and T5 markers (2026-12-07): keep `pace.stop_pct` and the four `usage_budget.rates.*`.
- [ ] Launch summary on a legacy config (`bun run scripts/campaign-status.ts --launch`, one run) reads the same rows as on a clean config.

## Execution Strategy

**Pattern**: Sequential (pilot gate between T3b and T4); groups 4-8 are independent files but share
`retired-config-keys.json`, `config-template.md` and `launch-config-rows.ts`, so they stay serial to
avoid conflicts and to keep test load at one runner (resource-frugal rules).

| Agent | Task(s) | Model | Delegation Contract |
|-------|---------|-------|---------------------|
| `blackhole:implementer` | T0-T3b (pilot) | sonnet | **Objective**: retire groups 1-3 per this plan, RED first. **Output format**: commits on `blackhole/issue-2037`, pilot CI result quoted. **Scope**: files in Critical Files for groups 1-3 only; read-only elsewhere. **Tool guidance**: Grep over shell walks; local runs limited to single focused test files and the three config checks via `with-test-lock`; never the full suite (CI runs it); no issue numbers in source comments. **Stop condition**: pilot head CI green, or Stop Condition 5. |
| `blackhole:implementer` | T4-T9 | sonnet | **Objective**: retire groups 4-8 and close out. **Output format**: commits plus PR body with Proof and Blast-Radius Evidence. **Scope**: Critical Files for groups 4-8, build trees, `documentation/INDEX.md`. **Tool guidance**: same as above; one push per review round. **Stop condition**: final head CI green and the markers answered or the 5 held keys left in place per Stop Condition 2. |

**Parallelization**: none; one implementation track at a time (workstation rule), a review may
overlap the next push.

Estimated effort: pilot about 2 h (three readers, template, tests, one CI round); groups 4-8 about
3-4 h (pr_sizing test rewrites dominate); close-out and CI rounds about 1 h.

## Plan Quality Gate

| Check | Result |
|-------|--------|
| 1. Measurable acceptance criteria per task (BLOCKING) | pass: every task T0-T9 carries a command and expected result |
| 2-7 (advisory) | scope, ordering and risk covered; effort estimated; edge cases tabled; Stop Conditions present (HIGH risk: consumer behaviour change in monorepo) |
| 8. `## Codebase Conventions` at integration touchpoints (BLOCKING) | pass: populated above |
| Markers | 2 of 3 allowed (T2, T5) |
