---
type: plan
summary: "Plan for issue 2432: add the status-page-stale e2e scenario seeding a far-past refreshed_at so the overview golden shows state_kind stale, tagged behaviour:status.stale-state"
status: archived
outcome: implemented
review_trigger: "on issue-close #2432"
created: 2026-12-15
last_updated: 2026-12-15
related:
  - documentation/runbooks/e2e-suite.md
---

# Plan - Issue #2432

## Objective

Add one e2e scenario, `status-page-stale`, that runs `campaign-status --data` against a queue whose
`refreshed_at` is far in the past and goldens `overview.json` showing `state_kind: stale`. This is the stale half
of regression #1127; the three existing status-page scenarios seed `refreshed_at: 2999-01-01T00:00:00Z`, so none
can ever reach `stale`. Part of #1244 (S4a-2).

The seed reuses `status-page-held-only` verbatim except `refreshed_at`. Its underlying state is
`waiting_on_you` (a held PR), so the golden proves `stale` overrides a live underlying state
(`computeState` in `scripts/lib/campaign-status/report.ts`: `kind: stale ? 'stale' : underlying`), and the
only input that differs from the held-only golden is the clock seed.

**Clock-dependence finding (read from source, nothing run):** the age (`stateAgeHours`, `stale_hours`,
the "state last written Nh ago" reason) is computed against the real clock but never reaches the four golden
datasets. `overviewRow` (`scripts/lib/campaign-status/data.ts`) emits `state_kind`, `last_activity_at`,
`stale_after_hours` (the constant `STALE_AFTER_HOURS = 2`) and `generated_at`; it does not emit `stale_hours`
or `reason`. `last_activity_at` and `generated_at` are ISO timestamps that `normalize()`
(`scripts/lib/e2e/normalize.ts`) already maps to `<ts>`, exactly as in the held-only golden. `moves`,
`board` and `blockers` carry no age: the only `stale` consumers outside `report.ts` are the HTML banner and the
`stale_state` alert (text dashboard), neither of which is a golden. `buildHeadline` has no checkpoint here, so
the headline is the generated count line. Result: no exclusion or normalisation is needed and no other golden
is weakened. 2000-01-01 is far beyond the 2 h threshold at any real clock, so `stale` is deterministic.

Pareto (Step 5): the issue states `gain=3 effort=2 priority=27` (under the 30 knee). Re-scored here:
Gain 4 (it is the only coverage of the stale banner state, which already regressed once as #1127, and it adds
a covered behaviour unit), Effort 2 (one copied scenario plus two doc lines), Priority 4 x (11 - 2) = 36, at
or above the knee; planned. The orchestrator had already routed it (R-00368).

## Touch-Paths

- `e2e/scenarios/status-page-stale/scenario.json`
- `e2e/scenarios/status-page-stale/seed/.blackhole/queue.json`
- `e2e/scenarios/status-page-stale/seed/.blackhole/config.json`
- `e2e/scenarios/status-page-stale/seed/.blackhole/findings-ledger.json`
- `e2e/scenarios/status-page-stale/seed/forge.json`
- `e2e/scenarios/status-page-stale/golden/outputs.json`
- `e2e/scenarios/status-page-stale/golden/queue.json`
- `e2e/scenarios/status-page-stale/golden/trace.json`
- `e2e/scenarios/status-page-stale/golden/forge-writes.jsonl`
- `e2e/behaviours.md` (one new `status.stale-state` row)
- `documentation/runbooks/e2e-suite.md` (the "Three status-page scenarios" bullet)

