---
type: review
summary: "Readiness review of PR #2175 (open-backlog-burndown M1, peer-safe claims and stable adopted entries): NOT_READY, three correctness blockers where the new claim guard and the forge-sync exemption hold the campaign's own or adopted PRs"
status: current
review_trigger: "on file change"
created: 2026-12-11
last_updated: 2026-12-11
related: [documentation/milestones/_active/open-backlog-burndown/milestone-1.md]
---

# Review: PR #2175, peer-safe claims and stable adopted entries (M1)

PR: `fix(claim): probe the forge before dispatch and keep adopted entries adopted`, branch
`initiative/open-backlog-burndown-m1`, head `349ecd787`, base `12646f84d` (equal to `origin/main`,
`git merge-tree` clean). Closes #2142, Part of #2112, Part of #2137.

## Verdict

**NOT_READY.** The tests pass and the diff stays inside the plan's 11 touch-paths (274+/48- source
lines, under the 600-line budget). Three correctness defects block merge:

1. The `stage: done` exclusion strands a finished adoption, so #2142 AC1 is only partly met.
2. The claim's branch leg treats the campaign's own PR branch as a peer's whenever no live worktree
   names it. That covers an adopted PR's `head_ref` and any own PR whose worktree was released.
3. In no-lane campaigns the claim probe now holds adopted entries on the adopted lane's label.

Findings 2 and 3 turn into a loop every turn: the claim writes `blocked` with a `LANE_NOTE`-form note,
forge-sync clears it, and the next claim writes it again.

## Findings

| # | Severity | V-code | File:line | Finding | Fix |
|---|----------|--------|-----------|---------|-----|
| 1 | HIGH (BLOCK) | V-API-01 (plan drift), #2142 AC1 | `scripts/lib/forge-sync.ts:322`, `scripts/lib/forge-sync.test.ts:795`, `src/references/forge-sync.md:57` | `adopting` excludes `stage: 'done'`. After `record-adoption.ts advance --to done`, a `ready` adopted entry gets `status: blocked, notes: another lane: <head_ref>` again. The new test at :795 asserts that outcome. `drainStep` (`pareto-order.ts`) checks `FOREIGN_HOLD` before the verdict table for a `done` marker, so the entry is held `foreign` and never reaches review. That contradicts ADR-084 step 6 and `queue-dag.md` ("`done` to the normal verdict steps, ahead of the `another lane:` hold"). The plan's Task 2 AC requires scenarios (a) to (e), (e) being `stage: done`, to stay deep-equal after two passes. Its own rationale ("drainStep would otherwise strand a finished adoption on FOREIGN_HOLD") argues for keeping `done` covered. | Use `const adopting = liveMarker(current) !== null;` (one call). Rewrite test :795 into scenario (e) of the kept-adopted table, then drop "stage not `done`" from the forge-sync.md bullet and rebuild. |
| 2 | HIGH (BLOCK) | V-TEST-01 (untested branch), correctness | `scripts/claim.ts:47`, `scripts/lib/forge-adapter/claim.ts:81` | `ownBranch` comes only from `entry.worktree` when that path exists on disk. The branch leg runs even when `hasOwnPr` is true. (a) An own PR whose worktree is gone, after a V-WORKTREE-03 mergeable release or on an ephemeral `state_store: branch` machine: a later fix-round, ci-fix or rebase claim answers `HELD branch:<lane>/issue-N` on the campaign's own branch. (b) An adopted entry (live marker, `pr` set): its `head_ref` (`cursor/issue-N`) is not the entry worktree's branch, so any plan or promote-artifact dispatch while that branch has a commit inside the 24-hour lease (the usual case once the campaign pushes the carried plan onto it) answers `HELD branch:cursor/issue-N`. Reproduced against `claimIssue` at the PR head: `{"verdict":"HELD","held_by":"branch:acct-a/issue-7"}` and `{"verdict":"HELD","held_by":"branch:cursor/issue-5"}`. The dispatch row writes `notes: open PR: branch:...`, which matches `LANE_NOTE`. forge-sync clears it, then the next claim re-holds the entry, so the loop repeats every turn. | When the queue entry has a numeric `pr`, treat that PR's branch as own. Either skip the branch leg when `hasOwnPr` is true, or have `guardFor` set `ownBranch` from `adopted.head_ref` when `liveMarker(entry)` is set, else `workerBranchFor(issue, lane)` when `pr` is numeric. Add a test for each of (a) and (b). |
| 3 | HIGH (BLOCK) | correctness (regression), V-TEST-01 | `scripts/lib/forge-adapter/claim.ts:64`, `scripts/claim.ts` (no-lane probe path) | Before this PR a no-lane claim always answered `SKIP`. The probe now reads foreign labels, so an adopted issue still carrying `agent:cursor` or a live `in-progress:cursor` answers `HELD cursor` (reproduced: `{"verdict":"HELD","held_by":"cursor"}`). The orchestrator writes `another lane: in-progress:cursor`, forge-sync's new exemption clears it, and the claim re-holds the entry. This undoes the #2142 fix at dispatch time for no-lane campaigns. The lane case has the same shape but predates this PR. | Pass the live adoption into the guard (for example `guard.adopted: true` from `liveMarker(entry)`). For an adopted entry skip the foreign-label and branch legs and keep only `CLOSED`. Test it with the no-lane and lane paths. |
| 4 | MEDIUM (WARN) | V-PROOF-01 / plan compliance (Task 0, 1, 6, Human-verifiable) | PR body | The PR body is missing items the plan requires: the quoted `bun run verify` output (Task 6 AC), the names of the red-before-green scenarios (Task 1 AC), the executed `git grep -n "claimIssue(" -- scripts/lib/forge-adapter` safety fact (Blast Radius), the Risk 1 gap statement (same-prefix peer PR linked as own), and the two follow-up issue numbers (merge-train heartbeat refresh, forge-sync same-prefix peer link). | Add those sections. File the two follow-ups if they do not exist yet and link them. |
| 5 | MEDIUM (WARN) | V-INT-01 | `scripts/claim.ts:48` | `for-each-ref` runs in `process.cwd()`, not in the repo that `--campaign-dir` belongs to. If the claim is invoked from another directory, or in a multi-repo campaign, it reads the wrong remote refs and the branch leg either holds or clears the wrong issue. | Run git in `path.dirname(path.resolve(campaignDir))` (the repo root that owns `.blackhole`), or take the root from the existing campaign helpers. |
| 6 | LOW (INFO) | V-DRY-02 | `scripts/lib/forge-adapter/claim.ts:49`, `scripts/lib/forge-sync.ts:322` | `recentIssueBranch` repeats the `refs/heads/` and `origin/` prefix strip that `parseCampaignWorkerBranch` already does. `liveMarker(current)` is evaluated twice. | Export the trim from `campaign-branch.ts`, or return the trimmed name from the parser. Compute the marker once (covered by the fix for finding 1). |

