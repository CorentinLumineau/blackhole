---
issue: #1692
type: plan
summary: "Refuse a dash-leading branch before git fetch in stack-repair.ts and merge-base-guard.ts (V-SEC-01)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1692"
created: 2026-11-30
last_updated: 2026-11-30
---

# Plan - Issue #1692

## Objective
Refuse a dash-leading branch name before it reaches `git fetch` in `scripts/stack-repair.ts` and `scripts/merge-base-guard.ts`, matching the guard PR #1691 added to `scripts/lib/repo-state-kind.ts` (`trackedStateBehind`), so a config- or queue-derived value such as `--upload-pack=...` is never parsed by git as an option (V-SEC-01, BLOCK).

Remote note: both scripts hard-code the remote as the literal `origin` (`stack-repair.ts:390`, `merge-base-guard.ts:127`), so only the branch is attacker-influenced; a `remote` guard has nothing to guard here and is not added (V-YAGNI-01).

Reachability (verified against `88d3d46`): `parseFlags` (`scripts/lib/argv-flags.ts`) never binds a `--`-prefixed token as a value, so over argv only a single-dash value (`-oFoo`, `-q`) gets through; a `--upload-pack=...` branch arrives via the queue (`parent_branch`, `stack-repair.ts:205`/`:278`) and the `--parent-branch` fallback. The guard must therefore reject any leading `-`, not just `--`.

## Touch-Paths
- `scripts/stack-repair.ts`
- `scripts/stack-repair.test.ts`
- `scripts/merge-base-guard.ts`
- `scripts/merge-base-guard.test.ts`

No `src/**` file changes, so no generated dist trees and no `bun run build` diff expected. No owner-gated path: this repo has no `contributor-contract.json`, and none of the four paths is a workflow, secret or deploy file.

## Documentation Impact
None — internal input validation in two CLI scripts; no flag, exit-code table or documented behavior changes beyond one new refusal of an input that was never valid. `src/references/merge-conflict-protocol.md` and `merge-risk.md` mention the scripts but describe no branch-name rules.

## Codebase Conventions
- Guard shape to mirror: `scripts/lib/repo-state-kind.ts:34-37` — `startsWith('-')` check, refuse with a message naming the value, before the `git fetch` spawn. Its test (`scripts/lib/repo-state-kind.test.ts:133-142`) feeds dash-leading values and asserts the refusal; copy that style.
- `stack-repair.ts`: all `git` calls go through the injectable `GitRunner` (`realGit`, `scripts/lib/stack-merge.ts`); `gitFetch` (line 390) is the single choke point for both fetch call sites (`applyOneRepair` line ~401 and the restack path line ~582). Guard there, not at each call site.
- `merge-base-guard.ts`: the only `git fetch` is in `runPostMerge`'s `readLog` (line 127). Input validation there already uses `usage()` (exit 2, e.g. `!path.isAbsolute(repoRoot)`); exit 3 (`unavailable`) means "verification could not run" and must not be reused for bad input.
- Tests: `bun:test`, `describe/test`; merge-base-guard tests spawn the CLI via `runGuard`/`postMerge` and `originBackedRepo()`; stack-repair tests inject a recording `GitRunner` (see the counting runner near `stack-repair.test.ts:985`).
- Decision Record: Context — two more `git fetch` sites take an unvalidated branch. Alternatives — (easy) inline one-line `startsWith('-')` per file; (hard) extract a shared `isOptionLike` helper and also refactor `repo-state-kind.ts`; (alt) `--end-of-options`. Choice — inline guard in each file. Rationale — a one-line predicate is under the V-DRY threshold, widening Touch-Paths to an already-merged, tested file buys nothing, and `--end-of-options` needs a newer git than the guard does and would make the failure silent instead of a named refusal. Confidence — High. If a fourth site appears, extract the helper then.
- Out of scope, noted not fixed (Scout): other `child.branch` / `origin/${base}` uses are either `origin/`-prefixed (cannot be options) or `push`/`merge` paths outside this issue.

## Task Steps
1. **stack-repair.ts**: in `gitFetch`, return `false` without calling the runner when `branch.startsWith('-')`, after logging one stderr line naming the refused value (e.g. `refusing branch starting with '-': <value>`). Both call sites already turn `false` into a failure exit (`applyOneRepair` returns `false`; restack path returns `1`).
2. **merge-base-guard.ts**: in `runPostMerge`, after the existing `args.pr`/`repoRoot` validation and before the first `git fetch`, call `usage()` (exit 2) when `branch.startsWith('-')`, with the same one-line stderr message. Pre-merge mode never fetches; leave it unchanged.
3. **Tests (red first)**: add one test per file as specified in the AC below; run each against the unguarded code to see it fail, then add the guard.

## Task Breakdown
- [ ] **TDD baseline**: with host-protection gates read, run `with-test-lock bun test scripts/stack-repair.test.ts` and `with-test-lock bun test scripts/merge-base-guard.test.ts` once, one at a time. — **AC**: both files green before edits; pass counts quoted in the completion evidence.
- [ ] **stack-repair guard + test**: add to `scripts/stack-repair.test.ts` a test that drives the repair path (recording `GitRunner`) with a queue/parent branch of `--upload-pack=touch pwned` and with `-oFoo`, and asserts (a) the command exits non-zero / reports failure, (b) the recorder saw no call whose args include the dash-leading value, (c) stderr names it. Then guard `gitFetch`. — **AC**: the new test fails on `88d3d46` code (the recorder sees `['fetch','--quiet','origin','--upload-pack=touch pwned']`) and passes with the guard; deleting the `startsWith('-')` line turns it red again.
- [ ] **merge-base-guard guard + test**: add to `scripts/merge-base-guard.test.ts` a post-merge CLI test against `originBackedRepo()` with `--target-branch -q` (a valid git option, so unguarded code would run the fetch and not exit 2) asserting exit status `2`, stderr containing `Usage:` or the refusal line, and no fetch side effect. Then guard `runPostMerge`. — **AC**: test fails on current code (status is not 2) and passes with the guard; removing the guard line turns it red.
- [ ] **Verify**: `with-test-lock bun test scripts/stack-repair.test.ts`, `with-test-lock bun test scripts/merge-base-guard.test.ts`, then `with-test-lock bun run verify`; no `bun run build` required because no `src/` file changes (run it only if `git status` shows a `src/` edit). Never the full `bun test`. — **AC**: both scoped files green, `bun run verify` exit 0, outputs quoted; `git diff --name-only` lists only the four Touch-Paths.
- [ ] **Scout Check**: record one Improvement Record for the changed code (or "already clean"). — **AC**: record present in the completion evidence.

## Sprint Contract
Done when both guards ship with a test each that is demonstrably red without its guard (V-TEST-11), the four Touch-Paths are the only files changed, scoped tests plus `bun run verify` are green, and the PR body cites V-SEC-01 and `Closes #1692`.

## Threat screen (security_review_required: true)
Auth/authz change: no. Reads or writes user data: no. Adds or modifies an endpoint: no. Screen passed; Quick Track retained.

## Pareto
Gain 6, Effort 2, Priority 6 x (11 - 2) = 54 (>= 30, proceed).
