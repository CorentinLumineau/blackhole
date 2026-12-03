---
type: plan
summary: "Budget GitHub REST calls: playbook rules against tight gh run watch and a gh-budget rate-limit gate in the spawn-round gates"
status: archived
outcome: implemented
review_trigger: "on issue-close #1846"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1846

## Objective
Agents that wait on CI or scan runs must not drain the account's 5,000/h GitHub REST budget (monorepo #6578: `gh run watch` at its 3 s default across several runs plus a 1,000-run scan starved a CI autoscaler for 17 minutes). Deliver (a) playbook rules that forbid a tight `gh run watch` and N-call bulk scans, and (b) a GitHub REST budget gate, `scripts/gh-budget.ts`, that reads the free `gh api rate_limit` and returns GO / BACK-OFF (< 30% remaining) / STOP (< 10% remaining), wired into the spawn-round gates beside `pace-gate.ts` and `usage-budget.ts`. The gate is fail-open (`unavailable` on any read failure) and only ever lowers or pauses work.

Pareto: Gain 7, Effort 4, Priority = 7 x (11 - 4) = 49 (>= 30, proceed).

## Touch-Paths
- `scripts/lib/gh-budget.ts` (new: pure `parseRateLimit` and `evaluateGhBudget`)
- `scripts/lib/gh-budget.test.ts` (new, written first)
- `scripts/gh-budget.ts` (new CLI: `--rate '<json>'` optional, else runs `gh api rate_limit`; `--back-off-pct` default 30, `--stop-pct` default 10, `--now`)
- `src/references/orchestrator-runtime.md` (Spawn step 1: GitHub budget gate row set; Spawn step 3: record verdict in the round log via existing `--usage`-style note only if trivial, else no change)
- `src/references/phase-loop.md` (Merge protocol step 2: CI-wait rule)
- `src/references/merge-gate.md` (§ CI-wait poller contract: interval 60 s becomes 120 s; add the budget rule)
- `src/references/claude-code-native.md` (§ Per-harness mapping, Claude Code row: one sentence, only if the row already describes CI waiting; otherwise untouched)
- `src/references/hunt/ci.md` (bulk-analysis rule: no N REST calls over many runs; use one cached export)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

No `contributor-contract.json` exists in this repo and no touch-path is owner-gated. Not touched, to avoid hot-file collisions: `scripts/lib/build/facts.ts`, `src/references/blackhole-vcodes.md`, `src/references/config-template.md`.

## Documentation Impact
None beyond the playbooks above. `docs_impact` is satisfied by the `src/references/*.md` edits themselves; no `documentation/` page describes the spawn-round gate list (checked: `grep -rn "usage-budget" documentation/reference` returns nothing).

## Codebase Conventions
- CLI scripts under `scripts/` parse argv with `parseFlags` from `scripts/lib/argv-flags.ts` (V-ARGV-01 pattern), print one verdict JSON on stdout, exit 0 on any verdict and 2 on bad usage; model on `scripts/pace-gate.ts` (`scripts/pace-gate.ts:21-31`).
- Pure evaluators live in `scripts/lib/` with a sibling `*.test.ts` (`scripts/lib/pace-gate.ts`, `scripts/lib/rate-limit-cache.ts`); CLI tests spawn `bun run <cli>` with `--now` (`scripts/usage-budget.test.ts:12-22`).
- Fail-open convention: a gate that cannot read its source returns `unavailable` with a reason and the round keeps its planned batch (`orchestrator-runtime.md` Spawn step 1 table).
- Playbook prose runs scripts by source path `bun run scripts/<file>.ts`, never a `package.json` alias (V-INVOKE-01).
- No new config block: thresholds are CLI flags with defaults, so no `config-template.md` registration (V-CONFIG-02) or status-page coverage row (V-CONFIG-03) is needed (V-YAGNI-01).
- Data-structure citation: the `gh api rate_limit` payload is `{"resources": {"core": {"limit", "remaining", "reset", "used"}, ...}, "rate": {...}}`; `reset` is epoch seconds. The evaluator reads `resources.core` and falls back to the top-level `rate` object; a fixture with both shapes is in the test.

## Task Steps
1. Write `scripts/lib/gh-budget.test.ts` first. **AC**: cases cover remaining 100% => GO; 29% => BACK-OFF; 9% => STOP with `wake_at` equal to `core.reset`; `limit` 0 or malformed JSON or missing `core` => `unavailable` with a non-empty reason; both payload shapes (`resources.core`, top-level `rate`) parse; custom `backOffPct`/`stopPct` thresholds honoured; boundary exactly 30% => GO and exactly 10% => BACK-OFF (strictly-below rule).
2. Implement `scripts/lib/gh-budget.ts`. **AC**: exports `evaluateGhBudget(reading, now, thresholds)` returning `{verdict, remaining, limit, remaining_pct, resets_at, wake_at, reasons}`; pure (no I/O, no `Date.now()`); a `STOP` verdict carries `wake_at` = reset epoch, others `null`.
3. Implement `scripts/gh-budget.ts`. **AC**: with `--rate '<json>'` it never shells out; without it, it runs `gh api rate_limit` once (free endpoint, one call) and any non-zero exit or unparsable output prints verdict `unavailable` with the reason on stderr and exits 0; bad flags exit 2; `--help` style usage line matches `pace-gate.ts`'s shape.
4. Wire the gate into `src/references/orchestrator-runtime.md` Spawn step 1 (GitHub forge only). **AC**: the section names `bun run scripts/gh-budget.ts`, and a verdict table states: `GO` no cut; `unavailable` no cut, log reason; `BACK-OFF` target at most one worker, no bulk scans or forge sweeps this round, waits use the longest poll interval; `STOP` spawn nothing, let in-flight workers finish, pause until `wake_at` as a pause, never a failure (no `failed`/`blocked`, no ledger row, no retry counter bump). Round target remains the smallest of all gates.
5. CI-wait playbooks. **AC**: `phase-loop.md` Merge protocol step 2 and `merge-gate.md` § CI-wait poller contract each state "never `gh run watch` without `--interval` of at least 120; prefer one status read per turn or a detached poll of at least 120 s"; the poll interval line in `merge-gate.md` reads 120s; `grep -rn "gh run watch" src/references` returns only lines that carry the 120 s floor.
6. Bulk-analysis rule in `src/references/hunt/ci.md` (and a one-line pointer in `phase-loop.md` step 2 if no better home). **AC**: states that job or run waits over many runs go through one cached export or a workflow, not N REST calls, and that a bulk scan is skipped when the gh-budget verdict is `BACK-OFF` or `STOP`.
7. Regenerate and verify. **AC** (CI only, no local tests per owner rule): `bun run build` run once so committed generated trees match `src/`; the pushed head is green on `verify` (includes V-INVOKE-01, V-ARGV-01 if the new CLI is on its allowlist, content-gate budgets for `orchestrator-runtime.md`).

## Quality Notes
- `orchestrator-runtime.md` is a content-gated file (V-CONTENTGATE-01): keep the added gate text compact (one table plus about 6 lines). If its section ceiling would be exceeded, put the verdict table in `src/references/` page that already owns pacing detail rather than raising a ceiling.
- V-ARGV-01's allowlist is a closed 15-path list: the new CLI is not on it, so using `parseFlags` is a convention, not a check requirement; do not edit the allowlist.
- Excluded on purpose (V-YAGNI-01): a `gh_budget` config block, a status-page row, a ledger of API calls made, and a consumer `scripts/gh-budget.sh` (that lives in monorepo #6580).
