---
type: plan
status: archived
outcome: implemented
summary: "The file-backed merge train must not merge the next ready PR while the target branch's own checks are red, pending or unreadable."
review_trigger: "on issue-close #2116"
created: 2026-12-09
last_updated: 2026-12-09
related: []
---

# Plan - Issue #2116

## Objective
The file-backed merge train (`scripts/merge-train.ts step`) must not merge the next ready PR while the target branch's own checks are red or pending, or cannot be read. Today `step` merges the first `ready` PR from that PR's own readiness alone, so two individually green PRs can turn `main` red and the sweep keeps merging (incident 2026-12-03, #1838 and #1877/#1878). Fix is in the train (the only scripted sweep); the manual sweep in `merge-gate.md` § 4 gets the same stated step.

Design choice (hard alternative named): re-running `verify` against a merge of each PR with new `main` was rejected as an effort-8 CI redesign (that is what opt-in `batch_verify` already does); a fail-closed tip-of-target check-run read is effort 3 and covers the issue's second option ("run verify on main after each merge and stop the sweep on red").

## Touch-Paths
- `scripts/merge-train.ts`
- `scripts/merge-train.test.ts`
- `scripts/lib/merge-gate/merge-train.ts`
- `scripts/lib/merge-gate/merge-train.test.ts`
- `scripts/lib/forge-adapter/github-rest.ts`
- `scripts/lib/forge-adapter/github-rest.test.ts`
- `src/references/merge-gate.md` plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/merge-gate.md` § 4 and its "File-backed merge train" subsection (queue-file `target_branch` field, the target-health step, the manual-sweep equivalent). No companion file changes: `ARCHITECTURE.md` and `documentation/decisions/INDEX.md` unaffected.

## Task Steps
1. `github-rest.ts`: add `viewBranchHeadSha(repo, branch)` (`GET repos/{repo}/commits/{branch}`, return `.sha`, throw when absent), mirroring `viewCommitDate`.
2. `lib/merge-gate/merge-train.ts`: add optional queue field `target_branch` (string, default `main`; validated in `parseQueue`), and a pure `targetHealthBlock(verdict)` returning a reason string or null, where verdict is the existing `CiVerdict` (`ci-verdict.ts`) or a read failure. Only `green` passes; `red`, `pending` and read failure all block (fail closed).
3. `scripts/merge-train.ts`: add `targetHealth: (repo, branch) => CiVerdict` to `StepDeps`; `makeDeps` wires it as `viewBranchHeadSha` then `listCheckRunsSnapshot` then `checksFromSnapshot` then `ciVerdict` (reuse, `V-INT-02`; honour `merge_ready.required_checks` / `ignored_checks` the same way PR readiness does). In `step`, after classification and before the write-ahead `merging` persist, evaluate the gate when a `ready` PR exists. On block: do not merge, leave the PR `queued`, return `action: 'none'` with a `target` field `{branch, state, reason}` in the result and the `--json` output; persist. A thrown read becomes a block with the message.
4. `src/references/merge-gate.md` § 4: add a step-3 sub-bullet "before each merge, read the target branch tip's check verdict and stop the sweep on red, pending or unreadable", and document `target_branch` and the `target` result field under "File-backed merge train".
5. Run `bun run build` and commit the regenerated dist trees (no hand-edit).
- [ ] Tests first, see Task Breakdown.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run `bun test scripts/merge-train.test.ts scripts/lib/merge-gate/merge-train.test.ts scripts/lib/forge-adapter/github-rest.test.ts`. — **AC**: baseline pass counts quoted in the completion evidence.
- [ ] **Write Failing Tests**: in `scripts/merge-train.test.ts` (fake-deps seam) add: two queued PRs both `ready`, `targetHealth` red, so `step` returns `action: 'none'`, `runMerge` is never called, the PR stays `queued`, and `target.state` is `red`; same for `pending` and for a throwing read (fail closed); a green target merges as before (regression); the second `step` after the target turns green merges. In `merge-train.test.ts` cover `parseQueue` `target_branch` default and invalid type, and `targetHealthBlock`. In `github-rest.test.ts` cover `viewBranchHeadSha`. — **AC**: each new test fails for the expected reason (no merge-blocking on red target) before implementation (`V-TEST-01/02`), and none is an existence-only assertion (`V-TEST-11`).
- [ ] **Implement Minimal Logic**: steps 1-3 above, restricted to Touch-Paths. — **AC**: the new tests pass; no file outside Touch-Paths modified.
- [ ] **Docs**: step 4, then `bun run build`. — **AC**: `bun run verify` quoted green, including generated-tree drift and `V-GATE-02`/content-gate budgets for `merge-gate.md`.
- [ ] **Verify Integrity**: full test suite and lint. — **AC**: `bun run verify` and `bun test` green, quoted. Grep-to-zero sweeps: none in this plan.

## Sprint Contract
Bugfix: implementer's Bugfix Gate applies (root cause: no target-branch health read in the per-PR path, per `.blackhole/plans/issue-2116-investigation.md`, confidence 75). Open item carried from the investigation, not resolved by this plan: whether the 2026-12-03 sweep ran `merge-train.ts` or a manual `gh pr merge` loop; the step-4 doc edit covers the manual path in prose only, with no script change (`V-YAGNI-01`). `merge-batch.ts`, `batch-verify.ts` and the `batch_verify` opt-in are deliberately untouched (listed in the queue's `touch_paths` but not needed).

Pareto: Gain 7, Effort 3, Priority 7 x 8 = 56 (>= 30).
