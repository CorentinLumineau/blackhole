---
type: plan
summary: "Slice 1b of GitHub native stacked PRs: /stacks adapter read, nativeStack in the open-PR snapshot, guards G1-G3, ADR-051 amendment and doc rows"
status: archived
outcome: implemented
review_trigger: "on issue-close #1802"
created: 2026-12-03
last_updated: 2026-12-03
related:
  - documentation/plans/plan-feat-stack-use-github-native-stacked-prs-rest-stack-api-with-feature-detection-k.md
  - documentation/decisions/ADR-051-stacking-only-overlap-strategy.md
  - documentation/decisions/ADR-078-github-native-stacks-detected-never-configured.md
---


# Plan - Issue #1802

## Objective

Land the remainder of #1626 slice 1 (the carried plan `documentation/plans/plan-feat-stack-use-github-native-stacked-prs-rest-stack-api-with-feature-detection-k.md`, Scope Amendment): the `/stacks` adapter read plus fixture (T2), `nativeStack {number, position, size}` in the open-PR snapshot (T3), guards G1-G3 and their wiring (T4), the ADR-051 amendment and the remaining doc rows (T6). PR #1748 (merged) delivered the probe `scripts/lib/native-stack.ts` (`probeStackApi`, `StackApiStatus`), the `stack_api` run-context fact, ADR-078, its INDEX row and the Active Constraint. This slice builds on them; it creates no native stack and changes no merge transport.

Pareto: the issue's own score is Gain 5 x (11 - Effort 7) = 20, under the V-PARETO-03 gate of 30. The owner overrode the gate for the whole #1626 feature (carried plan, Objective; owner decision 2026-11-29, concept approval PD-22), and this issue is the owner-approved remainder of that scope, so planning proceeds; no re-litigation. Constraints held: R-005 (no toggle, no gate removed; `rulings_checked_at: 8`, no conflict - the guards only narrow what Blackhole does to someone else's stack), V-STACK-03, ADR-051 D4.

