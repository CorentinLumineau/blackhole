---
issue: #1629
plan_base_commit: 4cb5af16
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
package_root: null
rulings_checked_at: 7
ruling_conflicts: []
---

# Plan - Issue #1629

## Objective
Add `prUpdateBranch(number, expectedHeadSha)` to the forge adapter. GitHub calls `PUT repos/{repo}/pulls/{n}/update-branch` with `expected_head_sha`, so a PR that is only behind its base is refreshed without a worktree, local merge or rebase. Gitea and GitLab return an explicit `UNSUPPORTED` verdict. A thin CLI (`scripts/pr-update-branch.ts`) and one Step 0.5 playbook paragraph make the call reachable. No force push, no new token ceilings. Pareto: Gain 6, Effort 4, Priority 42 (>= 30).

## Touch-Paths
- `scripts/lib/forge-adapter/types.ts`
- `scripts/lib/forge-adapter/github-rest.ts`
- `scripts/lib/forge-adapter/github.ts`
- `scripts/lib/forge-adapter/gitea.ts`
- `scripts/lib/forge-adapter/gitlab.ts`
- `scripts/lib/forge-adapter/index.ts`
- `scripts/lib/forge-adapter/github.test.ts`
- `scripts/lib/forge-adapter/gitea.test.ts`
- `scripts/lib/forge-adapter/gitlab.test.ts`
- `scripts/pr-update-branch.ts` (new)
- `scripts/pr-update-branch.test.ts` (new)
- `src/references/merge-conflict-protocol.md` plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/merge-conflict-protocol.md` (Step 0.5 gains a "behind but clean" paragraph and one Edge-cases row). No ADR and no `documentation/INDEX.md` change. The adapter method is documented by its JSDoc in `types.ts`.

## Critical Files
- `scripts/lib/forge-adapter/types.ts`
- `scripts/lib/forge-adapter/github-rest.ts`
- `src/references/merge-conflict-protocol.md`

## Codebase Conventions
- GitHub backend is REST through `runGhApi`/`runGhApiRestJson` in `cli.ts` (ADR-048); pure mappers and REST helpers live in `github-rest.ts` and the adapter class in `github.ts` only delegates (see `changePrBase` at `github-rest.ts`, `prChangeBase` at `github.ts:163`).
- GitHub tests mock `child_process.spawnSync` via `mockApi` (`github.test.ts:~40`); no real forge is ever called. Gitea tests use `teaApi`, GitLab tests the existing glab spy.
- Unsupported operations on a backend: GitLab `prChangeBase` throws `not-supported:` (`gitlab.ts:140`). This plan deliberately returns a verdict instead of throwing, since "behind" refresh is an optimisation and the caller must fall back to the existing local path without a try/catch.
- Merge, never rebase (ruling `stacking-is-the-only-behavior`): update-branch is a server-side merge of base into head, so it is compatible. No ruling conflicts.
- Scripts parse argv with `parseFlags`/`requireFlag` from `scripts/lib/argv-flags.ts`; playbook prose invokes `bun run --cwd <abs repo-root> scripts/<file>.ts` (V-INVOKE-01, V-CWDPIN-01).

## Database/API Schema Changes
Public interface change (V-API-01 baseline), in `types.ts`:
```ts
export interface PrUpdateBranchResult {
  verdict: 'UPDATED' | 'CONFLICT' | 'STALE-HEAD' | 'UNSUPPORTED' | 'FAILED';
  detail?: string;
}
// ForgeAdapter
prUpdateBranch(number: number, expectedHeadSha: string): Promise<PrUpdateBranchResult>;
```
Verdict meaning: `UPDATED` = forge accepted (HTTP 202, merge is asynchronous, so the head changes and CI reruns); `CONFLICT` = 422 merge conflict (caller falls through to the existing Step 0.5 conflict path); `STALE-HEAD` = 422 because `expected_head_sha` no longer matches the head (caller re-reads the PR and retries once at most); `UNSUPPORTED` = backend has no safe equivalent; `FAILED` = any other non-zero result (403, fork PR with maintainer edits off, 404, 5xx), `detail` carries stderr, never thrown. Only `ForgeAdapter` implementers are the three adapter classes (verified by grep: no test fakes).

## Execution Strategy & Stop Conditions
- Gitea `POST pulls/{n}/update?style=merge` has no `expected_head_sha`, so a stale-head race cannot be excluded. If a safe expected-head guard is not available, return `UNSUPPORTED` and do not call it. GitLab `PUT merge_requests/{iid}/rebase` rewrites history (a force push), which the issue forbids, so it is `UNSUPPORTED`.
- If the classifier cannot tell a 422 conflict from a 422 stale head by stderr text, then classify as `FAILED` with the raw stderr, never as `UPDATED`.
- If the mocked-spawn test shows any call other than the single PUT, then stop and remove the extra call (no read-back loop, the head changes asynchronously).
- If a generated mirror needs a build, then run `bun run build` once through `with-test-lock` after the free-memory gate (MemAvailable >= 2500 MB); if it fails, then revert the playbook edit and report.

## Task Breakdown
- [ ] **Baseline**: run only `scripts/lib/forge-adapter/github.test.ts` through `with-test-lock` before editing. — **AC**: `bun test scripts/lib/forge-adapter/github.test.ts` exits 0, pass count quoted.
- [ ] **Tests first (GitHub)**: in `github.test.ts` add cases using `mockApi`: 202 gives `UPDATED` and exactly one call `['PUT','repos/owner/repo/pulls/4/update-branch',{expected_head_sha:'abc123'}]`; 422 "merge conflict" gives `CONFLICT`; 422 "Head branch was modified" gives `STALE-HEAD`; 403 and an unrecognised 422 give `FAILED` with stderr in `detail`. — **AC**: the five tests fail (method missing) before implementation, pass after.
- [ ] **Tests first (Gitea, GitLab)**: assert `prUpdateBranch` resolves `{verdict:'UNSUPPORTED', detail}` and makes zero spawn/API calls. — **AC**: two tests fail before, pass after; spawn spy `toHaveBeenCalledTimes(0)`.
- [ ] **Types and GitHub impl**: add `PrUpdateBranchResult` and the interface method; add `updatePrBranch(repo, number, sha)` plus exported pure `classifyUpdateBranchFailure(stderr)` in `github-rest.ts` using `runGhApi` (raw result, so status text is classifiable); delegate from `GitHubForgeAdapter`; export the type from `index.ts`. — **AC**: `bun test scripts/lib/forge-adapter/github.test.ts` green; `tsc`-level check of the touched files via the repo's typecheck on changed files only.
- [ ] **Gitea and GitLab impl**: return the `UNSUPPORTED` verdict with a one-line reason each. — **AC**: `bun test scripts/lib/forge-adapter/gitea.test.ts scripts/lib/forge-adapter/gitlab.test.ts` green.
- [ ] **CLI**: `scripts/pr-update-branch.ts --repo-slug <o/r> --forge <f> --pr <n> --expected-head-sha <sha>` prints the result JSON, exit 0 for `UPDATED`, 1 for `CONFLICT`/`STALE-HEAD`/`FAILED`, 3 for `UNSUPPORTED`; the run function takes an injected adapter. `pr-update-branch.test.ts` drives it with a stub adapter only. — **AC**: test asserts the exit code per verdict and that `--expected-head-sha` is required (missing flag exits 2); no real forge call.
- [ ] **Playbook**: in `merge-conflict-protocol.md` Step 0.5, when `mergeStateStatus == BEHIND` and `mergeable == MERGEABLE`, run the CLI with the PR's `headRefOid`; on `UPDATED` STOP this issue's merge for the turn (head changed, CI reruns, same as `restack`); on `UNSUPPORTED`/`STALE-HEAD`/`FAILED` proceed unchanged to step 1; add one Edge-cases row. Say explicitly: never force-push. — **AC**: `grep -c "pr-update-branch.ts" src/references/merge-conflict-protocol.md` is at least 1 and the V-INVOKE-01 check (`bun test scripts/checks/playbook-invocation.check.ts` or its `.test.ts` sibling) passes.
- [ ] **Mirrors and verify**: one `bun run build` through `with-test-lock`, then commit generated trees. — **AC**: `git status` shows only Touch-Paths plus generated trees; CI is the full-suite evidence (push once).

## Sprint Contract
One PR, `Closes #1629`. Implementer ceiling 11,300 and reviewer ceiling 14,000 tokens unchanged. Verification is CI on the pushed head plus the per-file local runs above.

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
