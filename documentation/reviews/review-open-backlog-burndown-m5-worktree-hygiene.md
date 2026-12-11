---
type: review
summary: "Readiness review of PR #2186 (M5 worktree hygiene, closes #2109): READY on code, no BLOCK findings; merge waits on pr-lint and macOS CI still queued"
status: current
review_trigger: "on file change"
created: 2026-12-11
last_updated: 2026-12-11
related: [documentation/milestones/_active/open-backlog-burndown/milestone-5.md]
---

# Review: PR #2186, M5 worktree hygiene (closes #2109)

PR head `c54b7fbe5` on `initiative/open-backlog-burndown-m5`, one commit, against `main`.
Plan: `documentation/milestones/_active/open-backlog-burndown/milestone-5.md`.

## Verdict

**READY** on code: no BLOCK or WARN-level defect found. Merge is held only by CI that has not run yet (see Merge blockers).

## Evidence run in this review

| Command | Result |
|---|---|
| `bun test scripts/lib/worktree-removal.test.ts scripts/lib/merged-branch-cleanup.test.ts scripts/merged-branch-cleanup.test.ts scripts/worktree-path.test.ts` (PR worktree) | `117 pass, 0 fail, 256 expect() calls` |
| `bun run scripts/verify.ts` (PR worktree) | `117/117 checks passed` |
| `bunx tsc --noEmit -p .` filtered to the three changed scripts | no errors |
| `git diff --shortstat origin/main -- scripts src` | `8 files changed, 246 insertions(+), 27 deletions(-)`: 8 authored files, 273 lines, within the 12-file / 600-line budget |
| Open-PR file overlap on the 8 authored paths | none (no V-STACK-02 candidate) |

## Findings

| Severity | V-code | file:line | Finding | Fix |
|---|---|---|---|---|
| INFO | style | `scripts/lib/worktree-removal.test.ts:395` | Stray trailing comma: `fakeGit(refAnswers({}), )`. | Drop the `, `. |
| INFO | style | `scripts/lib/worktree-removal.ts:130` | The `unpushedProof` doc comment is not reflowed after the P2b insert: "falls through. P1: no commit" breaks mid-sentence onto a short line. | Reflow the comment block. |
| INFO | style | `scripts/merged-branch-cleanup.ts:28`, `scripts/worktree-path.ts:12` | Header comment lines run well past the surrounding line width. | Wrap to the file's width. |
| INFO | style | `scripts/merged-branch-cleanup.ts:106` | `resolveWorktreeRoot(config, campaignDir, undefined, mainWorktreeTop(...))` passes `undefined` positionally to reach the fourth parameter. Correct (default `os.tmpdir()` applies), just less readable. | Optional: an options object, or leave as is. |
| INFO | docs | `src/references/config-template.md:38` (outside the PR diff) | The `scratchpad_dir` row does not say that a relative value resolves against the main worktree (it never said how relative values resolve, so it is incomplete, not stale; the plan scoped it out). | Optional one-clause follow-up: "a relative value resolves against the main worktree". |
| INFO | V-TEST-02 (process) | PR history | The plan asked for one commit per task with tests first; the PR is one squashed commit, so red-before-green cannot be read from history. Every new branch of logic has a test, and the tests fail without the change by construction (the replaced detached test asserted the old skip). | None needed for merge. |

No CRITICAL, HIGH, BLOCK or WARN findings. Checked and clean:

