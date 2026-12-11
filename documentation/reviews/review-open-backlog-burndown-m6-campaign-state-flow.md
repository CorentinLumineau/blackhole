---
type: review
summary: "M6 readiness review of PR #2187 (#2165, #2117, #2090): NOT_READY: approved last_review survives a ci-fix push, publish misfires on gitignored decision files, two untested branches, pr-lint pending"
status: current
review_trigger: "on file change"
created: 2026-12-11
last_updated: 2026-12-11
related: [documentation/milestones/_active/open-backlog-burndown/milestone-6.md]
---

# Review: open-backlog-burndown M6, campaign state flow (PR #2187)

PR #2187 `fix(state): publish decide-round writes and plan a fix-round from last_review`. Branch
`initiative/open-backlog-burndown-m6`, one commit `efc94513`, based on current `main`. Closes #2165,
#2117 and #2090. The plan is `documentation/milestones/_active/open-backlog-burndown/milestone-6.md`.

## Verdict

**NOT_READY.** The `drainStep` fallback and the forge-sync clears are correct and well tested.
Three things still block the merge:

- F1: an `approved` verdict survives every head move, so code pushed after approval is never reviewed again.
- F2: decide-round publishing misbehaves when the decision files are gitignored, which is this repo's own layout.
- F3: two new branches have no test.

CI is not complete either: pr-lint, secret-scan and macOS are still pending, and several open PRs touch
the same files (V-STACK-02).

## Findings

| # | Severity | V-code | File:line | Finding | Fix |
|---|----------|--------|-----------|---------|-----|
| F1 | BLOCK | V-API-01 (plan drift), V-FIX-01 | `scripts/lib/forge-sync.ts:338-344`, `src/references/queue-dag.md:96`, `src/references/phase-review.md:19` | `approved` survives every head move. Plan T5 required the orchestrator to clear `last_review` when a `fix-round`, `ci-fix` or non-carried `rebase` returns (`phase-loop.md`). The PR dropped that edit and the `queue-dag.md` clause, though the file budget did not force it (11 of 12 files). Result on a repo with no `ai-review:*` labels: after LGTM, a `ci-fix` round (`ci-diagnosis.md` sets `phase: implement`) pushes code, and `drainStep` still plans `merge-gate` (CI no longer red), never `review`. The new code is not reviewed again. The label path it stands in for only counts LGTM at the current head (`merge-gate.md` § 6). Before this PR the null verdict forced a re-review. | Do the planned T5 clear: in `phase-loop.md`, drop `last_review` on a `fix-round`, `ci-fix` or non-carried `rebase` return, and add the clause to the `queue-dag.md` row. Or exempt only the `promote-artifact` commit, for example by recording the promoted head. Add a `drainStep` or sync test for approved, then ci-fix, then `review`. |
| F2 | BLOCK | V-FIX-01, V-PAT-03 | `scripts/lib/campaign-status/decide-round.ts:197-220` (`publishDecideState`, HEAD and freshness checks at `:211-214`), `:181-187` (`commitAndPush`, `git add` at `:183`) | `kind: tracked` means any tracked file under `.blackhole/` (`detectStateKind`). The common layout is `.blackhole/*` ignored plus a tracked `!status-artifact.json`, and it is this repo's own. There, (a) every `decision`, `park` and `resolve` runs a `git fetch`, and prints `State: refused target-branch: HEAD is <branch>` or `...behind... git pull --rebase` for files that are not tracked at all. This is misleading noise. (b) With a mixed layout (one decision file tracked, the other ignored), `git add -- <both>` exits 1 ("paths are ignored", reproduced in a scratch repo), so every publish ends `failed`. | Before the HEAD and freshness checks, keep only files that are tracked (`git ls-files`) or not ignored (`git check-ignore`). Return `none` when the list is empty. Add a test with `.blackhole/*` ignored and `status-artifact.json` tracked (expect no `State:` line), and one with a mixed layout. |
| F3 | BLOCK | V-TEST-01 | `scripts/lib/campaign-status/decide-round.ts:204-205`, `scripts/campaign-record.ts:255-256` | Two new branches have no test (bun coverage lists them as uncovered): the state-branch `failed` catch (a `pushStateBranch` that throws) and the `--json-in` path that writes the `State:` line to stderr. Without a test, nothing stops a change from breaking JSON-parseable stdout. | Add one fake-deps test where `pushStateBranch` throws (expect `{status:'failed', target:'state-branch'}`). Add one `park --json-in` test against a tracked temp repo that asserts stdout parses as JSON and stderr holds the `State:` line. |
| F4 | WARN | V-INT-04, V-DRY-02 | `scripts/lib/campaign-status/decide-round.ts:171-176` (`gitIn`) | A third private `spawnSync('git')` runner, after `state-branch.ts:23` `git` (near-identical: throws on error or non-zero exit) and `repo-state-kind.ts:15`. | Export the `state-branch.ts` runner, or move it to a shared lib, and reuse it. |
| F5 | WARN | V-INT-01 (owner decision) | `scripts/lib/campaign-status/decide-round.ts:181-187` | The tracked path commits and pushes straight to `origin/<target_branch>`. #2165's criterion names only two options: a checkpoint PR, or decisions posted on issues for forge-sync to read back. The plan says the owner approved no design for #2165 and lists the owner's veto as a human-verifiable sprint item. On a protected `main`, every publish ends `failed`. | Get the owner's explicit sign-off on direct state commits (the PR body states the routing). Otherwise, document that a protected target branch should use `state_store: branch`. |
| F6 | WARN | V-INT-01 | `scripts/lib/campaign-status/decide-round.ts:184-185` | A rejected push leaves a local commit on the target branch, ahead of origin and possibly diverged. The test (`decide-round.test.ts:446-452`) asserts the `failed` line but not the leftover commit. | State this in `decision-parking.md` (`failed`: a local commit remains; pull with rebase, then push). Or reset the commit `--soft` after a failed push. |
| F7 | INFO | - | #2165 Problem statement | The issue lists `queue.json` and `findings-ledger.json` among the unpushed state. The PR publishes only `owner-decisions.json` and `pending-decisions.json`. That is enough for the criterion ("a fresh worktree sees every new PD"), but the `blocked → ready` promotion after a resolve is still not published. | Not needed for merge. Note it as residual scope in the PR body. |

