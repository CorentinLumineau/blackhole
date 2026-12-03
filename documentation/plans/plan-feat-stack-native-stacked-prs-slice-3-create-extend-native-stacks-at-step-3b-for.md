---
type: plan
summary: "Slice 3 of native stacked PRs: decide and apply POST /stacks or /stacks/{n}/add for a linear chain in the single native-stack seam, with per-child manual fallback on tree, fan-out, foreign parent, 422, 403 and 409, and no config key"
status: archived
outcome: implemented
review_trigger: "on issue-close #1743"
created: 2026-12-03
last_updated: 2026-12-03
related:
  - documentation/decisions/ADR-078-github-native-stacks-detected-never-configured.md
  - documentation/investigations/research-github-native-stacked-prs-rest-api.md
  - documentation/audits/analysis-issue-1626.md
---

# Plan - Issue #1743

## Objective
Slice 3 of #1626: let Blackhole create or extend a GitHub native stack for the child of a stacked PR, only for a linear chain, with a per-child fall back to today's base-branch stacking. The decision and the REST calls live in the single seam `scripts/lib/native-stack.ts`; no second module, no config key (R-005, V-STACK-03). When `stack_api` is not `available`, the manual path is the only path taken.

Preconditions (hard, see Execution Strategy): slice 1b (#1802, snapshot `nativeStack`, guards, adapter `stacks` read) and slice 2 (#1742, live write probe settling U1-U4) are merged on `origin/main`. At plan base (d0aadb238) neither is merged: `native-stack.ts` holds only the probe, and there is no `nativeStack` snapshot field.

## Touch-Paths
- `scripts/lib/native-stack.ts` (decision `decideNativeStack`, executor `applyNativeStack`)
- `scripts/lib/native-stack.test.ts` (decision-table test, executor error-mapping tests)
- `scripts/stack-native.ts` (thin CLI entry for the playbook, `parseFlags` from `scripts/lib/argv-flags.ts`)
- `scripts/stack-native.test.ts`
- `src/references/queue-dag.md` (Step 3b: new step after the child PR opens, the native call and its fall back)
- `src/references/merge-gate.md` (one sentence in § 7: a native member is never repaired by replay; cite ADR-078, only if #1802 has not already said it)
- `documentation/decisions/ADR-078-github-native-stacks-detected-never-configured.md` (`## Post-acceptance amendments` entry citing #1743: Decision 4 relaxed for creation, R-005 re-check, D5 restack made operative on slice 2 evidence)
- `documentation/reference/product-principles.md` only if the R-005 re-check finds it needs a note; otherwise untouched
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Owner-gated paths: none found; no `contributor-contract.json` exists on `origin/main`.

## Documentation Impact
- `src/references/queue-dag.md` Step 3b and the ADR-078 amendment (above). The `Stacking is the only behavior: no config key turns it off.` sentence in `queue-dag.md` stays verbatim (`stacking-only.check.ts` reads it).
- `documentation/decisions/INDEX.md`: summary cell of ADR-078 only if the amendment changes its one-line claim ("Blackhole never ... parent-stacks"); the index is ADR-style, edit the row in place. No new file under `documentation/`, so no search-before-write.

## Critical Files
- `scripts/lib/native-stack.ts`
- `scripts/lib/forge-adapter/cli.ts`
- `scripts/checks/stacking-only.check.ts`
- `src/references/queue-dag.md`
- `documentation/decisions/ADR-078-github-native-stacks-detected-never-configured.md`

## Codebase Conventions
- `scripts/lib/native-stack.ts` is the single seam (ADR-078 D3). Pure functions with an injected REST function (`StackApiProbeFn` style, `probeFn ?? runGhApi`) so tests never touch the network; mirror `probeStackApi`'s retry loop (`PROBE_RETRIES = 2`, `isTransient`) rather than writing a second one (V-INT-02).
- REST goes through `runGhApi(method, endpoint, body)` (ADR-048, `scripts/lib/forge-adapter/cli.ts:58`); errors are classified from `stderr` `HTTP nnn` text as `classifyStackApiResponse` does. Slugs validated with the existing `isValidRepoSlug`.
- Fail closed: anything that is not an explicit `available` plus a verified linear shape returns `manual`; `useNativeStack(stackApi)` is the only gate on `available` (`native-stack.ts` last export).
- CLI shape follows `scripts/stack-parent.ts` (`parseFlags`/`requireFlag`, JSON on stdout, V-ARGV-01) and is invoked by source path, never a `package.json` alias (V-INVOKE-01).
- Orchestrator is the sole writer of `queue.json`; the CLI prints a JSON verdict and writes no state (`blackhole-state.md` § Single-writer invariant). Branch base stays set by `stacked_on`/`parent_branch` exactly as today, so a `manual` verdict needs no extra work.
- Unit tests use `bun:test` beside the source (`*.test.ts`); write failing tests first, do not execute them locally (owner rule: CI verifies).
- Comments: rationale once, at the definition; no issue numbers in source comments (V-DOC-05/06).

## Database/API Schema Changes
No `queue.json`, config or run-context schema change. New exported types in `native-stack.ts` (baseline, shapes only; exact REST payload field names are fixed from slice 2's research note, not guessed here):

```ts
export type NativeStackParent = {
  pr: number; headRepo: string | null; baseRef: string; headRef: string;
  nativeStack: { number: number; position: number; size: number } | null; // from #1802 snapshot
  openChildren: number[]; // other open PRs whose base ref is this parent's head ref
};
export type NativeStackDecision =
  | { action: 'create'; reason: string }   // POST /stacks
  | { action: 'extend'; stack: number; reason: string } // POST /stacks/{n}/add
  | { action: 'manual'; reason: string };
export const decideNativeStack = (i: { stackApi: StackApiProbeResult | null | undefined; repo: string; targetBranch: string; child: { pr: number; headRepo: string | null }; parent: NativeStackParent | null }): NativeStackDecision;
export type ApplyResult = { action: 'created' | 'extended' | 'manual'; reason: string; attempts: number };
export const applyNativeStack = (decision: NativeStackDecision, i: {...; call?: StackApiProbeFn-like }): ApplyResult;
```

Decision rules: `create` only when stackApi `available`, parent and child head in `repo` (same repo, no fork), parent `baseRef === targetBranch`, parent `nativeStack === null` (bottom of a chain), and `openChildren` is exactly `[child.pr]`. `extend` only when parent `nativeStack.position === size` (top of an open stack), the stack's base is `targetBranch`, and `openChildren` is exactly `[child.pr]`. Everything else (tree, fan-out, fork or cross-repo parent, parent mid-stack, no parent, `unknown`/`unavailable`/missing `stackApi`) is `manual`. `applyNativeStack`: HTTP 422 and 403 return `manual` at once (no retry); 409 is retried twice, then `manual`; a 5xx or timeout follows the probe's transient retry then `manual`. A `manual` result is never an error exit.

## Execution Strategy & Stop Conditions
- If `origin/main` at implement time lacks the `nativeStack` snapshot field or `stacks` adapter read (#1802 unmerged), then stop and return blocked naming #1802; do not re-implement them here.
- If the slice-2 research note (#1742) is absent, or records that a server-side restack of a native member does not happen or leaves the child CONFLICTING, then stop and return blocked naming #1742; ADR-078 D5 makes restack operative only on that evidence.
- If the slice-2 note shows the `POST /stacks` or `/add` body differs from the shape coded here, then revise the executor and its test fixture from the note, never from memory.
- If `stacking-only.check.ts` fails after the doc edits, then revert the offending key or sentence change; adding any config key is out of scope.
- If the diff touches a file outside Touch-Paths, then revert it (V-SCOPE-02).
- If the generated trees differ after `bun run build` in an unexpected path, then abort and report the target.

## Task Breakdown
- [ ] **Failing decision-table test**: in `scripts/lib/native-stack.test.ts`, a table test over `decideNativeStack` with rows linear (-> create), top of open stack (-> extend), tree, fan-out, foreign (fork and cross-repo) parent, parent mid-stack, and `stack_api` of `unknown`, `unavailable`, `null` (-> manual). — **AC**: the test file contains one named case per row listed, each asserting `action` and a `reason` substring; before the implementation it fails on a missing export.
- [ ] **Failing executor error-mapping test**: `applyNativeStack` with a fake call: 422 -> manual with 1 attempt, 403 -> manual with 1 attempt, 409 twice then 200 -> created with 3 attempts, 409 three times -> manual with 3 attempts, 5xx follows the probe retry. — **AC**: the cases exist, assert `attempts`, and fail before the implementation.
- [ ] **Implement `decideNativeStack` and `applyNativeStack`** in `scripts/lib/native-stack.ts`, reusing `useNativeStack`, `isTransient`/retry constant and `runGhApi`. — **AC**: `grep -n "stack_api\|config" scripts/lib/native-stack.ts` shows no config read; both tests pass in CI on the pushed head; the manual path is reached for every non-`available` status (asserted by the table test).
- [ ] **CLI `scripts/stack-native.ts` + test**: flags `--repo-slug`, `--child-pr`, `--parent-pr`, `--target-branch`, `--stack-api`; prints the `ApplyResult` JSON, exit 0 on `manual`. — **AC**: the CLI test passes `--stack-api unknown` and `unavailable` and asserts no REST call is made and output action is `manual`; `V-ARGV-01`/`V-INVOKE-01` checks stay green in CI.
- [ ] **Playbook**: add the post-PR-open native step to `src/references/queue-dag.md` Step 3b (invoke by source path, read `stack_api` from `run-context.json`, state that `manual` leaves the existing base-branch stack untouched and that no config key exists), then `bun run build`. — **AC**: `stacking-only.check.ts` (V-STACK-03) green in CI; the canonical sentence still present in `queue-dag.md`; committed generated trees match `bun run build` output (CI drift check green).
- [ ] **ADR-078 amendment**: append a `## Post-acceptance amendments` entry citing #1743 that (a) relaxes Decision 4 for creation of linear stacks, (b) records the R-005 re-check (no toggle, availability probed, Blackhole itself never rebases or force-pushes, server-side restack accepted per D5 on slice 2 evidence), (c) keeps `merge-async` out of scope (slice 4, #1773). — **AC**: the section exists, names issue #1743 and R-005, and `adr-status`/`adr-supersession` checks (V-ADR-01..06) are green in CI; `documentation/decisions/INDEX.md` row stays consistent with the file (V-ADR-02).
- [ ] **CI verification**: push, read `gh pr checks` on the pushed head. — **AC**: every required check green on the head SHA, job names and statuses quoted in the completion evidence.

## Sprint Contract
Done when: the decision table covers linear, tree, fan-out, foreign parent, 422, 403 and 409 and is green in CI; the manual path is the only path when `stack_api` is not `available`; no config key exists and `stacking-only.check.ts` is green; the ADR-078 amendment records the R-005 re-check; all within Touch-Paths and `scripts/lib/native-stack.ts` as the sole seam.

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