- **Correctness of P2b** (`worktree-removal.ts:140`): `merge-base --is-ancestor HEAD <mergedHead>` exit 0 proves every commit in HEAD was in a merged PR head. Exit 1, unknown object (head never fetched) and errors all fall through to P1/P3, so the check fails closed. A commit past the PR head is not an ancestor and stays `unpushed-commits` (real-git test).
- **Detached path** (`worktree-removal.ts:313-327`): ancestry of `<remote>/<target>` is required, then the unchanged `assessWorktreeRemoval` runs (locked, contains-worktree, ignored state, claims by `wt-<n>` dir name via `issuesOf`, peers, grace, dirty, unpushed proof), and removal still goes through the shared two-phase assess-then-remove. PR lists load only when a branch-attached candidate exists (`:283`).
- **Nested root** (`worktree-path.ts:33-38`): `mainWorktreeTop` reuses `gitCommonDir`/`realDeps` (no V-INT-02 reimplementation); from the main clone git answers a relative `.git`, so it returns null and nothing changes; absolute and unset `scratchpad_dir` are unchanged. Already-nested legacy `wt-*` stay in sweep scope because `sweepStaleWorktrees` also scopes every registered worktree's `.blackhole/.tmp` (`:276`).
- **Guards unchanged**: `assessWorktreeRemoval` body is untouched except the P2b line; no branch delete path added.
- **Security / V-SEC-14**: only read-only git subcommands added (`merge-base`); the read-only-subcommand test was extended to include it.
- **SOLID/DRY**: `isAncestor` is one helper shared by P2b and the detached path; no duplication over 3 lines.
- **Docs currency**: `src/references/recovery-protocol.md` §5 step 2a and §6(c) updated; mirrors regenerated (verify mirror-freshness passes).
- **V-GIT-01**: PR body carries `Closes #2109`, `## Proof` and `## Blast-Radius Evidence` with `executed:` lines (V-INT-05 satisfied).

## Acceptance criteria to tests

| Acceptance criterion (#2109 and plan) | Test(s) | State |
|---|---|---|
| Squash-merged branch whose PR merged counts as removable, HEAD behind PR head, main edited after squash | `worktree-removal.test.ts` "forge-merged: HEAD behind the merged PR head, remote branch deleted, main edited after the squash, is removed and the branch kept"; fake "P2b: HEAD an ancestor of a merged PR head proves it without asking the remote refs" | pass |
| A commit beyond the merged PR head is never removed | "forge-merged: one commit beyond the merged PR head is still refused as unpushed-commits"; "P2b: an ancestor check answering no or erroring proves nothing" | pass |
| Branch pass also gains P2b, branch kept | `lib/merged-branch-cleanup.test.ts` "a worktree behind the merged PR head is removed while its branch is kept" | pass |
| Detached `wt-*` reachable from `origin/<target>` is swept | fake "detached: HEAD reachable from the target is removable, with no PR lists loaded"; real "detached: a detached wt-* at the pushed target commit is removed"; CLI `merged-branch-cleanup.test.ts` "sweeps a detached wt-* reachable from the target; --dry-run leaves it on disk" | pass |
| Detached but unreachable or unreadable is kept | fake "detached-head: HEAD not reachable from the target, or an unreadable check, is skipped" (codes 1, 128); real "detached-head: a detached wt-* holding an unpushed commit survives" | pass |
| Every existing guard applies to detached worktrees | real "detached: every removal guard still applies to a detached wt-*" (dirty, active-claim, out-of-scope) plus the pre-existing guard tests, unmodified | pass |
| Dry-run lists squash-merged/detached worktrees as removable (issue AC 1) | CLI dry-run test above (`would-remove`, `signal: 'detached'`); fake detached `--dry-run` test | pass |
| A campaign started in a run worktree creates no nested worktree (issue AC 2) | `worktree-path.test.ts` "a campaign run from a linked worktree gets a wt path outside it; the main clone is unchanged"; pure "resolveWorktreeRoot anchors a relative scratchpad_dir on the main worktree when given one" | pass |
| Sweep runs at session start (plan T3) | Prose only: `recovery-protocol.md` §5 step 2a; `verify.ts` V-INVOKE-01 passes | verified by read + verify |
| Regression tests cover squash-merged and detached cases (issue AC 3) | all of the above | pass |

## CI state (2026-12-11 09:08 UTC)

| Check | State |
|---|---|
| Protocol Conformance (ubuntu, windows), Protocol Conformance, Claude Plugin Validate, secret-scan, agent-claim, apply claim labels | pass |
| Release Notes Gate | skipping |
| Protocol Conformance (macos-latest) | pending (queued since 08:49 UTC, not started) |
| pr-lint | pending (queued since 08:49 UTC, not started) |

`mergeStateStatus: UNSTABLE`, `mergeable: MERGEABLE`. No pr-lint failure exists yet; none of the V-STACK-02 / V-GIT-01 preconditions apply (no overlapping open PR, `Closes #2109` present).

## Merge blockers

1. `pr-lint` must run and pass (queued, runner backlog).
2. `Protocol Conformance (macos-latest)` must run and pass (queued). The new real-git tests pass locally on macOS, so a failure there would be environmental.

No code changes are required before merge; the INFO rows are optional polish.