No security finding (V-SEC): git arguments are passed as an array, the paths are fixed constants, and the
commit message is built from a decision id or date, with no shell. Comment discipline is clean: no issue
numbers in source comments (V-DOC-06). Docs are current (V-DOCSYNC-01): `decision-parking.md`,
`queue-dag.md` and `phase-review.md` are updated, and the generated trees were rebuilt.

## Acceptance-criterion to test map

| AC | Issue | Criterion | Test | Status |
|----|-------|-----------|------|--------|
| AC1 | #2090 | `changes_requested`, no label: `fix-round` | `pareto-order.test.ts` `drainStep last_review fallback` › "changes_requested with no label verdict plans a fix-round" | Met |
| AC2 | #2090 | label verdict wins | same block › "an ai-review label verdict wins over last_review" | Met |
| AC3 | #2090 | approved reads as LGTM, rethink held, absent still reviews | same block › "approved reads as LGTM, rethink is held…" | Met |
| AC4 | #2090 | forge sync keeps or clears `last_review` (6 cases) | `forge-sync.test.ts` `syncQueue — last_review`, 6 tests | Met, but see F1 (approved after a code push) |
| AC5 | #2090 | `planWave` plans `fix-round`, `checkBatch` accepts it | same `pareto-order` block › "planWave plans the fix-round and checkBatch accepts it" | Met for planning. Receipt authorization (`STEP_ROLES` binds `fix-round` to `implementer`) is unchanged and not exercised end-to-end |
| AC6 | #2165 | tracked repo: decision, park and resolve reach `origin/main` | `decide-round.test.ts` › "decision, park and resolve each reach origin/main…" (real bare origin) | Met for the all-tracked layout. Gitignored layouts misbehave (F2) |
| AC7 | #2165 | branch store pushes `blackhole/state` | › "a branch-store run pushes blackhole/state once…", › "an unchanged state branch…" | Met. The failure branch is untested (F3) |
| AC8 | #2165 | refusal keeps the decision written and names the reason | › "a refusal keeps the decision written…" (behind, off-branch), › "a rejected push is failed…", › "a local state kind, or a directory that is no git work tree…" | Met |
| AC9 | #2117 | both halves closed, no uncommitted state | AC6 test asserts `git status --porcelain -- .blackhole` empty. #2164 merged as PR #2166 (2026-12-10) | Met. The archive-rotation half (`git rm`) was delivered by #2164 |
| #2165 AC3 | #2165 | regression tests cover propagation and fresh-worktree readback | `git show main:<file>` on the bare origin, the same view a fresh worktree gets | Met |

