---
type: plan
summary: "Slice 1 of the GitHub native stacked PRs feature: per-repo stack_api detection, native stacks in the open-PR snapshot and bottom-only/no-retarget/top-only-parent guards, with base-branch stacking as the automatic fallback"
status: archived
outcome: implemented
review_trigger: "on issue-close #1626"
created: 2026-12-01
last_updated: 2026-12-03
related:
  - documentation/decisions/ADR-051-stacking-only-overlap-strategy.md
  - documentation/decisions/ADR-055-regenerated-files-exempt-from-stack-overlap.md
  - documentation/decisions/ADR-048-github-rest-forge-channel.md
  - documentation/plans/plan-mandatory-stacking.md
---

# Plan - Issue #1626

## Scope Amendment

This plan's detection tasks (T1, T5 and the matching docs) ship in the PR that closes #1626. T2 (adapter read and fixture), T3 (snapshot), T4 (guards G1-G3) and the doc rows that describe them are carried by follow-up issue #1802; this plan stays `current` until that slice lands.

## Objective

GitHub native stacked PRs (REST `/stacks`), detected per repo, with today's base-branch stacking (ADR-051/055, V-STACK-02/03, `stack-check.ts`, `stack-repair.ts`) as the automatic fallback. The owner approved the concept on 2026-12-01 at body hash `17c26b51…` (`.blackhole/owner-decisions.json`, `concept_approval` row, PD-22); this plan stays inside it. The approved design draft is `.blackhole/designs/issue-1626.md` (Option C, with Option A's guards landing first). The queue's Pareto score (priority 21, under the V-PARETO-03 gate of 30) is overridden by the owner decision of 2026-11-29 and is not re-litigated; this slice alone scores Gain 6 x (11 - Effort 4) = 42.

**This plan is slice 1 of 4, the whole of design Phase 1.** It ships detection, visibility and guards. It creates no native stack and changes no merge transport. Phases 2-4 depend on observations (U1-U4 in the design) that need a live write probe, which is a forge write outside a plan; they are listed under "Follow-up slices" and filed by the orchestrator.

| Slice | Content | Gate |
|---|---|---|
| **1 (this plan)** | `stack_api` run-context fact, native stacks in the open-PR snapshot, three guards, ADR-078 + ADR-051 amendment, docs | none |
| 2 | Phase 0: throwaway-base write probe settles U1-U4 | owner-visible forge writes |
| 3 | Native create/extend at Step 3b (linear chains only, per-child manual fallback) | slice 2 shows automatic restack |
| 4 | `merge-async` bottom-only merge + step 4.6 native recovery, Pattern B consumer decision | slice 2 and slice 3 |

## Critic defects: resolution map

| # | Defect | Resolution in this plan |
|---|---|---|
| 1 | Concept approval not where the gate reads it | Recorded: `owner-decisions.json` row with `concept_approval {issue: 1626, body_hash: 17c26b51…}` equals queue `route.body_hash`; dispatch gate output below |
| 2 | Design artifacts missing | `plan`, `design` (ADR-078 + INDEX row + Active Constraint), `analyze`, `research` entries staged in `.blackhole/staged/1626/manifest.json` |
| 3 | `merge-async` mid-stack would merge unapproved PRs | Guard G2 (T4): a native member that is not the bottom is never merged; AC asserts the merge target is always position 1. `merge_method` honouring on `merge-async` is slice 4's gate (docs: only for direct merges); slice 1 keeps today's merge transport untouched |
| 4 | R-005 (`product-principles.md:151-166`, V-RULE-01) | ADR-078 § R-005 compliance: no toggle (a probe, not a key; `stacking-only.check.ts` stays green), Blackhole never rebases or force-pushes, no gate removed. Slice 1 adds no server-side restack at all; the D4 reading for GitHub's own restack is recorded in ADR-078 as conditional on slice 2 |
| 5 | Linear topology vs fan-out | `guardNativeMember` and `pickParent` treat any non-linear shape as non-native (fail closed to manual); AC fixture covers fan-out, fork head and a cross-repo member |
| 6 | Second live path (V-PAT-05) | One seam, `scripts/lib/native-stack.ts`; probe not `available` => no `/stacks` call and no guard fires (spy AC). Slice 3 adds its create decision to the same module, never a parallel one |
| 7 | Test falsifiability (V-TEST-11) | Probe table distinguishes 200 / 404 / 410 / 403 / 422 / 5xx / network: only 404/410 is `unavailable`; 403, 422, 5xx and network are `unknown`, never recorded as `unavailable`. 409 on `add` is slice 3's AC. Exact scoped `bun test` commands named per task |
| 8 | Pareto gate | Cited above; slice priority 42 |