## Touch-Paths
- `scripts/lib/native-stack.ts` (add `guardNativeMember`, `readRecordedStackApi`)
- `scripts/lib/native-stack.test.ts`
- `scripts/lib/forge-adapter/types.ts` (new `ForgeStack`; optional `stacks?` on `ForgeAdapter`, beside `getDependencies`)
- `scripts/lib/forge-adapter/github.ts` (implement `stacks`)
- `scripts/lib/forge-adapter/github.test.ts`
- `scripts/lib/forge-adapter/fixtures/stacks-response.json` (new)
- `scripts/lib/open-pr-snapshot.ts` (`SnapshotPr`, `SnapshotIo`, `buildOpenPrSnapshot`, `adapterSnapshotIo`)
- `scripts/lib/open-pr-snapshot.test.ts`
- `scripts/lib/stack-overlap.ts` (`PickParentResult` `defer` reason, G3 in `pickParent`)
- `scripts/lib/stack-overlap.test.ts`
- `scripts/stack-check.ts` (`defer` message; pass the recorded `stackApi` into `adapterSnapshotIo`)
- `scripts/stack-check.test.ts`
- `scripts/stack-parent.ts` (same `adapterSnapshotIo` call)
- `scripts/stack-repair.ts` (G1 in `changeBase`, before the PATCH)
- `scripts/stack-repair.test.ts`
- `scripts/native-stack.ts` (new CLI: `guard`)
- `scripts/native-stack.test.ts` (new)
- `src/references/forge-channels.md` (`List stacks` row)
- `src/references/queue-dag.md` (Step 3b, one sentence)
- `src/references/merge-gate.md` (§ 8, guard sentence)
- `src/references/phase-loop.md` (Step 0.8, guard call)
- `documentation/decisions/ADR-051-stacking-only-overlap-strategy.md` (append to `## Post-acceptance amendments`)
- `documentation/plans/plan-feat-stack-use-github-native-stacked-prs-rest-stack-api-with-feature-detection-k.md` (close out: `status: archived`, `outcome: implemented`, per plan-closure transition in `doc-governance.md`, carry step owns it when the PR closes #1802)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/{forge-channels,queue-dag,merge-gate,phase-loop}.md`, `documentation/decisions/ADR-051` amendment, carried plan closure. `run-context.md`, ADR-078, its INDEX row and the Active Constraint already landed in #1748; the Active Constraint's "follow in a later slice" clause is reworded by the implementer once the guards exist (`ARCHITECTURE.md:310`, one-line edit, add to Touch-Paths if edited). Search-before-write: no doc covers the guards yet; amend, never duplicate. `documentation/INDEX.md` is regenerated, never hand-edited.

## Critical Files
- `scripts/lib/open-pr-snapshot.ts`
- `scripts/lib/stack-overlap.ts`
- `scripts/stack-repair.ts`
- `scripts/lib/native-stack.ts`
- `scripts/checks/stacking-only.check.ts`
- `documentation/decisions/ADR-051-stacking-only-overlap-strategy.md`
- `src/references/merge-gate.md`

## Codebase Conventions
- REST via `runGhApi` / `runGhApiRestJson` (`scripts/lib/forge-adapter/cli.ts`); capability-absent is `isUnavailable` (404/410) (`scripts/lib/forge-adapter/dependencies.ts`, used at `github.ts` `nativeDependencies`). Pagination precedent: `BLOCKER_MAX_PAGES = 10` / `BLOCKER_PAGE` (`github.ts:45`); overrun throws. Reuse, no second wrapper (V-INT-02).
- Single native-stack seam is `scripts/lib/native-stack.ts` (`probeStackApi`, `StackApiStatus`, `useNativeStack`); guards live there, no parallel module (V-PAT-05). `StackApiStatus` is the type name, not `StackApiState`.
- `stacks?` is an optional adapter member so Gitea/GitLab stay unchanged (V-SOLID-04).
- Snapshot rule "could not look is never clear" (`open-pr-snapshot.ts` header): a failed read with `available` makes the snapshot `unknown`.
- Stack edges derive from `baseRefName` vs another open PR's `headRefName` (`stack-overlap.ts` `pickParent` graph); a native stack has the same shape, so the V-STACK-02 predicate is unchanged. Position is derived from this chain, never from API array order.
- Only production `changePrBase` caller is `stack-repair.ts:356` via `changeBase`; the adapter `prChangeBase` methods have no production caller (grep-verified), so G1 lives in `changeBase`.
- Docs source of truth is `src/references/*`; generated trees never hand-edited. Scripts invoked by `scripts/<file>.ts` path with `--cwd` pin where `TARGET_SCRIPTS` requires it (V-INVOKE-01, V-CWDPIN-01); argv via `scripts/lib/argv-flags.ts` (V-ARGV-01).
- Comments: canonical rationale once at the definition, no issue numbers in source comments (V-DOC-05/06).

## Database/API Schema Changes
External, read-only: `GET repos/{owner}/{repo}/stacks?per_page=100&page=N`. Verified live 2026-12-03 row shape: `{id, number, url, base:{ref}, open, created_at, pull_requests:[{number, state, draft, merged_at, head:{ref, sha}}]}`. Only `open: true` stacks and `state: "open"` members count.

Internal contracts (V-API-01 baseline):
```ts
type NativeStackRef = { number: number; position: number; size: number }; // position 1 = bottom
type ForgeStack = { number: number; open: boolean; base: string; members: { number: number; state: string; headRef: string; headSha: string }[] };
// ForgeAdapter gains: stacks?(): Promise<ForgeStack[]>            (GitHub only)
// SnapshotIo gains:   listNativeStacks?(): Promise<ForgeStack[]>
// SnapshotPr gains:   nativeStack?: NativeStackRef | null         (absent === null; no fixture breaks)
// adapterSnapshotIo(adapter, repoRoot, cacheFile, stackApi?: StackApiStatus)  // default 'unknown'
// PickParentResult 'defer' reason: 'depth' | 'native-stack'
// guardNativeMember(action: 'retarget'|'merge'|'parent', pr: SnapshotPr) -> { allowed: boolean; reason?: string }
```
CLI `scripts/native-stack.ts guard --action merge|retarget|parent --pr N --repo-slug <o/r> --repo-root <abs>`: exit 0 allowed, 1 refused, 2 usage, 3 could not decide (same meanings as `stack-check.ts`). No config key is added.

## Dependency Blast-Radius
`SnapshotPr`/`OpenPrSnapshot` consumers: `scripts/lib/stack-overlap.ts`, `scripts/lib/stack-lifecycle.ts`, `scripts/stack-check.ts`, `scripts/stack-parent.ts` and their tests; `nativeStack` is optional so all existing fixtures are TRANSPARENT. `PickParentResult` `defer` gains a reason: `stack-check.ts` (defer formatter) is the one formatting consumer (BREAKING until updated, T4). `adapterSnapshotIo` has two production callers (`stack-check.ts`, `stack-parent.ts`), both updated; the new parameter is optional. `changeBase` has one caller. PR body must carry `## Blast-Radius Evidence` with an `executed: bun test <the snapshot/overlap/check/repair/native-stack test files> -> <pass counts>` line (V-INT-05), run via CI evidence per `ci-first-verification.md`.

## Execution Strategy & Stop Conditions
- Fixture first: `scripts/lib/forge-adapter/fixtures/stacks-response.json` is the verbatim live response (read-only `gh api repos/CorentinLumineau/blackhole/stacks`). It holds only closed stacks today; open linear and fan-out cases in tests are synthetic variants of the same verified row shape and are labelled so. If the live response lacks `pull_requests[].head.ref`, stop and return to the planner.
- If position cannot be derived from the base chain for a member set, then abort the position logic and mark every member `nativeStack: null` (fail closed to manual); never order by API array order.
- If a guard test passes before its guard exists, then revert and tighten the test (red-before-green, V-TEST-11).
- If the stacking test group fails after wiring, then revert the wiring commit; do not widen Touch-Paths.
- Verification is CI-first: locally only compile plus the named scoped files through `with-test-lock`; no full suite, `bun run verify` or `bun run build` locally beyond the one build the dist-tree diff needs.

## Task Breakdown
- [ ] **T0 Baseline**: run `with-test-lock bun test scripts/lib/open-pr-snapshot.test.ts scripts/lib/stack-overlap.test.ts scripts/stack-check.test.ts scripts/stack-repair.test.ts scripts/lib/native-stack.test.ts` before editing. — **AC**: pass counts quoted in the completion evidence; all green before any edit.
- [ ] **T2 Adapter read and fixture** (`types.ts`, `github.ts`, fixture; test first): `stacks?()` paginates `GET repos/{repo}/stacks?per_page=100&page=N` until a short page, bounded at 10 pages (overrun throws, like `BLOCKER_MAX_PAGES`); a non-zero status throws (never returns `[]`); maps rows to `ForgeStack`, keeping `open` stacks and `state: open` members. — **AC**: `bun test scripts/lib/forge-adapter/github.test.ts` parses the fixture into `ForgeStack[]` (stack number, member numbers, head refs); a runner stub returning a full page 10 times throws; a non-zero status throws; `grep -c "stacks" scripts/lib/forge-adapter/gitea.ts scripts/lib/forge-adapter/gitlab.ts` prints 0 for both. The new test fails before `stacks` exists.
- [ ] **T3 Snapshot** (`open-pr-snapshot.ts`): `SnapshotIo.listNativeStacks?`, `SnapshotPr.nativeStack?`; membership from the API, `position`/`size` from the base/head chain among members. A member set that is not a single linear chain, a fork head, or a member absent from the open-PR list marks every member of that stack `nativeStack: null`. `adapterSnapshotIo` binds the read only when `stackApi === 'available'` and `adapter.forge === 'github'` and the adapter has `stacks`. A failing read with `available` makes the snapshot `unknown`. — **AC**: `bun test scripts/lib/open-pr-snapshot.test.ts`: (a) with `stackApi !== 'available'` the `listNativeStacks` spy has 0 calls and every PR has `nativeStack` null/absent; (b) a 3-member linear stack yields positions 1,2,3 and size 3; (c) a fan-out stack (two PRs based on one member's head) and a fork-head member yield null for all members; (d) a read error with `available` gives `status: 'unknown'`; existing fixtures unchanged and green.
- [ ] **T4 Guards** (`native-stack.ts`, wiring): `guardNativeMember`: a PR with `nativeStack` null/absent is always allowed (today's behaviour); `retarget` of any member refused (G1); `merge` allowed only at `position === 1`, refusal reason names the bottom PR number (G2); `parent` allowed only at `position === size`, otherwise `pickParent` returns `{kind:'defer', reason:'native-stack', parent}` (G3). Wire G1 in `stack-repair.ts` `changeBase` before the PATCH (refusal returns the existing `{ok:false, base:null, detail}` shape); G2 as `scripts/native-stack.ts guard --action merge` called from `phase-loop.md` Step 0.8; G3 inside `pickParent`; `stack-check.ts` formats the `native-stack` defer reason; `stack-check.ts` and `stack-parent.ts` pass the recorded `stack_api` (read from `run-context.json` via `readRecordedStackApi`; absent or unreadable is `unknown`). — **AC**: `bun test scripts/lib/native-stack.test.ts scripts/native-stack.test.ts scripts/lib/stack-overlap.test.ts scripts/stack-check.test.ts scripts/stack-repair.test.ts`: for a 3-member stack `merge` is allowed at position 1 only, `retarget` refused at 1-3, `parent` allowed at 3 only; a non-member and a `stack_api: unknown` run behave exactly as before; a refused retarget makes 0 PATCH calls (runner spy); CLI exit codes 0/1/2/3 each covered; `grep -rn "changePrBase(" scripts --include=*.ts | grep -v test` shows `stack-repair.ts` behind the guard.
- [ ] **T6 Docs and ADR** (`src/references/*`, ADR-051): `forge-channels.md` row `List stacks`: `gh api repos/{repo}/stacks` / `GET repos/{repo}/stacks?per_page=100&page=N` / MCP `none, use rest`; `queue-dag.md` Step 3b: a member of an open native stack is offered as parent only when it is the top; `merge-gate.md` § 8 and `phase-loop.md` Step 0.8: a native member is merged only as the bottom, never retargeted; ADR-051 `## Post-acceptance amendments` entry pointing at ADR-078 (D4 unchanged for Blackhole's own actions); reword the `ARCHITECTURE.md` Active Constraint "follow in a later slice" clause. — **AC**: `bun test scripts/stack-docs-contract.test.ts scripts/verify.stacking-only.test.ts` green; `grep -c "Stacking is the only behavior" src/references/queue-dag.md src/references/merge-gate.md src/references/config-template.md src/references/phase-loop.md` shows no file dropping to 0; `grep -n "stacks" src/references/forge-channels.md` shows the new row; `grep -n "ADR-078" documentation/decisions/ADR-051-stacking-only-overlap-strategy.md` shows the amendment; `grep -n "stack" src/references/config-template.md` shows no new key.
- [ ] **T7 Verify integrity**: compile touched files, run only the named scoped files, push, read CI. — **AC**: every file named above green, quoted; PR body carries `## Blast-Radius Evidence` with an `executed:` line, `## Proof`, and `Closes #1802`; CI `verify` job status on the pushed head quoted green.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