Each issue criterion, mapped to the rows above:

| Issue criterion | Rows | Status |
|-----------------|------|--------|
| #2165 AC1: decide-round writes reach `origin` promptly (checkpoint PR or forge readback) | AC6, AC7 | Met in effect, but through a direct commit to the target branch, which is neither option the issue names (F5) |
| #2165 AC2: a fresh worktree from `origin/main` sees every new PD | AC6, #2165 AC3 | Met for the all-tracked layout. Not met when the decision files are gitignored (F2) |
| #2165 AC3: regression tests cover propagation and readback | #2165 AC3 | Met |
| #2117 AC1: a fresh worktree sees every new PD after a decide round | AC6, AC9 | Same as #2165 AC2 |
| #2117 AC2: no unstaged deletions after rotation | AC9 | Met by #2164 (PR #2166), not by this PR |
| #2090 AC1: `wave-plan.ts plan` gives a `fix-round` with no hand edit, and the receipt authorizes the implementer stamp | AC1, AC5 | Planning met. The receipt stamp is not exercised end-to-end |
| #2090 AC2: a forge sync does not reset the state to `review` before the fix round | AC4 | Met |
| #2090 AC3: a `drainStep` unit test covers the campaign verdict, and a label verdict still wins | AC1, AC2, AC3 | Met |

Fresh run in this session on a detached worktree of the PR head:

- `bun test scripts/lib/pareto-order.test.ts scripts/lib/forge-sync.test.ts scripts/lib/campaign-status/decide-round.test.ts`: 239 pass, 0 fail.
- `bun test scripts/lib/campaign-status/record.test.ts scripts/lib/campaign-status/pending-decisions.test.ts scripts/route-artifacts.test.ts scripts/lib/campaign-status/owner-gate.test.ts`: 101 pass, 0 fail.

Coverage on the changed files:

| File | Coverage | Note |
|------|----------|------|
| `decide-round.ts` | 93.75% functions, 97.66% lines | lines 204-205 uncovered |
| `forge-sync.ts` | 100% lines | |
| `pareto-order.ts` | 100% lines | |
| `campaign-record.ts` | | new lines 255-256 uncovered |

## CI state (2026-12-11)

| Check | State |
|-------|-------|
| Protocol Conformance (ubuntu, windows), Protocol Conformance, Claude Plugin Validate, agent-claim, apply claim labels | pass |
| Protocol Conformance (macos-latest) | pending |
| pr-lint | pending |
| secret-scan | pending |
| Release Notes Gate | skipping |

`mergeable: MERGEABLE`. The PR body has the `Closes #2165`, `Closes #2117` and `Closes #2090` keywords
(V-GIT-01 satisfied), `## Proof` (V-PROOF-01) and `## Blast-Radius Evidence` with `executed:` lines (V-INT-05).

## Merge blockers

1. **F1**: restore the planned `last_review` clear on a `fix-round`, `ci-fix` or non-carried `rebase` return, with a test.
2. **F2**: limit publishing to decision files git actually tracks, or can add, with tests for the ignored and mixed layouts.
3. **F3**: tests for the state-branch failure and the `--json-in` stderr line.
4. **CI**: pr-lint, secret-scan and macOS Protocol Conformance must finish green. Several open PRs touch the
   same files: #2175 (M1, `forge-sync.ts`), #2110 and #2111 (`forge-sync.ts`, `pareto-order.ts`),
   #2128 and #2184 (`campaign-record.ts`, `decision-parking.md`, `queue-dag.md`), #2163 (`pareto-order.ts`),
   #2147 and #2154 (`types.ts`). If pr-lint reports V-STACK-02, stack the PR or wait for those PRs to merge.
   Plan Stop Condition 2 also says to cut this PR after M1 (#2175) merges, and M1 is still open.
5. **F5 (owner)**: the owner signs off on direct state commits to the target branch, or picks the issue's PR or forge-readback option.

F4 and F6 are WARN: fix them in this PR, or record a deferral in the ledger.