Not touched: `e2e/coverage-baseline.json` (the new behaviour unit is covered by the same PR that adds it, so it
never enters `uncovered`; the baseline stays byte-identical, which satisfies "only shrinks"; no
`--write-baseline`), `scripts/**`, `.github/workflows/**`. No build source or mirrored script is touched, so no
generated dist tree changes (`scripts/lib/build/targets.ts` is the SSOT; CI's V-BUILD gate confirms).

## Documentation Impact

- `e2e/behaviours.md`: new row `status.stale-state | the status page reports state_kind stale when no state
  write is recent, even while an item waits on you`. The row id must match `behaviourIds`' pattern
  (`scripts/lib/e2e/coverage.ts`) and be the tag `behaviour:status.stale-state`.
- `documentation/runbooks/e2e-suite.md` line 137: "Three status-page scenarios (...)" becomes four and names
  `status-page-stale` with its distinguishing seed (`refreshed_at` in the past).
- No new `documentation/` file apart from the staged durable plan; search-before-write: the runbook and
  behaviour catalogue already cover the suite.

## Codebase Conventions

- **Golden hygiene** (`documentation/runbooks/e2e-suite.md` § Golden hygiene; `scripts/checks/e2e-golden-hygiene.check.ts`):
  no ISO-8601 timestamp, 40-hex sha or `/tmp/` `/home/` `/Users/` path in any `golden/*` line. Timestamps appear
  as `<ts>`, the repo path as `<repo>`. The seed's `2000-01-01T00:00:00Z` lives only under `seed/`, never in a golden.
- **Goldens are CI-derived, not run locally** (owner rule, issue AC3): author the four golden files as the
  reasoned copy below; if CI's first run differs, adopt the printed actual output of the failing golden diff
  verbatim, never hand-tune it. No local `bun run e2e`.
- **`Golden:` PR-body line** (`scripts/pr-lint.sh`, `missingGoldenLines` in `scripts/lib/e2e/golden.ts`): the PR
  body carries `Golden: status-page-stale — new scenario: a past refreshed_at makes the overview report state_kind stale`.
  Plus `Closes #2432` (#1244 is the parent epic; do not close it).
- **Tags live on `assert[]` entries** that carry a `golden` (`collectTags`): `{"golden": "outputs.json", "covers": ["behaviour:status.stale-state"]}`; never `covers` on the scenario.
- **JSON reads**: any script or test added reads JSON via `readJsonFile` (`scripts/lib/fs.ts`); this plan adds none (data-only scenario).
- **Build mirrors**: none of the Touch-Paths is a build source or mirrored script; do not hand-enumerate dist trees.
- **Scenario shape**: copy `status-page-held-only` (`scenario.json` step `campaign-status --data .blackhole/.tmp/status-data`,
  `expect_exit: 0`, four `outputs`, `forge: github`, `repo: acme/widgets`); change only `id`, the queue's
  `refreshed_at`, and the `covers` tag.

## Task Breakdown

- [ ] **T1 Scenario files**: copy `e2e/scenarios/status-page-held-only/` to `e2e/scenarios/status-page-stale/`
  (`scenario.json`, all of `seed/`, all of `golden/`); in the copy set `scenario.json` `id` to `status-page-stale`,
  seed `queue.json` `refreshed_at` to `"2000-01-01T00:00:00Z"` (`campaign_started_at` stays `2025-12-01T00:00:00Z`),
  and the single `assert` entry to `{"golden": "outputs.json", "covers": ["behaviour:status.stale-state"]}`.
  — **AC**: `diff -r` of the two scenario dirs differs only in `scenario.json` (`id`, `covers`), `seed/.blackhole/queue.json` (`refreshed_at`) and `golden/outputs.json` (T2); the new `scenario.json` parses as JSON and its `assert[0].covers` is exactly `["behaviour:status.stale-state"]`.
- [ ] **T2 Reasoned golden**: in `golden/outputs.json` the `overview.json` row is the held-only row with
  `"state_kind": "stale"` (was `"waiting_on_you"`); every other key and the `moves`, `board` and `blockers` datasets
  are unchanged (`headline` stays `"0 of 1 done; 1 item waits on you, 1 in review."`, `last_activity_at` and
  `generated_at` stay `"<ts>"`, `stale_after_hours` stays `2`). `golden/queue.json` stays `refreshed_at: "<ts>"`;
  `golden/trace.json` and the empty `golden/forge-writes.jsonl` are copied unchanged.
  — **AC**: `grep -c '"state_kind": "stale"' e2e/scenarios/status-page-stale/golden/outputs.json` is `1`, and `grep -rEn '[0-9]{4}-[0-9]{2}-[0-9]{2}T|[0-9a-f]{40}|/home/|/tmp/' e2e/scenarios/status-page-stale/golden` prints nothing (the golden-hygiene check passes in CI).
- [ ] **T3 Catalogue and runbook**: add the `status.stale-state` row after `status.held-pr-waiting-on-you` in
  `e2e/behaviours.md`; update the runbook bullet to four status-page scenarios naming `status-page-stale`.
  — **AC**: CI `bun run verify` coverage report counts `behaviour:status.stale-state` as covered and reports no dangling or malformed tag (`collectTags` problems empty); `git diff --stat -- e2e/coverage-baseline.json` is empty.
- [ ] **T4 CI confirmation**: push once; read the `e2e` job.
  — **AC**: the job shows `status-page-stale` passing; if its golden diff fails, the printed actual `outputs.json` replaces the reasoned one (kept to the single `state_kind` delta, otherwise stop and investigate, the clock-dependence finding above would be wrong).

## Execution Strategy & Stop Conditions

- If CI's actual `overview.json` differs from the held-only row in any key other than `state_kind`, stop and report: the clock-independence finding is wrong and the scenario needs a normaliser change in `scripts/lib/e2e/normalize.ts`, which is out of this plan's Touch-Paths.
- If the hygiene check flags a golden line, revert that line to its `<ts>`/`<repo>` placeholder form and abort adopting the actual output until `normalize.ts` is fixed.
- If `e2e/coverage-baseline.json` shows any diff, revert it; the baseline must not change.

## Sprint Contract

Done when: the four tasks' ACs hold, the PR body carries `Closes #2432` and the `Golden:` line, and CI is green on the pushed head.
