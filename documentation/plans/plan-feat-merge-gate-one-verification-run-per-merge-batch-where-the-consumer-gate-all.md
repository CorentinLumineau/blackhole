---
type: plan
summary: "Opt-in batched verification at the merge gate: one consumer run per merge batch with per-PR fallback"
status: archived
outcome: implemented
review_trigger: "on issue-close #1853"
created: 2026-12-03
last_updated: 2026-12-03
related: []
---

# Plan - Issue #1853

## Objective
Opt-in batched verification at the merge gate (child of #1679). When `wave_scheduling.pr_sizing.batch_verify` and `batch_gate_allows` are both `true` and two or more PRs are merge-ready together, the consumer verification runs once on a throwaway integration of the batch instead of once per PR. Green merges every member. Red falls back to per-PR verification, names each failing PR, and still merges the passing ones. Either key absent or `false` leaves behaviour identical to today. Pareto: Gain 6, Effort 5, Priority 36 (>= 30).

Design decisions (router flagged `needs_design`; settled here, no ADR, no existing ADR reversed; the parent design is `.blackhole/plans/issue-1679-design.md`):
1. **Two booleans, flat under `pr_sizing`**, `batch_verify` (the owner's opt-in) and `batch_gate_allows` (the consumer attests its gate tolerates a combined run). The plugin cannot inspect consumer CI, so the second is declared, mirroring `consumer_gate_ready`. Both default `false`. They are independent of `mode` and of `PR_SIZING_ENGINE_ACTIVE`: batching does not need the grouping engine.
2. **Pure core, injected verdicts.** `scripts/lib/merge-gate/batch-verify.ts` decides eligibility and settles verdicts; the orchestrator performs the git and CI work and passes verdicts in. Same split as `ci-verdict.ts` and `merge-risk.ts`.
3. **Fallback, not bisection.** A red batch re-verifies every member singly. Linear, simple and deterministic, and it attributes the failing PR directly (V-KISS-01). The strongest case for real bisection is O(log n) runs for one bad PR in a large batch; it loses because batches are small (members must all be merge-ready now, typically 2 to 5) and bisection needs extra throwaway branches. Revisit if batch sizes grow.
4. **Stale-verdict guard.** A green batch is valid only for the exact member head SHAs it ran on. If any member head moved, the batch verdict is void and members verify singly.
5. **What the batch replaces.** Only `phase-loop.md` step 1 and 2 (head match and CI-wait) for eligible members. Steps 0 to 0.8, LGTM, low-risk automerge and per-PR merge mechanics stay per PR. Members must have `base == target_branch`, no `stacked_on`, and `mergeEligible` true. Stacked or ineligible PRs go the per-PR path.

## Touch-Paths
- `scripts/lib/merge-gate/batch-verify.ts` (new)
- `scripts/lib/merge-gate/batch-verify.test.ts` (new)
- `scripts/merge-batch.ts` (new thin CLI over the lib, `plan` and `settle` subcommands; needed so the orchestrator invokes a script by source path per ADR-003 and V-INVOKE-01. Not in the issue's list, which names `scripts/lib/merge-gate/**` only; declared here as an extension.)
- `scripts/merge-batch.test.ts` (new)
- `scripts/lib/pr-sizing.ts` (two keys, defaults, validation)
- `scripts/lib/pr-sizing.test.ts`
- `scripts/pr-sizing-docs-contract.test.ts` (assert merge-gate.md documents the knob)
- `src/references/merge-gate.md` (new `## 9` section, pointer in § 4, Consulted-by line)
- `src/references/config-template.md` (two key rows)
- `src/references/phase-loop.md` (one pointer sentence in § Merge protocol steps 1 to 2; declared extension)
- `documentation/**` (only the staged durable plan, carried by the implementer; see Documentation Impact)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
- `src/references/merge-gate.md`, `src/references/config-template.md` and `src/references/phase-loop.md` are the live docs for the knob (AC 4).
- `documentation/plans/plan-feat-merge-gate-one-verification-run-per-merge-batch-where-the-consumer-gate-all.md` is staged (route `plan`) and promoted by the carry step.
- At implement time grep `documentation/` and `ARCHITECTURE.md` for `gated-batch` or `merge-gate` prose that restates the merge flow; update only a doc that would become stale. Search-before-write was considered: no existing doc covers batched verification, so no new doc beyond the plan.

## Critical Files
- `scripts/lib/pr-sizing.ts`
- `scripts/lib/merge-gate/ci-verdict.ts`
- `src/references/merge-gate.md`
- `src/references/config-template.md`

## Codebase Conventions
- Config readers: `readPrSizing` in `scripts/lib/pr-sizing.ts` throws `Error` messages that begin with the full key path (`wave_scheduling.pr_sizing.<key>: expected a boolean, got ...`). The booleans copy the `consumer_gate_ready` branch exactly (`scripts/lib/pr-sizing.ts:76-80`). New keys go in `PR_SIZING_DEFAULTS` (the `rejectUnknown` allow-list is `Object.keys(PR_SIZING_DEFAULTS)`) and in the `PrSizing` type.
- Every default key must be registered in `config-template.md` as a `| \`wave_scheduling.pr_sizing.<key>\` | no | ... |` row (checked by `pr-sizing-docs-contract.test.ts` via `findUnregisteredConfigKeys`). Add rows next to `consumer_gate_ready` (`config-template.md:124`). A table row that states its **Resolution** sentence follows the existing wording (V-GATE-02: never restate a resolution clause elsewhere).
- Lib modules under `scripts/lib/merge-gate/` are pure, typed, colocated with a `*.test.ts` (`bun:test`), and take forge reads or verdicts as arguments (`ci-verdict.ts`, `pr-readiness.ts`).
- CLIs use `parseFlags`, `requireFlag` and `unknownFlagKeys` from `scripts/lib/argv-flags.ts` (see `scripts/pr-readiness.ts`, `scripts/stage-manifest.ts`); exit 0 ok, 1 refused, 2 usage. If the new CLI path matches a closed allowlist in `scripts/checks/argv-flags-adoption.check.ts` or `cwd-pin-guard.check.ts`, follow it; a new file outside those lists needs no entry. Playbook invocations use `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" scripts/merge-batch.ts` with a source path, never a `package.json` alias (V-INVOKE-01).
- `merge-gate.md` sections are numbered; add `## 9.` after `## 8.` and before `## Edge cases`. The doc owns eligibility only; merge mechanics stay in `phase-loop.md`. Respect `CONTENT_GATE_BUDGETS` for `merge-gate.md` (V-CONTENTGATE-01): read the live ceiling in `scripts/lib/build/content-gate-facts.ts` before writing and keep the new section compact; do not raise a budget.
- Never bake a numeric fact count as a literal in an AC (see Task Breakdown note).

## Database/API Schema Changes
Config schema only, `.blackhole/config.json`, additive and default-off (V-API-01 baseline):
```
wave_scheduling.pr_sizing.batch_verify:      boolean, default false
wave_scheduling.pr_sizing.batch_gate_allows: boolean, default false
```
Library contract (`scripts/lib/merge-gate/batch-verify.ts`):
```ts
export type BatchCandidate = { pr: number; issue: number; head_sha: string; base: string; stacked_on?: number | null; eligible: boolean };
export type BatchPlan = { mode: 'batch' | 'per-pr'; members: number[]; excluded: { pr: number; reason: string }[]; reasons: string[] };
export function resolveBatchVerify(sizing: PrSizing): { enabled: boolean; reasons: string[] };
export function planBatch(input: { sizing: PrSizing; target_branch: string; candidates: BatchCandidate[] }): BatchPlan;
export type Verdict = 'green' | 'red' | 'pending';
export type BatchSettlement = { merge: number[]; failing: number[]; verify_singly: number[]; pending: number[]; reason: string };
export function settleBatch(input: { members: BatchCandidate[]; batch: Verdict; batch_heads: Record<number, string>; singles?: Record<number, Verdict> }): BatchSettlement;
```
Semantics: `planBatch` returns `mode: 'per-pr'` with empty `members` unless `resolveBatchVerify(...).enabled` and at least 2 candidates are eligible with `base === target_branch` and no `stacked_on`. `settleBatch`: batch green and every `batch_heads[pr]` equals the member's current `head_sha` gives `merge = members`; batch red, pending-free, or any head moved gives `verify_singly = members` until `singles` covers them, then `merge` = green singles, `failing` = red singles, `pending` = pending singles. `merge` keeps input order (the caller has already topologically ordered by `merge_after`, `merge-gate.md` § 4).

## Execution Strategy & Stop Conditions
- If `readPrSizing` of an absent block, or of a block without the two keys, does not deep-equal today's result plus `batch_verify: false, batch_gate_allows: false`, stop and revert the reader change.
- If the CLI path trips `argv-flags-adoption` or `cwd-pin-guard`, fix the CLI to match the check; never edit the check allowlist to pass.
- If the live `merge-gate.md` content-gate ceiling cannot hold the new section, stop and move the procedure prose into a pointer to the lib's doc comment; never raise a ceiling.
- If any AC cannot be written as a failing test first, stop and return `blocked` rather than shipping an untested branch.

## Task Breakdown
- [ ] **TDD Baseline Verification**: read `scripts/lib/pr-sizing.test.ts` and `pr-sizing-docs-contract.test.ts` and confirm CI is green on the base. Run no full suite locally (CI verifies, `ci-first-verification`). — **AC**: the base CI run on `plan_base_commit` is quoted (job, status) in the completion evidence.
- [ ] **T1 Config keys**: add `batch_verify` and `batch_gate_allows` to `PrSizing`, `PR_SIZING_DEFAULTS` and `readPrSizing` with path-prefixed type errors; register both rows in `config-template.md`. Red-first tests in `pr-sizing.test.ts`. — **AC**: `readPrSizing({})` returns both keys `false`; a block with `batch_verify: "yes"` throws a message starting `wave_scheduling.pr_sizing.batch_verify:`; `pr-sizing-docs-contract.test.ts` "no default key is unregistered" passes.
- [ ] **T2 Pure batch module**: write `batch-verify.test.ts` first (Red-first scenarios below), then `batch-verify.ts`. — **AC**: scenarios (a) to (g) below each exist as a named test and fail before the module exists, pass after.
- [ ] **T3 CLI**: `scripts/merge-batch.ts plan --config <path> --queue <path> --prs <n,...> --target-branch <b>` and `settle --members <json> --batch <green|red|pending> --batch-heads <json> [--singles <json>]`, each printing one JSON object. Exit 2 on usage, 1 on a refused config. — **AC**: `scripts/merge-batch.test.ts` runs both subcommands against fixtures and asserts the JSON; an unknown flag exits 2.
- [ ] **T4 Docs**: `merge-gate.md` `## 9. Batched verification` (opt-in keys, eligibility, procedure: build throwaway integration ref of member heads, one consumer run, record head SHAs, call `merge-batch.ts settle`, fall back per PR on red or stale, merge `merge` list one PR at a time per § 4, name `failing` in the issue note and `blocked` reason); pointer in § 4 step 3; Consulted-by entry; one pointer sentence in `phase-loop.md` steps 1 to 2; Edge-cases rows for opt-in absent, single PR, stale head. Extend `pr-sizing-docs-contract.test.ts` with a test that `merge-gate.md` names both keys. — **AC**: the new contract test fails before the doc edit and passes after; `merge-gate.md` contains the strings `batch_verify`, `batch_gate_allows` and `merge-batch.ts`.
- [ ] **T5 Regression pin**: a test that `planBatch` with the opt-in absent, with only one key true, with one eligible PR, and with stacked members returns `mode: 'per-pr'` and empty `members`. — **AC**: the four cases are separate named tests that pass; the same input with both keys true and 3 eligible PRs returns `mode: 'batch'` (so the pin is falsifiable, V-TEST-11).
- [ ] **Build and generated trees**: run the build for the touched `src/` files so committed dist trees match `scripts/lib/build/targets.ts`. — **AC**: CI `verify` job green, which includes the generated-tree drift checks.
- [ ] **Verify Integrity**: lint and typecheck the changed files, one focused spec per new test file, push, read CI. — **AC**: the CI run on the pushed head is quoted (job, status); no full suite run locally.

Red-first scenarios for `batch-verify.test.ts`:
(a) 3 eligible PRs, both keys true: `planBatch` gives `mode: 'batch'`, `members` the three PRs; `settleBatch` with batch green and matching heads gives `merge` of all three, `failing` empty, `verify_singly` empty (AC 1).
(b) 3 PRs, batch red, no singles: `verify_singly` is all three and `merge` is empty (AC 2, fallback requested).
(c) batch red, singles `{A: green, B: red, C: green}`: `merge = [A, C]`, `failing = [B]`, and the reason names `#B` (AC 2).
(d) batch green but one head moved since the batch ran: no PR merges on the batch; all three land in `verify_singly`.
(e) opt-in off, gate allows on; opt-in on, gate allows off; both absent: `per-pr` with a reason naming the unmet key (AC 3).
(f) a stacked member and a member whose base is not `target_branch` are `excluded` with a reason; the rest still batch when at least two remain.
(g) a pending single is reported in `pending`, never in `merge` or `failing`.

Never bump a `facts.ts` or `content-gate-facts.ts` count as a frozen literal pair: re-derive the live value at implement time (issue #769).

## Sprint Contract
Per-task ACs above are the contract. Definition of done for a task without a narrower AC: CI green on the pushed head. The four issue ACs map as: AC 1 to scenario (a); AC 2 to (b), (c); AC 3 to (e) and T5; AC 4 to T4.

## Dependency Blast-Radius
| Consumer | Classification | Note | verification |
|---|---|---|---|
| `scripts/doctor.ts:10,182` | TRANSPARENT | reads `readPrSizing`; additive keys do not change its output | reasoned: no new key is read there; `doctor.test.ts` covers the check |
| `scripts/lib/pr-sizing.test.ts:44` | BREAKING until updated | `readPrSizing(withBlock(PR_SIZING_DEFAULTS))` toEqual defaults; defaults gain two keys | reasoned: updated in T1, it stays self-consistent |
| `scripts/pr-sizing-docs-contract.test.ts:23` | BREAKING until updated | flattens defaults and requires registration | reasoned: T1 registers both rows |
| `src/references/config-template.md:122-135` | TRANSPARENT | new rows beside `consumer_gate_ready` | reasoned: rows only |

The `executed:` proof (V-INT-05) is the implementer's: run the three consumer specs through `with-test-lock` after the change.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |

## Scope Amendments
- `scripts/merge-batch.ts plan` takes `--candidates <json>` (pr, issue, head_sha, base, stacked_on, eligible) instead of the planned `--queue` and `--prs`: head SHA and base come from forge reads the orchestrator already holds, so the CLI stays free of network and queue parsing. No Touch-Path widened.
- `settleBatch` voids a green batch for every member when any head moved or is unrecorded (stale-verdict guard), and a pending batch settles nothing.