Checked with no finding:

- **Security:** no injection, because the git arguments are fixed arrays passed to `spawnSync` without a shell.
- **Secrets:** none.
- **Docstrings (V-DOC-01):** present on `recentIssueBranch`, `ClaimGuard`, `GitRunner` and `ClaimResult`.
- **ADR-057 amendment (V-ADR-06):** present and correct (`reach: clone` kept, heartbeat event-driven, merge-train refresh named as a follow-up).
- **ARCHITECTURE.md constraint:** updated.
- **V-INVOKE-01:** the heartbeat sentence uses the source path.
- **No-whitespace `held_by`:** holds for `open-pr` and `branch:<ref>`.
- **Adapters:** untouched and pass `lease` through.
- **Peer-campaigns files:** untouched.
- **Build trees:** regenerated consistently in all seven targets.

## AC-to-test map

| Acceptance criterion | Test | Status |
|---|---|---|
| #2112 / plan: no lane + open linked PR prints `HELD open-pr`, zero writes | `claim.test.ts` "no lane and an open PR prints HELD"; `forge-adapter/claim.test.ts` "probe only: an open linked PR is HELD" | Met |
| #2112 / plan: another lane's live `in-progress:*` gives `HELD`, with and without a lane | `forge-adapter/claim.test.ts` "probe only: another lane's live claim..." plus the existing lane tests | Met |
| Plan: recent non-own issue branch gives `HELD branch:<ref>`; outside the lease, own branch and `issue-123` are not held | `recentIssueBranch` describe (4 tests), "a recent issue branch is HELD, with and without a lane" | Met as written; own-PR and adopted cases missing (finding 2) |
| Plan: own label + open PR + no `pr` gives `HELD`; numeric `pr` keeps the verdict | `forge-adapter/claim.test.ts` two rewritten "already-owned" tests | Met |
| Plan: no lane + clear probe gives `SKIP probed:true`, no writes; no `repo` gives `probed:false`, zero forge calls | `claim.test.ts` first two tests, CLI exit-code test | Met |
| Plan: forge read failure rejects, CLI exits 1 | `claim.test.ts` "a forge read failure with no lane rejects", existing CLI exit-1 test | Met |
| Plan: peer-campaigns files untouched, `detect` keeps `reach: clone` | `git diff --name-only` (not in the diff) | Met |
| #2142 AC1: adopted entry not re-blocked by branch prefix or `in-progress:<lane>` (stale `in-progress:claude` included) | `forge-sync.test.ts` "keeps an adopted entry adopted" table (a) to (d) | Partly met: `stage: done` is re-blocked (finding 1) |
| #2142 AC2: a test syncs twice and the adopted entry keeps its status | `twice()` helper in the same block | Met for `plan` stage only |
| Plan: live `another session:` hold still applies; inert marker behaves as before | "a live another-session hold still applies", "control: an inert marker..." | Met |
| #2112 original AC ("`detect` does not return solo") | Reworded by owner decision B to the claim step; PR is `Part of #2112` | Deferred by design (heartbeat half is a follow-up) |

## CI state

Measured 2026-12-11. `gh pr checks 2175`:

| Check | Result |
|---|---|
| Protocol Conformance (ubuntu, macos, windows, aggregate) | pass |
| Claude Plugin Validate | pass |
| secret-scan | pass |
| agent-claim | pass |
| apply claim labels | pass |
| Release Notes Gate | skipping |
| **pr-lint** | **pending (queued)** |

`mergeStateStatus: UNSTABLE`, `mergeable: MERGEABLE`, and there is no `ai-review` label yet. Local
re-run at the PR head (archive copy): `bun test ./scripts/claim.test.ts
./scripts/lib/forge-adapter/claim.test.ts ./scripts/lib/forge-sync.test.ts ./scripts/forge-sync.test.ts
./scripts/lane-claim-docs.test.ts` returned **185 pass, 0 fail, 376 expect() calls**, matching the PR
body. `bun run verify` was not re-run here, and the PR body does not quote it.

## Merge blockers

1. Finding 1: the `stage: done` adoption is re-blocked by forge-sync (#2142 AC1, plan Task 2 AC (e)).
2. Finding 2: the branch leg holds the campaign's own PR branch, both after a worktree is released and for an adopted `head_ref`.
3. Finding 3: the no-lane probe holds adopted entries on the adopted lane's label.
4. `pr-lint` has not finished. A failure there (for example V-STACK-02 or V-GIT-01) blocks the merge even though it is not a code defect.
5. No `ai-review:LGTM` verdict yet. The PR body needs the plan-required evidence listed in finding 4.