## Touch-Paths
- `scripts/lib/native-stack.ts` (new)
- `scripts/lib/native-stack.test.ts` (new)
- `scripts/native-stack.ts` (new, CLI: `probe`, `guard`)
- `scripts/native-stack.test.ts` (new)
- `scripts/lib/forge-adapter/fixtures/stacks-response.json` (new, captured from a live read-only GET)
- `scripts/lib/forge-adapter/types.ts` (optional `stacks?` on `ForgeAdapter`, near `:177`; new `ForgeStack` type)
- `scripts/lib/forge-adapter/github.ts` (implement `stacks`, next to `getDependencies` `:177`)
- `scripts/lib/open-pr-snapshot.ts` (`SnapshotPr` `:18-29`, `SnapshotIo` `:42-49`, `buildOpenPrSnapshot` `:93`, `adapterSnapshotIo` `:162`)
- `scripts/lib/open-pr-snapshot.test.ts`
- `scripts/lib/stack-overlap.ts` (`PickParentResult` `:231` region, `defer` reason, tip choice near `:303`)
- `scripts/lib/stack-overlap.test.ts`
- `scripts/stack-check.ts` (`defer` message `:36`; pass `stackApi` into `adapterSnapshotIo` `:93`)
- `scripts/stack-check.test.ts`
- `scripts/stack-parent.ts` (`adapterSnapshotIo` call `:59`)
- `scripts/stack-repair.ts` (`changeBase` `:343-347`)
- `scripts/stack-repair.test.ts`
- `scripts/lib/run-context.ts` (`RunContext` `:36-50`, `Probes` `:69`, `detectRunContext` `:105-137`)
- `scripts/lib/run-context.test.ts`
- `scripts/run-context.ts` (probe call near `:97`, print line near `:131`)
- `src/references/forge-channels.md` (operation table, after the `Merge PR` row `:46`)
- `src/references/run-context.md` (fact list)
- `src/references/queue-dag.md` (Step 3b `:318-330`, one sentence; canonical stacking sentence untouched)
- `src/references/merge-gate.md` (§ 8 `:432-480`, guard sentence)
- `src/references/phase-loop.md` (Step 0.8 `:123`, guard call)
- `documentation/decisions/ADR-051-stacking-only-overlap-strategy.md` (append to `## Post-acceptance amendments` `:66`)
- `documentation/decisions/ADR-078-github-native-stacks-detected-never-configured.md`, `documentation/decisions/INDEX.md` row, `ARCHITECTURE.md` Active Constraints bullet, and the plan/analysis/research notes: carried from `.blackhole/staged/1626/` by the implementer carry step, not hand-authored
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/{forge-channels,run-context,queue-dag,merge-gate,phase-loop}.md`, `ARCHITECTURE.md` (one Active Constraint), `documentation/decisions/ADR-051` (amendment) and the new ADR-078. `documentation/INDEX.md` is regenerated at carry time (ADR-031), never hand-edited. Search-before-write: no existing doc covers native stacks (`grep -ril "merge-async\|/stacks" documentation src` hits only the stacking ADRs/plans, which are amended, not duplicated).

## Critical Files
- `scripts/lib/open-pr-snapshot.ts`
- `scripts/lib/stack-overlap.ts`
- `scripts/stack-repair.ts`
- `scripts/lib/run-context.ts`
- `scripts/checks/stacking-only.check.ts`
- `documentation/decisions/ADR-051-stacking-only-overlap-strategy.md`
- `src/references/merge-gate.md`

## Codebase Conventions
- REST goes through `runGhApi` (`scripts/lib/forge-adapter/cli.ts:53`) and `runGhApiRestJson`; the native-capability precedent is `ForgeDependencies.native`, false on `isUnavailable` (404/410) (`scripts/lib/forge-adapter/dependencies.ts:124`, `github.ts:194-226`). Reuse `isUnavailable`; no second `gh api` wrapper (V-INT-02).
- Capabilities that only one forge has are optional adapter members, so Gitea/GitLab adapters stay unchanged (V-SOLID-04).
- The snapshot's rule is "could not look is never clear" (`open-pr-snapshot.ts:7-10`); the new read follows it.
- Run-context facts are `Fact<T>` with `source: probe` (`run-context.ts:20`); the file is rewritten at every bootstrap and resume.
- Stack edges are derived from `baseRefName` vs another open PR's `headRefName` (`open-pr-snapshot.ts:111`); a native stack has the same shape, so the V-STACK-02 predicate is unchanged.
- Source of truth for docs is `src/references/*`; never edit generated copies (`.claude/skills`, `skills/`, `plugins/`, `codex-*`). Argv via `scripts/lib/argv-flags.ts` (V-ARGV-01); playbook prose invokes scripts by `scripts/<file>.ts` path (V-INVOKE-01) with a `--cwd` pin where `TARGET_SCRIPTS` requires it (V-CWDPIN-01).
- Comments: one canonical rationale at the definition, no issue numbers in source comments (V-DOC-05/06).

## Database/API Schema Changes

No schema is invented here. External: `GET repos/{owner}/{repo}/stacks?per_page=N&page=P` (read-only, default API version; `gh` selects 2022-11-28, header pinning is unnecessary for 200). The response row shape is taken from a captured fixture (T2), not assumed.

Internal contracts (V-API-01 baseline):
```ts
type StackApiState = 'available' | 'unavailable' | 'unknown';           // native-stack.ts
type NativeStackRef = { number: number; position: number; size: number }; // position 1 = bottom
// SnapshotPr gains: nativeStack?: NativeStackRef | null   (optional: absent === null; no fixture breaks)
// ForgeAdapter gains: stacks?(): Promise<ForgeStack[]>     (GitHub only)
// RunContext gains:  stack_api: Fact<StackApiState>        (source: 'probe')
// PickParentResult 'defer' reason: 'depth' | 'native-stack'
// guardNativeMember(action: 'retarget'|'merge'|'parent', pr, snapshot) -> { allowed: boolean; reason?: string }
```
CLI `scripts/native-stack.ts`: `probe --repo-slug <o/r>` prints `available|unavailable|unknown` (exit 0, never 1: a probe is information); `guard --action merge|retarget|parent --pr N --repo-slug <o/r> --repo-root <abs>` exit 0 allowed, 1 refused, 2 usage, 3 could not decide (same exit meanings as `stack-check.ts`).

## Dependency Blast-Radius

`SnapshotPr`/`OpenPrSnapshot` consumers (grep `SnapshotPr\|open-pr-snapshot`): `scripts/lib/stack-overlap.ts`, `scripts/lib/stack-lifecycle.ts`, `scripts/stack-check.ts`, `scripts/stack-parent.ts`, plus tests `open-pr-snapshot.test.ts`, `stack-overlap.test.ts`, `stack-lifecycle.test.ts`, `stack-check.test.ts`. `nativeStack` is optional, so every existing fixture and consumer is TRANSPARENT. `PickParentResult` `defer` gains a reason: `stack-check.ts:36` is the one consumer that formats it (BREAKING until updated, T4). `changePrBase` production callers: `stack-repair.ts:347` and `github.ts:171` (T4 guards both). `RunContext` consumers: `scripts/run-context.ts`, `run-context.test.ts`, status readers of `run-context.json` (additive key, TRANSPARENT). Required PR-body line: `## Blast-Radius Evidence` with `executed: bun test <the four snapshot/overlap/check/repair test files> -> <pass counts>` (V-INT-05).

## Execution Strategy & Stop Conditions
- Capture the `/stacks` fixture first (one read-only `gh api repos/CorentinLumineau/blackhole/stacks`). If the response has no per-PR membership list, stop and return to the planner: the snapshot read cannot be designed.
- If position cannot be derived from the base chain for a real fixture stack, abort the position logic and treat every member as non-actionable (fail closed to manual); never guess an order from API array order.
- If a guard test passes before its guard exists, revert and tighten the test (red-before-green is mandatory, V-TEST-11).
- If the full stacking test group fails after wiring, revert the wiring commit; do not widen Touch-Paths.
- Local verification is scoped only (compile plus the named test files through `with-test-lock`); full suites, `bun run verify` and `bun run build` run in CI per `ci-first-verification.md`. The dist-tree diff is produced by the one build the implementer needs; if memory pre-flight fails, wait, never lower floors.

## Task Breakdown
- [ ] **T0 TDD baseline**: run the four existing scoped files before editing: `with-test-lock bun test scripts/lib/open-pr-snapshot.test.ts scripts/lib/stack-overlap.test.ts scripts/stack-check.test.ts scripts/stack-repair.test.ts`. — **AC**: pass/fail counts quoted in the completion evidence; all green before any edit.
- [ ] **T1 Probe classifier and seam** (`scripts/lib/native-stack.ts`, test first): `classifyStackProbe(status, stderr)` and `probeStackApi(repo, run = runGhApi)` calling `GET repos/${repo}/stacks?per_page=1`; reuse `isUnavailable`. Retry 5xx/network twice, then `unknown`. Non-GitHub forge returns `unavailable` without a call. — **AC**: `bun test scripts/lib/native-stack.test.ts` has a table asserting 200 => `available`; 404 and 410 => `unavailable`; 403, 422, 500, 502 and a spawn failure => `unknown`; a runner spy shows exactly 3 calls on persistent 502 and 1 call on 404; a non-GitHub forge makes 0 calls. The test file fails (module missing) before the module exists.
- [ ] **T2 Adapter read and fixture** (`types.ts`, `github.ts`, fixture): `stacks?()` paginates `GET repos/{repo}/stacks?per_page=100&page=N` to a short page, bounded at 10 pages (over the bound throws, like `BLOCKER_MAX_PAGES`). Fixture is a verbatim live response. Row keys observed 2026-12-01: `id, number, base.ref, open, created_at, pull_requests[{number, state, draft, merged_at, head.ref, head.sha}]`; only `open: true` stacks and `state: open` members count, and the array is listed bottom first but position is still derived from the base chain, not trusted from array order. — **AC**: `bun test scripts/lib/forge-adapter/github.test.ts` parses the fixture into `ForgeStack[]` (stack number plus member PR numbers); a page-limit overrun throws; Gitea and GitLab adapters have no `stacks` member (`grep -c "stacks" scripts/lib/forge-adapter/gitea.ts scripts/lib/forge-adapter/gitlab.ts` prints 0 for both).
- [ ] **T3 Snapshot** (`open-pr-snapshot.ts`): `SnapshotIo.listNativeStacks?`, `SnapshotPr.nativeStack?`; membership from the API, `position` and `size` from the base/head chain among members; a member set that is not a single linear chain, a fork head or a PR outside the repo marks every member `nativeStack: null` plus a recorded `nonLinear` reason. `adapterSnapshotIo` takes `stackApi` and binds the read only when `available` and `adapter.forge === 'github'`. A failing read with `available` makes the snapshot `unknown` (fail closed). — **AC**: `bun test scripts/lib/open-pr-snapshot.test.ts`: (a) with `stackApi !== 'available'` the `listNativeStacks` spy has 0 calls and every PR has `nativeStack` null/absent; (b) a 3-member linear fixture yields positions 1,2,3 and size 3; (c) a fan-out fixture (two PRs based on one member's head) yields null for all members; (d) a read error with `available` gives `status: 'unknown'`.
- [ ] **T4 Guards** (`native-stack.ts` `guardNativeMember`, wiring): G1 retarget, G2 merge, G3 parent. Rules: a PR with `nativeStack` null is always allowed (today's behavior); retarget of any member is refused; merge of a member is allowed only at `position === 1`; a member is a valid parent only at `position === size`, otherwise `pickParent` returns `{kind:'defer', reason:'native-stack', parent}`. Wire G1 at `stack-repair.ts:347` and `github.ts:171` (refusal returns the existing `{ok:false, base:null, detail}` shape), G2 as `scripts/native-stack.ts guard --action merge` called from phase-loop Step 0.8, G3 inside `pickParent`; `stack-check.ts:36` formats the new `defer` reason. — **AC**: `bun test scripts/lib/native-stack.test.ts scripts/lib/stack-overlap.test.ts scripts/stack-check.test.ts scripts/stack-repair.test.ts`: for a 3-member stack, `merge` is allowed for position 1 only (positions 2 and 3 refused, reason names the bottom PR number); `retarget` refused for 1-3; `parent` allowed for 3 only; a non-member and a stack_api `unknown` run both behave exactly as before (existing fixtures unchanged and green); a refused retarget makes 0 `PATCH` calls (runner spy); `grep -rn "changePrBase(" scripts --include=*.ts | grep -v test` shows both callers behind the guard.
- [ ] **T5 Run-context fact and print** (`run-context.ts`, `scripts/run-context.ts`): `stack_api` fact, `Probes.stackApi` defaulting to `unknown`; `scripts/run-context.ts` probes when `config.json` `forge` is github (or unset with a github remote) and a `gh` channel exists, and prints `  stack api: <state>` plus a `warn:` line when `unknown`. No config key is added. — **AC**: `bun test scripts/lib/run-context.test.ts` asserts the fact is `{value:'unknown', source:'probe'}` when no probe ran and carries the injected state otherwise; `bun run scripts/checks/stacking-only.check.ts` (or its test `bun test scripts/verify.stacking-only.test.ts`) stays green; `grep -n "stack" src/references/config-template.md` shows no new key.
- [ ] **T6 Docs and ADR** (`src/references/*`, ADR-051 amendment): forge-channels row `List stacks`: `gh api repos/{repo}/stacks` / `GET repos/{repo}/stacks?per_page=100&page=N` / MCP `none, use rest`; run-context.md names `stack_api` and its three states; queue-dag.md Step 3b states native stacks of any lane are never offered a mid-stack parent; merge-gate.md § 8 and phase-loop Step 0.8 state the bottom-only merge guard; ADR-051 `## Post-acceptance amendments` entry pointing to ADR-078 (D4 unchanged for Blackhole's own actions). — **AC**: `bun test scripts/stack-docs-contract.test.ts` green; `grep -c "Stacking is the only behavior" src/references/queue-dag.md src/references/merge-gate.md src/references/config-template.md src/references/phase-loop.md` shows no file dropping to 0; the staged ADR-078, INDEX row, analysis and research entries are present in the manifest and reach the PR (`route-artifacts.ts --phase pr` ok).
- [ ] **T7 Verify integrity**: compile the touched files and run only the named scoped test files. — **AC**: every file named in T1-T6 green, quoted; the PR body carries `## Blast-Radius Evidence` with an `executed:` line and `## Proof`; CI `verify` on the pushed head green (job name and status quoted). Never run a full local suite.

## R-005 compliance (ruling check)
`rulings_checked_at: 8`. Slice 1 adds no stacking toggle, removes no gate that fails an overlapping unstacked PR, never rebases or force-pushes, and changes no stack topology. It makes Blackhole stop retargeting or merging mid-stack PRs it did not create, which only narrows what it can do to someone else's stack. No conflict. Slices 3 and 4 re-run the check: each introduces a GitHub-side restack that ADR-078 admits only on slice 2's evidence.

## Follow-up slices (to file; not filed here)
Slice 2 (Phase 0 write probe), slice 3 (native create/extend), slice 4 (`merge-async` bottom-only merge, native recovery, Pattern B decision). Bodies are in the planner return's `new_issues_to_file`.

## Sprint Contract
Done when: `stack_api` is recorded each bootstrap/resume with the three-state semantics; a campaign never retargets, merges mid-stack or stacks on the middle of an open native stack, whoever made it; with the probe not `available` behavior is byte-identical to today; ADR-078, the ADR-051 amendment and the docs say so; the dispatch gate and `--phase pr` both pass.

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
