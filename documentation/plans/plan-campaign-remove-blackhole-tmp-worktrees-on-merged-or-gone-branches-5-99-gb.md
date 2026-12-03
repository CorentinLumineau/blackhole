---
type: plan
summary: "Shared worktree removal guard plus a worktree-only stale pass in merged-branch-cleanup, removing campaign worktrees on merged or gone branches"
status: archived
outcome: implemented
review_trigger: "on issue-close #1914"
created: 2026-12-03
last_updated: 2026-12-03
related: [documentation/plans/plan-feat-campaign-clean-up-worktree-and-local-remote-branch-after-a-campaign-pr-merg.md, documentation/reference/product-principles.md]
---

# Plan - Issue #1914

## Objective
Stop campaign worktrees from piling up on branches that are merged or whose upstream is gone. The monorepo holds 31 `wt-*` worktrees (about 1.3 GB each); 9 of the 34 registered campaign worktrees, 5.99 GB together, sit on merged or gone branches.

Most of the "after merge, remove the worktree" half already exists. `scripts/merged-branch-cleanup.ts` (#1769) runs at `phase-loop.md` step 4.8 and at orchestrator turn start. It has three gaps:
1. **Weak removal guard.** It checks only `git status --porcelain`, main and caller cwd, with no unpushed, locked, active-session or ignored-state check, which falls short of `blackhole-protocol.md` § Removal safety refusal.
2. **Narrow eligibility.** Eligibility is branch-first: a local `lane/issue-N` branch with a MERGED PR. Worktrees on gone branches with no MERGED PR on that exact head, and own-lane non-`issue-N` branches (`blackhole/checkpoint-t199`, `blackhole/main-red-5958`), are never visited.
3. **Idle machines.** Nothing runs while no campaign is running. That is an accepted residual, see Assumption Audit.

This plan:
- extracts one hardened removal guard;
- routes the existing post-merge worktree step through it;
- adds a worktree-first stale pass, run by the same CLI at the same two call sites, that removes **worktrees only and never branches**.

#1769's SHA-verified local and remote branch deletion in the branch pass is left unchanged. It is a separate, already-shipped decision, and the never-delete rule in #1914 binds the new stale pass.

Pareto: Gain 7, Effort 5, Priority 42 (>= 30). Rulings: `product-principles.md` `rulings_revision: 8`, no conflict (`ruling_conflicts: []`). The stacking ruling is untouched because removing a worktree never touches a remote ref. Dispatch prerequisite: the route carries `needs_design: true`, so `route-artifacts.ts` (`V-AUTO-03`) refuses dispatch until the orchestrator records a `concept_approval` for (1914, `route.body_hash`) and either a `design` manifest entry exists or the route is re-set to `needs_design: false`. This plan records the design decision but cannot clear that check itself. Size: one PR (estimate about 300 LOC of logic and 400 of tests). Fallback split: if review finds it too large, split into (a) guard plus post-merge hardening (T1-T3) and (b) stale pass plus wiring (T4-T7). (b) depends on (a).

## Design (Design Track, decided under `autonomy.mode: full`)

### 1. Requirements framing
Issue body plus the router route: feature, `plan_mode: full`, `needs_design: true`, `security_review_required: true` (deletes worktrees), `docs_impact: true`, size m. Router note: the worktrees may live in a consumer repo (monorepo), so the sweep runs per `--repo-root`, against the consumer's own `git worktree list`.

Hard requirements:
- refuse uncommitted, untracked or unpushed work;
- refuse a worktree an active session uses;
- never delete branches (stale pass);
- never touch main or protected branches or the caller cwd;
- dry-run-first;
- a test for the refuse path.

Observed hazards in the live monorepo (`git worktree list`, read-only):
- detached-HEAD `wt-*` worktrees;
- `wt-*` nested in session worktrees (`.claude/worktrees/blackhole-campaign-1126/.blackhole/.tmp/wt-5656`);
- a `[gone]` branch checked out in a *session* worktree (`blackhole/checkpoint-t197` in `.claude/worktrees/blackhole-campaign-1130`);
- squash-merged branches whose commits are on no remote ref.

### 2. Options + trade-off matrix (`architecture-choice` rubric: Risk 30, Maintainability 25, Complexity 20, Reversibility 15, Consistency 10)
- **Option A**: extend the existing sweep. One shared hardened guard module, used by the existing post-merge worktree step and by a new worktree-first stale pass. The pass runs in the same CLI and at the same call sites, reusing the PR list already fetched. It is path-scoped and removes worktrees only.
- **Option B**: a standalone forge-free `worktree-sweep.ts` with its own guard, git-only eligibility (upstream `[gone]` or HEAD ancestor of `origin/<target>`), dry-run by default with `--apply`, and a separate turn-start call. The existing module stays untouched.
- **Option C**: lazy garbage collection in `worktree-path.ts`: remove stale siblings under the same root whenever a new `wt-<issue>` path is handed out, plus hardening of the post-merge guard.

| Scorer | A | B | C |
|---|---|---|---|
| primary | 3.90 | 2.50 | 2.35 |
| critic A | 3.70 | 2.80 | 2.80 |
| critic B | 3.70 | 2.80 | 2.80 |

ADR citations: none. No option's case rests on an ADR precedent.

### 3. Adversarial evaluation (two blind `planner` critics, provisional choice stripped)
Both critics independently ranked A first. Synthesis (display-only):
- **B:** keeps the weak post-merge guard and adds a second removal guard that will drift from it (`V-DRY-01`, `V-INT-04`). Its ancestor-based eligibility misses squash merges, which are the main population.
- **C:** cannot meet the 1 h criterion on an idle machine. It puts deletion inside a path resolver (`V-SOLID-01`), races concurrent creators, and never visits nested `<session-wt>/.blackhole/.tmp` roots.
- **A, domain-inherent CRITICAL:** `git worktree remove` deletes gitignored files without refusing. The guard must refuse a target holding ignored `.blackhole/` state or another registered worktree, and the containment check must use realpath, not strings.
- **A, NOTABLE:** the largest change surface touches a live step, so guard tests come first. The 1 h criterion holds only while a campaign runs, and the activity grace must stay under 1 h.

All of these findings are folded into the task ACs below.

`scripts/design-aggregate.ts` verdict: `status: blocked`, reason `dominance`. A won under every scorer, but the critics' margin (24.3 %) is below the 30 % delta. Under `autonomy.mode: full` ("agent decides design approvals ... without a gate"), Option A is chosen and recorded here. The planner did not self-certify `ready`, so no ADR was staged (§4.8). The decision is durable through the staged plan body. The orchestrator may still issue `resume_context: design_approved` if it wants an ADR.

**Chosen: Option A.**

### 4. Component decomposition
```mermaid
flowchart LR
  CLI[scripts/merged-branch-cleanup.ts] -->|loads once| PR[listAllPrs open+closed]
  CLI --> BP[sweepMergedBranches<br/>branch pass: worktree + branch -D + remote delete]
  CLI --> SP[sweepStaleWorktrees<br/>stale pass: worktree only]
  BP --> G[assessWorktreeRemoval<br/>scripts/lib/worktree-removal.ts]
  SP --> G
  G --> Q[claimsOf queue / peerClaims detectForCampaign]
  G --> GIT[git: status, rev-list --remotes, merge-tree]
```

Responsibilities:
- **Guard** (`assessWorktreeRemoval`): a pure verdict over injected git and fs dependencies. It never removes anything.
- **Stale pass** (`sweepStaleWorktrees`): scope, eligibility, then guard, then `git worktree remove`.
- **Branch pass** (existing): unchanged, except that its worktree step calls the guard.
- **CLI**: loads config, queue and peers, loads the PR lists once, runs both passes, prints one JSON report.

### 5. Design principles validation
| Axis | Score | Note |
|---|---|---|
| SRP | ✓ | The guard decides, the passes select and act, and the CLI wires them. Extraction shrinks the 361-line `merged-branch-cleanup.ts` (`V-PAT-01`). |
| OCP | ✓ | A new refusal reason is a new guard clause. The passes stay unchanged. |
| DRY | ✓ | One guard for both removal paths. `parseWorktreeList`, `defaultGit`, `listAllPrs`, `claimsOf`, `peerClaims`, `detectForCampaign`, `defaultWorktreeRoot`, `ownLanes` and `parseCampaignWorkerBranch` are reused, never re-implemented (`V-INT-02`). |
| KISS | ~ | Three proofs of "nothing unpushed" is the minimum that covers no-track, gone and squash-merged worktrees. Anything unprovable is refused. |
| YAGNI | ✓ | No scheduler, no config key, no new CLI flag beyond the existing `--dry-run`. |
| Pattern | ✓ | Same injected `GitRunner`, outcome/reason report shape and `runClaimCli` CLI as #1769. |

### 6. Refactoring impact analysis
| Consumer (file:line at a18d920da) | Class | Note |
|---|---|---|
| `scripts/merged-branch-cleanup.ts:54` (`sweepMergedBranches` call) | TRANSPARENT | New optional `prLists` input. Without it the function fetches as today. |
| `scripts/lib/merged-branch-cleanup.ts:292` (`parseWorktreeList`) | TRANSPARENT | Entry gains optional `locked?: boolean`. Existing fields are unchanged. |
| `scripts/merged-branch-cleanup.ts:26` (`MergedBranchCleanupReport`) | TRANSPARENT | Additive `stale_worktrees` field. Existing fields and exit codes are unchanged. |
| `src/references/phase-loop.md:251`, `src/agents/orchestrator.md:19` | TRANSPARENT | Same invocation. The prose gains one sentence each. |
| `scripts/lib/merged-branch-cleanup.test.ts` (fake `GitRunner`) | TRANSPARENT | The fake runner must answer the guard's new git calls. No existing assertion changes. |

Fewer than three production consumers, so no `## Dependency Blast-Radius` section is needed.

### 7. Assumption audit
| Assumption | Mark | Note |
|---|---|---|
| `git worktree remove` without `--force` refuses dirty tracked and untracked files but deletes ignored files | ✓ | Per git docs; the guard checks ignored `.blackhole/` state itself. |
| Campaign worktrees are `--no-track`, so `@{u}` is unreliable | ✓ | `phase-implement.md:13`. The proof uses `rev-list HEAD --not --remotes=<remote>` instead. |
| Squash-merged content is provable forge-free with `git merge-tree --write-tree <remote>/<target> HEAD` producing the target's tree | ~ | Sound in one direction only: any later edit or revert of the same hunks on trunk yields a different tree or a conflict, which means refuse, never remove. `stack-overlap.ts:125` precedent. Needs git >= 2.38. |
| Peer claims plus the own queue claim plus a 30 min activity grace cover "an active session's worktree" | ~ | A session that registers no peer record and has been idle more than 30 min is unprotected, unless it holds dirty, untracked, unpushed or ignored-state work, which is refused anyway. |
| The 1 h criterion holds | ◐ | Holds while a campaign runs: post-merge step 4.8 runs immediately and turn start catches external merges. On an idle machine nothing runs. Accepted residual, with a manual `--dry-run` then live run documented in `recovery-protocol.md` §6(c). A scheduler is YAGNI. |
| The issue's own population passes the proof | ~ | Probed read-only. Blackhole `wt-1395`: P1 holds (`rev-list HEAD --not --remotes=origin` is empty). Monorepo `wt-5847` (a `[gone]` branch whose tip is a merge commit): P1 fails, so removal depends on P2 (merged PR head) or P3 (merge-tree). Neither worktree holds ignored campaign state. |
| Detached-HEAD worktrees are out of scope | ✓ | The issue says "on a merged or gone branch". They are reported as `detached-head` and never removed. |

### 8. Gate
### What the owner needs to decide (R-003 executive summary)
- **Decision:** extend `merged-branch-cleanup` with one shared removal guard and a worktree-only stale pass (Option A), instead of a second standalone sweep (B) or garbage collection at worktree creation (C).
- **Why:** one guard means one place where "safe to delete" is defined. It hardens the live post-merge step. B and C either drift or miss idle machines and squash merges.
- **Evidence:** both blind critics ranked A first (3.70 against 2.80). `design-aggregate.ts` returned `blocked` on the 30 % dominance delta only. Live monorepo listing: detached, nested and `[gone]` session-worktree hazards.
- **Recommendation and default:** A, decided under `autonomy.mode: full`. Nothing is waiting on the owner. The owner can reverse it by reverting the PR. Branches are never deleted by the new pass, so the worst failure mode is a needless re-checkout.

## Touch-Paths
- `scripts/lib/worktree-removal.ts` (new: `assessWorktreeRemoval`, `sweepStaleWorktrees`, `isCampaignWorktreePath`)
- `scripts/lib/worktree-removal.test.ts` (new)
- `scripts/lib/merged-branch-cleanup.ts`
- `scripts/lib/merged-branch-cleanup.test.ts`
- `scripts/merged-branch-cleanup.ts`
- `scripts/merged-branch-cleanup.test.ts`
- `src/references/phase-loop.md` plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/agents/orchestrator.md` plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/recovery-protocol.md` plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/blackhole-protocol.md` plus all generated dist trees per `scripts/lib/build/targets.ts`
- the bundled plugin script copies (`plugins/*/scripts/...`) plus all generated dist trees per `scripts/lib/build/targets.ts`
- `documentation/plans/plan-campaign-remove-blackhole-tmp-worktrees-on-merged-or-gone-branches-5-99-gb.md` and the regenerated `documentation/INDEX.md` (carried from staging by the implementer carry step)

## Documentation Impact
- `src/references/phase-loop.md` step 4.8: one sentence. The same run also removes stale worktrees (worktree-only, never branches) and reports each refusal.
- `src/agents/orchestrator.md` § Git & Worktree Hygiene turn-start bullet: names the stale pass and its refusals.
- `src/references/recovery-protocol.md` §6(c): the sweep now applies the unpushed, locked, active-claim and ignored-state refusals. On a machine where no campaign runs, run it with `--dry-run`, read the JSON, then run it live.
- `src/references/blackhole-protocol.md` § Removal safety refusal: one pointer naming `assessWorktreeRemoval` as the automated form of the rule. No restated rule text (`V-DOC-05`).
- Search-before-write: the only doc on this concern is #1769's archived plan, which covers the branch pass. This plan is a new concern (worktree-first stale pass plus guard), so it gets its own plan doc. No ADR (see Design §3). No `ARCHITECTURE.md` change.

## Critical Files
- `scripts/lib/merged-branch-cleanup.ts`
- `scripts/merged-branch-cleanup.ts`
- `scripts/lib/peer-campaigns.ts`
- `scripts/peer-campaigns.ts`
- `scripts/worktree-path.ts`
- `scripts/lib/lane.ts`
- `scripts/lib/campaign-branch.ts`

## Codebase Conventions
- **Git calls:**
  - always through the injected `GitRunner`, as an argv array, with `GIT_REPO_ENV_VARS` cleared (`defaultGit`, `scripts/lib/merged-branch-cleanup.ts`);
  - the removal itself is `git -C <repo-root> worktree remove <literal absolute path>`, never `--force`;
  - one `git worktree prune` after the stale pass.
- **Reused helpers (no second copy, `V-INT-02`):**
  - worktree listing: `parseWorktreeList` (extended with `locked`);
  - PR lists: `listAllPrs`;
  - branch parsing: `parseCampaignWorkerBranch` (`scripts/lib/campaign-branch.ts`);
  - lanes: `ownLanes` and `readLaneConfig` (`scripts/lib/lane.ts:19`);
  - own claims: `claimsOf(queue)` (`scripts/lib/peer-campaigns.ts:209`);
  - peer claims: `peerClaims(detectForCampaign(campaignDir)?.peers ?? [])`, the same consumer shape as `scripts/backlog-hygiene.ts:77-84`;
  - worktree root: `config.scratchpad_dir` or `defaultWorktreeRoot(repo, cloneTop)` (`scripts/worktree-path.ts`).
- **Structure:** the CLI stays thin. `parseFlags`, `unknownFlagKeys`, `runClaimCli` and `UsageError` come from `scripts/lib/argv-flags.ts` and `scripts/lib/claim-cli.ts`, with an `import.meta.main` footer. Logic lives in `scripts/lib`.
- **Report shape:** every skip or refusal carries a `reason` string from a closed union type, the same shape as `StepResult` in #1769.
- **Tests:**
  - `bun:test`, using a fake `GitRunner` for unit cases and real throwaway repos with a bare origin for destructive cases (`withTempGitRepo`, `withLinkedWorktree`, `runGit` from `scripts/lib/test-fixtures.ts`);
  - a fake `ForgeAdapter.prList`, no network;
  - per the owner rule, written first and **not run on the workstation**: CI on the pushed head is the evidence.
- **Comments:** none of `#1914` or "found by" (`V-DOC-06`). The rationale for each refusal reason lives once, at the reason union's definition (`V-DOC-05`).
- **Generated trees:** edit `src/**`, then run `bun run build` once and commit the output. Never hand-edit.

## Database/API Schema Changes
- **`MergedBranchCleanupReport`** (CLI stdout JSON), additive only. New field:
  ```
  stale_worktrees: {
    swept: number; removed: number; refused: number;
    results: Array<{
      path: string; branch: string | null; signal: 'merged' | 'gone' | null;
      outcome: 'removed' | 'would-remove' | 'refused' | 'skipped' | 'failed';
      reason?: StaleReason;
    }>;
  }
  ```
  Existing fields, exit codes 0/1/2 and flags are unchanged. A stale-pass removal failure is appended to the existing `errors[]` and counted in `failed`.
- **`StepOutcome`/`WorktreeStepResult.reason`** (branch pass) gains the guard's refusal reasons: `locked`, `ignored-campaign-state`, `contains-worktree`, `active-claim`, `peers-unreadable`, `unpushed-commits`, `unpushed-unproven`. The outcome stays `refused`.
- **`WorktreeEntry`** gains an optional `locked?: boolean`.
- **`SweepMergedBranchesOptions`** gains an optional `prLists?: { open: ForgePr[]; closed: ForgePr[]; openTruncated: boolean }`.
- No config key (no `V-CONFIG-02/03` surface) and no queue or ledger schema change.

## Threat Model
| STRIDE | Threat | Severity | Status |
|---|---|---|---|
| Spoofing | A worktree outside this campaign (a session worktree, another clone's tree) is passed off as a campaign `wt-*` through branch name alone. | High | Mitigated: scope is by path. Basename `wt-*` whose realpath parent is the resolved worktree root or a `<registered worktree of this clone>/.blackhole/.tmp`, own-lane branch prefix (`ownLanes`), never by branch alone (T4 AC). |
| Tampering | A symlinked `wt-*` or a `..` path redirects removal to an unrelated tree, or state changes between assessment and removal (TOCTOU). | Medium | Mitigated: realpath containment (T2/T4 AC). `git worktree remove` without `--force` re-refuses a tree that became dirty. Ignored-file writes inside the millisecond window are an accepted residual, bounded by the 30 min activity grace. |
| Repudiation | A worktree disappears with no record of who removed it or why. | Low | Mitigated: every removal and refusal is a JSON result with path, branch, signal and reason. The orchestrator copies failures into `notes` as today. |
| Information Disclosure | The report leaks file contents or secrets. | Low | Mitigated: the report carries only paths, branch names and reason tokens, never file contents or git output beyond stderr on failure. |
| Denial of Service | The sweep exhausts the REST quota or thrashes the ZFS box (91 worktrees), or wrongly removes an active worktree and stalls a campaign. | Medium | Mitigated: one PR-list load per run, shared by both passes (T5 AC). Cheap ref and path checks run before any `git status`, sequentially. Active claims, peers and grace are refused (T2). |
| Elevation of Privilege / data loss | Removal destroys unpushed or unmerged work, or a branch is deleted (destructive, `V-SEC-14`). | High | Mitigated: removal requires proof P1, P2 or P3, otherwise refuse (fail closed on any git error). The stale pass contains no `branch -d/-D` and no `push --delete` (T4 grep AC). `--dry-run` path exists. The branch ref survives removal, so tracked content is restorable with `git worktree add <path> <branch>`. Re-running converges. |

## Execution Strategy & Stop Conditions
- Tests first (T1). If a real-git refuse-path test passes before the guard clause it targets exists, stop and fix the test: it is unfalsifiable (`V-TEST-11`).
- If any guard input (git status, rev-list, merge-tree, the peer registry) errors or is unreadable, abort that worktree's removal and report `unpushed-unproven` or `peers-unreadable`; never default to remove.
- If `git merge-tree --write-tree` is unavailable (git < 2.38, non-zero exit with a usage error), halt P3 and refuse with `unpushed-unproven`; do not fall back to removal.
- If T3 changes any existing assertion in `scripts/lib/merged-branch-cleanup.test.ts` other than adding fake-runner answers for new git calls, stop and revert that edit: the branch-pass behaviour contract must not drift (`V-API-01`).
- If the stale pass would need `--force`, `branch -d/-D` or `push --delete` to make a test pass, stop: that breaks the never-delete rule.
- No local test runs (owner rule). Push and read CI. If CI fails on a guard test, re-run only that one spec locally, through `with-test-lock`.

## Task Breakdown
- [ ] **T0 Baseline**: CI baseline only. No local suite (owner rule, `ci-first-verification.md`). — **AC**: the PR body quotes the last green CI run on `a18d920da` (job name, status) as the baseline.
- [ ] **T1 Write failing tests first** in `scripts/lib/worktree-removal.test.ts`.
  - One test per refusal reason: `main-worktree`, `caller-cwd`, `locked`, `out-of-scope`, `contains-worktree`, `ignored-campaign-state`, `active-claim` (own queue and peer), `peers-unreadable`, `recent-activity`, `detached-head`, `protected-branch`, `other-lane`, `dirty-worktree` (tracked and untracked), `unpushed-commits`, `unpushed-unproven`.
  - Real-git cases:
    - (a) a worktree with a local commit on no remote ref and content not on the target is refused, and its directory and HEAD survive;
    - (b) a squash-merged branch (content on `origin/main`, commits on no remote) is removed;
    - (c) a gone-upstream branch whose remote was deleted but whose commits are reachable from `origin/main` is removed;
    - (d) `--dry-run` leaves every path on disk.

  — **AC**:
  - every refusal reason has at least one test named after it;
  - each real-git refuse case asserts `existsSync(path)` and the HEAD sha with `git rev-parse` after the sweep (V-TEST-11, falsifiable);
  - CI's first run on the pushed head shows these tests failing before T2 lands (red commit) or the PR body states the red-before-green SHA.
- [ ] **T2 Guard** `assessWorktreeRemoval(wt, ctx)` in `scripts/lib/worktree-removal.ts`. Checks run in this order, cheap to costly:
  1. main;
  2. caller cwd (realpath);
  3. `locked`;
  4. scope (stale pass only);
  5. contains another registered worktree (realpath prefix);
  6. ignored campaign state: `git --no-optional-locks status --porcelain --ignored -- .blackhole/queue.json .blackhole/findings-ledger.json .blackhole/plans .blackhole/staged` is non-empty. Only real state counts as a refusal; scratch such as `.blackhole/.tmp` does not;
  7. issue from `wt-<N>` or `parseCampaignWorkerBranch` in peer claims (`peerClaims` keys are `String(issue)`) or own claims (`claimsOf` returns numbers; own claims are checked in the stale pass only);
  8. peer registry unreadable;
  9. activity grace: max mtime of `<absolute-git-dir>/{HEAD,index,logs/HEAD}` within 30 min, read **before** any `git status` (stale pass only);
  10. `git --no-optional-locks status --porcelain` non-empty. Every guard status call uses `--no-optional-locks`, so a dry run never refreshes the index and resets the grace clock;
  11. proof of nothing unpushed:
      - P1: `git rev-list -n1 HEAD --not --remotes=<remote>` is empty;
      - P2: HEAD equals a merged PR `headRefOid`;
      - P3: `git merge-tree --write-tree <remote>/<target> HEAD` exits 0 and its tree equals `git rev-parse <remote>/<target>^{tree}`;
      - none holds: `unpushed-commits`; any of them errors: `unpushed-unproven`.

  — **AC**:
  - all T1 guard tests pass in CI;
  - the guard issues no write command: a unit test with a recording fake `GitRunner` asserts that every argv `assessWorktreeRemoval` issues has its first git subcommand in {`status`, `rev-list`, `rev-parse`, `merge-tree`, `for-each-ref`}. With any other subcommand the test fails;
  - the grace constant is declared once (`WORKTREE_ACTIVITY_GRACE_MS = 30 * 60_000`) and is under 1 h.
- [ ] **T3 Harden the branch pass**: `cleanupWorktree` in `scripts/lib/merged-branch-cleanup.ts` delegates to `assessWorktreeRemoval`, with own claims and grace off and peer claims on. P2 uses the merged PR head. Its local dirty, main and cwd duplicates are deleted (`V-PAT-05`). `parseWorktreeList` parses `locked`. `sweepMergedBranches` accepts optional `prLists`.
  — **AC**:
  - the existing branch-pass tests pass in CI, with only fake-runner answers added (`git diff a18d920da -- scripts/lib/merged-branch-cleanup.test.ts` shows no removed or changed `expect(` line);
  - a new test asserts a locked worktree on a merged branch gets `worktree.outcome: 'refused'`, `reason: 'locked'`, and that its local branch is `skipped`;
  - `wc -l scripts/lib/merged-branch-cleanup.ts` is lower than 361.
- [ ] **T4 Stale pass** `sweepStaleWorktrees(opts)`.
  - **Enumeration:** registered worktrees whose basename matches `^wt-` and whose realpath parent is the resolved worktree root or `<registered worktree>/.blackhole/.tmp`.
  - **Branch filter:** branch prefix in `ownLanes(lane)`; protected names (`main`, `master`, `develop`, `dev`, `release/*`, `hotfix/*`, `target_branch`) are refused.
  - **Signal:**
    - `merged`: a MERGED PR has `headRefName === branch`, and no open PR has that head;
    - `gone`: `%(upstream:track)` is `[gone]`, or a closed PR exists for the branch and `refs/remotes/<remote>/<branch>` is absent; in both cases no open PR, and the open list is not truncated;
    - otherwise `skipped: not-stale`.
  - **Action:** guard, then `git worktree remove <path>`, then one `git worktree prune`. The whole plan is assessed before the first removal, and `--dry-run` prints it.

  — **AC**:
  - a real-git test with a session-style worktree (`<repo>/.claude/worktrees/s1`, not `wt-*`) on a `[gone]` own-lane branch leaves it on disk with reason `out-of-scope`;
  - a nested `<repo>/.claude/worktrees/s1/.blackhole/.tmp/wt-7` on a merged branch is removed while `s1` survives;
  - a detached `wt-*` gets `detached-head`;
  - `grep -nE "branch', *'-[dD]'|'--delete'|'--force'" scripts/lib/worktree-removal.ts` returns nothing (scope: that file; no exemptions);
  - after one live sweep on the fixture, a second `--dry-run` reports zero `would-remove` entries (the testable form of "no campaign worktree on a merged or gone branch after the run").
- [ ] **T5 CLI** `scripts/merged-branch-cleanup.ts`: load the queue and `detectForCampaign` once, load the PR lists once (lazily, only when either pass has a candidate), run the branch pass, re-list worktrees, run the stale pass, and print one report with `stale_worktrees`.
  — **AC**:
  - a CLI test with a counting fake adapter asserts `prList` is called exactly twice (open plus closed) per run with both passes active, and zero times with no candidates;
  - `--dry-run` produces no `removed` outcome and every path stays on disk;
  - an unknown flag still exits 2.
- [ ] **T6 Docs and wiring**: edit `src/references/phase-loop.md` step 4.8, `src/agents/orchestrator.md` turn-start bullet, `src/references/recovery-protocol.md` §6(c) (idle-machine `--dry-run` then live procedure) and `src/references/blackhole-protocol.md` removal rule (one pointer), then `bun run build`.
  — **AC**:
  - `grep -n "stale" src/references/phase-loop.md src/agents/orchestrator.md` each return a line naming the stale pass;
  - `grep -n "assessWorktreeRemoval" src/references/blackhole-protocol.md src/references/recovery-protocol.md` each return one line;
  - CI `bun run verify` is green on the pushed head (generated trees in sync, `V-INVOKE-01` source-path invocation).
- [ ] **T7 Carry and verify**: the carry step promotes the staged plan doc and regenerates `documentation/INDEX.md`. Run the scoped compile and lint of the touched files locally through `with-test-lock`, and the rest in CI.
  — **AC**:
  - `documentation/plans/plan-campaign-remove-blackhole-tmp-worktrees-on-merged-or-gone-branches-5-99-gb.md` is in the PR diff;
  - CI is green on the head, with job names and status quoted in the PR `## Proof` section (`V-PROOF-01`), plus one `--dry-run` JSON excerpt from a real repo listing at least one refusal reason.

## Sprint Contract
- T0: the CI baseline is quoted.
- T1: one test per refusal reason, with falsifiable real-git refuse cases (path and HEAD survive).
- T2: guard order and proofs as specified, no write command in the guard, grace under 1 h.
- T3: the branch pass uses the guard; existing assertions are unchanged; a `locked` refusal is tested; the file shrinks.
- T4: worktree-only stale pass, path-scoped, own-lane, detached never removed, no branch delete and no `--force`, and a second dry run is empty.
- T5: one PR-list load per run, `--dry-run` is non-destructive, usage exit 2 is kept.
- T6: four playbook edits, the build is regenerated, verify is green.
- T7: the plan doc is carried, CI is green, `## Proof` holds the CI evidence and a dry-run excerpt.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS (resolved against a checkout containing the base touch files; main checkout at 6ab96a155 lacks `merged-branch-cleanup.ts`, base drift only) |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS (both grep-to-zero ACs state scope and "no exemptions") |
| `touch_paths_ssot_gap` | PASS |
