---
type: plan
summary: "M5 of open-backlog-burndown: the stale-worktree sweep proves forge-merged and detached-on-main worktrees removable, runs at session start, and resolves the scratch root outside any run worktree (closes #2109)"
status: current
review_trigger: "on milestone completion"
created: 2026-12-11
last_updated: 2026-12-11
plan_base_commit: 12646f84d5f44e07d8f598582d1bab02eab17e6d
related:
  - documentation/milestones/_active/open-backlog-burndown/README.md
  - documentation/milestones/_active/open-backlog-burndown/discovery.md
---

# Milestone 5: Worktree hygiene (closes #2109)

Track: Standard. Base: `main`. Branch: `initiative/open-backlog-burndown-m5`. Kept issues: #2109. Dropped: none.

## Objective

Issue #2109, "Stale-worktree sweep misses squash-merged, detached and nested worktrees: .blackhole/.tmp 15 GB to 60 GB in 5 days". The sweep (`sweepStaleWorktrees`, shipped under #1914) keeps every guard it has today. This PR closes four gaps and nothing else:

1. A branch whose PR is merged on the forge counts as merged even when the worktree HEAD is not the PR head and the squash result no longer merges cleanly into `origin/<target>`.
2. A detached-HEAD `wt-*` worktree whose HEAD is reachable from `origin/<target>` is swept (today it is always skipped as `detached-head`).
3. The sweep runs at session start and resume, not only at turn end.
4. The scratch root resolves outside any run worktree, so a `wt-*` is never nested in a session worktree and `contains-worktree` never blocks that parent.

Concept: approved as proposed in the issue body (milestone definition). The planner could not read the issue body (no `gh` in this agent's tool scope), so the four gaps above come from the milestone objective, the queue title and the code read below.

Pareto: queue label `pareto:P3`; the issue's own Pareto line governs filing. One concern (worktree hygiene), one reviewable PR.

### Existing artifacts reused

- No `.blackhole/plans/issue-2109*.md`, `issue-2109-design.md` or `.blackhole/staged/2109/` exists. Nothing to reuse.
- Prior plan for the same code: `documentation/plans/plan-campaign-remove-blackhole-tmp-worktrees-on-merged-or-gone-branches-5-99-gb.md` (#1914, archived, implemented). Its guard design (one `assessWorktreeRemoval`, worktrees only, never branches) binds this PR.

### Sizing (binding: 12 files, 600 changed lines, 5 issues, 3 domains)

| Budget | Estimate | Limit |
|---|---|---|
| Authored files | 8 (see Critical Files) | 12 |
| Changed lines | about 350 (about 45 + 150 + 35 + 6 + 35 + 25 + 45 + 12 across the 8 files) | 600 |
| Issues | 1 | 5 |
| Domains (first path segment, documentation excluded) | 2 (`scripts`, `src`) | 3 |

Regenerated mirrors under `skills/`, `references/`, `plugins/*` come from `bun run build`, not from hand edits; they are mechanical output of the 8 authored files and are not planned paths (`checkUnitSize` counts plan-declared paths, documentation excluded). Nothing is cut: no `scopeCut`.

## Task Breakdown

Order is tests first inside each task. Each task is one commit (`fix(worktree): ...`, Conventional Commits). No TODO comments, no AI attribution lines.

### T1. Forge-merged branch counts as merged: ancestor-of-PR-head proof

[NEEDS CLARIFICATION: the exact squash-merged repro in #2109 was not readable by the planner; the implementer confirms with `gh issue view 2109` that the miss is "HEAD behind the merged PR head, remote branch deleted, squash result conflicts with later main edits", and adjusts the failing test (not the guard set) if the issue shows another shape.]

- Test first, `scripts/lib/worktree-removal.test.ts`, real throwaway repos (`sweepStaleWorktrees against real throwaway git repos`):
  - `forge-merged: HEAD behind the merged PR head, remote branch deleted, main edited after the squash, is removed and the branch kept`. Build: two commits `c1`, `c2` in the worktree branch; PR `headRefOid` = `c2`; `git reset --hard c1` in the worktree (so `c2` stays an object, on no remote ref); main gets a squash commit adding `b.txt` then a later commit editing it, so `merge-tree` against `origin/main` conflicts (today: `unpushed-commits`).
  - `forge-merged: one commit beyond the merged PR head is still refused as unpushed-commits` (the post-push commit case, directory and HEAD survive).
  - `P2b` fake-git test: HEAD equal to no merged head, `merge-base --is-ancestor HEAD <head>` answering 0, proves `{ ok: true }` without `rev-list`; answering 1 or an error proves nothing. Extend the read-only subcommand test with `merge-base`.
- Code, `scripts/lib/worktree-removal.ts` `unpushedProof`: after the P2 equality check and before P1, for each `wt.mergedHeads` run `merge-base --is-ancestor HEAD <head>` in the worktree; exit 0 returns `proven`. Any other result falls through to P1 and P3 unchanged. Update the `unpushedProof` doc comment (P2b) once, there.
- Branch pass: `scripts/lib/merged-branch-cleanup.ts` already passes `mergedHeads` to `assessWorktreeRemoval`, so it gains P2b with no source change. Add one test in `scripts/lib/merged-branch-cleanup.test.ts` that the branch pass's worktree step removes such a worktree (the branch itself stays refused by `local-tip-mismatch`).
- Acceptance: the three named tests pass; `bun test scripts/lib/worktree-removal.test.ts scripts/lib/merged-branch-cleanup.test.ts` exits 0.

### T2. Detached-HEAD worktree reachable from `origin/<target>` is swept

- Tests first, `scripts/lib/worktree-removal.test.ts`:
  - Fake git: in-scope detached worktree, `merge-base --is-ancestor HEAD origin/main` answering 0, becomes `would-remove` with `signal: 'detached'` under `--dry-run`.
  - Fake git: ancestor check answering 1, or failing (code 128), stays `skipped` with reason `detached-head` (fail closed). The existing `detached-head: reported, never removed` fake test keeps passing unchanged.
  - Fake git: PR lists are not loaded when the only candidate is detached (`prLists` call count 0).
  - Real git: the existing real `detached-head: a detached wt-* is reported and left on disk` test is replaced by two: a detached `wt-9` at the pushed `main` commit is `removed`, `existsSync` false; a detached worktree holding one extra unpushed commit is `skipped` `detached-head` and survives.
  - Real git: a detached worktree at main with an untracked file is `refused` `dirty-worktree`; one under a peer claim (`wt-12`, `peerClaims: {'12': ...}`) is `refused` `active-claim`; a detached worktree outside the scratch root is `skipped` `out-of-scope`.
- Code, `scripts/lib/worktree-removal.ts`:
  - `select()` stops returning `detached-head` for a missing branch; the main loop handles `branch === null`: run `merge-base --is-ancestor HEAD <remote>/<targetBranch>` with cwd the worktree; exit 0 gives signal `'detached'`, anything else gives `skipped` `detached-head`.
  - A detached candidate goes through the same `assessWorktreeRemoval` as every other (claims by `wt-<n>` directory name, dirty tree, ignored campaign state, lock, grace, caller cwd, unpushed proof), then the same two-phase assess-all-then-remove.
  - Widen `StaleWorktreeResult.signal` to `'merged' | 'gone' | 'detached' | null`; the `lists`/`readRefs` load condition becomes "some selected entry has no skip and a branch".
- CLI test, `scripts/merged-branch-cleanup.test.ts`: a detached `wt-*` at `origin/main` in the scratch root appears in `report.stale_worktrees.results` as `removed`, `signal: 'detached'`; `--dry-run` leaves it on disk.
- Acceptance: all tests above pass; no branch is ever deleted by the stale pass (the existing live-sweep test asserting no `branch`/`push`/`--force`/`--delete` call stays green).

### T3. Sweep also runs at session start (prose)

- `src/references/recovery-protocol.md` §5 checklist: add step `2a` right after step 2 (`git worktree prune` + `git fetch --prune`): run `bun run scripts/merged-branch-cleanup.ts --campaign-dir <abs .blackhole> --repo-root <abs repo-root> [--lane <lane>]` at session start and resume, after the fetch so `origin/<target>` is current, and copy any `failed` entry into `notes`. Source path only (V-INVOKE-01).
- `src/references/recovery-protocol.md` §6(c): replace "The turn-end sweep" with "The session-start and turn-end sweep"; add that a detached `wt-*` reachable from `origin/<target>` and a forge-merged worktree whose HEAD is an ancestor of the merged PR head are now removed by it, still never a branch.
- `src/agents/orchestrator.md` and `src/references/phase-loop.md` already state the turn-start and step 4.8 runs and are not touched (outside this milestone's scope list).
- Acceptance: `bun run scripts/verify.ts` exits 0 (playbook-invocation check V-INVOKE-01 and the build-input checks pass); `Grep "2a\." src/references/recovery-protocol.md` returns the new step.

### T4. Scratch root resolves outside any run worktree

[NEEDS CLARIFICATION: confirm in #2109 that "resolves the .tmp root outside any run worktree" means anchoring a relative `scratchpad_dir` on the main worktree rather than on the run worktree; the plan assumes so because a relative value resolved against a linked run worktree nests `wt-<n>` inside it and trips `contains-worktree` on that parent.]

- Tests first, `scripts/worktree-path.test.ts`:
  - Pure: `resolveWorktreeRoot({ scratchpad_dir: 'scratch' }, '/r/session/.blackhole', '/t', '/r/main')` equals `path.resolve('/r/main', 'scratch')`; an absolute `scratchpad_dir` is unchanged; the unset default still ignores `mainTop`; `mainTop: null` keeps today's result (the three existing `resolveWorktreeRoot` tests pass unchanged).
  - Real git: a main clone with config `scratchpad_dir: ".blackhole/.tmp"` and a linked worktree `s1` of it; `run(['--issue','12','--campaign-dir', <s1>/.blackhole])` prints `<main>/.blackhole/.tmp/wt-12`, not a path under `s1`. From the main clone itself the output is unchanged.
  - Real git: the ownership refusal (`belongs to another clone`) and non-empty-directory refusal tests stay green.
- Code, `scripts/worktree-path.ts`: add exported `mainWorktreeTop(base, git)` (returns `dirname(gitCommonDir)` when the common dir's basename is `.git` and it differs from `base`, else `null`, reusing `gitCommonDir`/`realDeps` from `peer-campaigns.ts`); give `resolveWorktreeRoot` an optional fourth parameter `mainTop: string | null = null` that replaces `base` as the anchor for a relative `scratchpad_dir` only. `run()` passes `mainWorktreeTop(base, realDeps.git)`.
- Code, `scripts/merged-branch-cleanup.ts`: pass the same `mainWorktreeTop(path.dirname(campaignDir), ...)` at the `resolveWorktreeRoot` call so the sweep's scope root equals the root `worktree-path.ts` hands out. Update the usage comment.
- `assessWorktreeRemoval`'s `contains-worktree` check is not touched; the existing fake tests for it stay green (a worktree that really holds another registered worktree is still refused).
- Acceptance: the tests above pass; `bun test scripts/worktree-path.test.ts scripts/merged-branch-cleanup.test.ts` exits 0.

### T5. Build and close-out

- `bun run build` regenerates the mirrors of `recovery-protocol.md` and the three changed scripts; commit them with the source change in the same PR, never hand-edited.
- PR body: `Closes #2109`, a `## Proof` section (commands and quoted results), a `## Blast-Radius Evidence` section with `executed:` lines from the Blast Radius table below.
- Acceptance: `git diff --stat origin/main` shows the 8 authored files plus build mirrors only, under 600 authored changed lines.

## Critical Files

| File | Change | Task |
|---|---|---|
| `scripts/lib/worktree-removal.ts` | P2b ancestor proof; detached eligibility; `signal` union | T1, T2 |
| `scripts/lib/worktree-removal.test.ts` | new fake and real-git tests; replace the real detached test | T1, T2 |
| `scripts/lib/merged-branch-cleanup.test.ts` | branch-pass worktree step uses P2b | T1 |
| `scripts/merged-branch-cleanup.ts` | main-worktree anchor for the scope root; usage comment | T4 |
| `scripts/merged-branch-cleanup.test.ts` | CLI detached-sweep test | T2 |
| `scripts/worktree-path.ts` | `mainWorktreeTop`; `resolveWorktreeRoot` fourth parameter | T4 |
| `scripts/worktree-path.test.ts` | pure and real-git root tests | T4 |
| `src/references/recovery-protocol.md` | §5 step 2a; §6(c) wording | T3 |

Not touched: `scripts/lib/merged-branch-cleanup.ts` (it already passes `mergedHeads`; the milestone scope lists it, but no source change is needed), `src/agents/orchestrator.md`, `src/references/phase-loop.md`, `src/references/config-template.md` (`scratchpad_dir` row stays correct; no new config key, so V-CONFIG-02 and V-CONFIG-03 do not apply).

## Codebase Conventions

| Touchpoint | Convention | Source | Required by |
|---|---|---|---|
| CLI argv | `parseFlags` / `unknownFlagKeys` from `argv-flags.ts`; usage error is `UsageError` from `claim-cli.ts` (do not add another `UsageError`) | `scripts/merged-branch-cleanup.ts:3-4,34`; `scripts/worktree-path.ts:4` | V-INT-01..03 |
| CLI exit | `import.meta.main`; usage exit 2, failure exit 1 | `scripts/worktree-path.ts:70-75` | V-INT-01..03 |
| Git access | Injected `GitRunner`, read-only subcommands in the guard, `--no-optional-locks` on `status`; never a direct `spawnSync` in the guard | `scripts/lib/worktree-removal.ts:155-187`; `scripts/lib/merged-branch-cleanup.ts:80` | V-INT-02, V-SEC-14 |
| Git common dir | Reuse `gitCommonDir` and `realDeps`, never reimplement `rev-parse --git-common-dir` | `scripts/peer-campaigns.ts:106` | V-INT-02 |
| Removal guard | One definition of "safe to remove", `assessWorktreeRemoval`; the stale pass assesses every candidate before the first removal | `scripts/lib/worktree-removal.ts:155,265-331` | V-DRY-01, V-INT-04 |
| Tests, selection | `fakeGit(answer)`, `staleOpts`, `refAnswers`, `rows` helpers | `scripts/lib/worktree-removal.test.ts:39,286,307,319` | V-INT-01 |
| Tests, real git | `setup()`, `addWorktree`, `commitIn`, `sweep(fx, lists, over)` against throwaway repos; clean up with `rmSync` in `afterEach` or `finally` | `scripts/lib/worktree-removal.test.ts:528-590`; `scripts/merged-branch-cleanup.test.ts:33-62` | V-INT-01 |
| Prose invocation | Scripts by source path `bun run scripts/<file>.ts`, never a `package.json` alias | `src/references/phase-loop.md:264` | V-INVOKE-01 |
| Build outputs | Edit `src/` and `scripts/`, run `bun run build`; never hand-edit mirrors | `blackhole-protocol.md` | V-INT-02 |
| Comments | One canonical rationale at the definition (`unpushedProof`, `RemovalRefusal`); no issue numbers in source comments | `mercure-implementation-rules.md` | V-DOC-05, V-DOC-06 |

## Dependency Blast-Radius

| Changed File | Downstream Consumers | Blast Radius |
|---|---|---|
| `scripts/lib/worktree-removal.ts` | `scripts/lib/merged-branch-cleanup.ts` (`assessWorktreeRemoval`, types), `scripts/merged-branch-cleanup.ts` (`sweepStaleWorktrees`, `PrLists`), `scripts/lib/worktree-removal.test.ts`, `scripts/merged-branch-cleanup.test.ts`, `scripts/lib/merged-branch-cleanup.test.ts`, orchestrator reading the `stale_worktrees` JSON | MEDIUM |
| `scripts/worktree-path.ts` | `scripts/merged-branch-cleanup.ts` (`resolveWorktreeRoot`), `phase-implement.md` worktree-creation checklist (`worktree-path.ts --issue`), `unharnessed-worker.ts` and campaign-status helpers that name the scratch path | MEDIUM |
| `src/references/recovery-protocol.md` | 5 generated mirrors (`references/`, `skills/blackhole/references/`, `plugins/blackhole*/...`), orchestrator recovery runs | LOW |

**Overall blast radius**: MEDIUM. The sweep is the only deleter; every widening goes through the unchanged `assessWorktreeRemoval`.

## Blast Radius

| Surface | Outside the diff | Why it matters |
|---|---|---|
| Callers | `src/agents/orchestrator.md:19` (turn-start run), `src/references/phase-loop.md:264-272` (step 4.8), `src/references/blackhole-protocol.md:83` (prune cadence) | They run the CLI whose report gains `signal: 'detached'`; they copy only `failed` entries, no branching on `signal` |
| Consumers | Report JSON `stale_worktrees.results[].signal` (new value `detached`); build mirrors under `plugins/blackhole/scripts/`, `plugins/blackhole-claude/scripts/` | Any consumer that enumerates `signal` values must accept the third value |
| Config | `scratchpad_dir` in `.blackhole/config.json` (`config-template.md:38`): a relative value now anchors on the main worktree from a linked one | A repo that set a relative value and ran from a linked worktree gets a different root; absolute and unset values are unchanged |
| Data | none (no state file is written; `queue.json` is only read for own claims) | |
| CI | `bun run verify` checks (playbook-invocation, build-input dirs, build mirror freshness) | The mirrors must be regenerated or the tree-drift check fails |

**Safety fact** (executed in the plan phase, re-run by the implementer): the only non-test importers of the changed exports are the files in this plan. Proven by Grep for `assessWorktreeRemoval|StaleWorktreeResult|sweepStaleWorktrees|StaleReason|StaleWorktreeReport|stale_worktrees` over `scripts` and `src`, which returned `scripts/lib/merged-branch-cleanup.ts:3`, `scripts/lib/worktree-removal.ts:13`, `scripts/merged-branch-cleanup.ts:4`, the three test files, and one prose line each in `src/agents/orchestrator.md`, `src/references/blackhole-protocol.md`, `src/references/phase-loop.md`, `src/references/recovery-protocol.md` (`scripts/lib/pareto-score.ts:3` matched the pattern on an unrelated `StaleReason` name); and for `resolveWorktreeRoot|defaultWorktreeRoot` over `scripts` excluding tests, which returned only `scripts/merged-branch-cleanup.ts:20,106` and `scripts/worktree-path.ts:12,22,29,36,54`.

## Risk Assessment

| Risk | Severity | Mitigation |
|---|---|---|
| P2b or the detached rule removes a worktree holding unpushed work | HIGH | P2b only proves HEAD contained in a merged PR head; a commit beyond it stays `unpushed-commits` (T1 test). Detached eligibility requires ancestry of `origin/<target>`; unproven or errored is a skip. Both go through every existing guard first. |
| Stale local `origin/<target>` makes a detached worktree look unreachable | LOW | Fails closed (kept). Session-start step 2a runs after `git fetch --prune`. |
| Relative `scratchpad_dir` root moves for linked-worktree sessions | MEDIUM | Only a relative value from a linked worktree changes; covered by the real-git `run()` test; documented in Blast Radius. |
| Plan assumption about the issue's exact repro | MEDIUM | Two markers above; the failing test is written first, so a wrong shape surfaces before code. |

## Stop Conditions

> On encountering any condition below, halt and report (return a structured "halted" status; no interactive channel) rather than improvising.

1. **Scope drift**: if the work needs a file outside Critical Files (for example a source change in `scripts/lib/merged-branch-cleanup.ts`, or a new config key), halt and report.
2. **A guard would be loosened**: if a fix seems to require relaxing `contains-worktree`, `dirty-worktree`, `active-claim`, `recent-activity`, `locked`, `ignored-campaign-state` or either unpushed refusal, halt. The milestone says every existing guard stays.
3. **Unproven removal**: if any new test shows a worktree with an unpushed commit being removed, halt and do not weaken the test.
4. **Issue body disagrees**: if `gh issue view 2109` shows a gap this plan does not cover, halt and report; do not widen the PR past 12 files or 600 lines.
5. **Test regression**: a previously green test in the four affected test files turning red for a reason outside the task halts the work.

## Sprint Contract

### Machine-verifiable
- [ ] `bun test scripts/lib/worktree-removal.test.ts scripts/lib/merged-branch-cleanup.test.ts scripts/merged-branch-cleanup.test.ts scripts/worktree-path.test.ts` exits 0, including the named tests `forge-merged: HEAD behind the merged PR head ...`, `forge-merged: one commit beyond ...`, the detached real-git tests and the `resolveWorktreeRoot` main-anchor tests
- [ ] Every pre-existing guard test (refusal tests for `main-worktree`, `caller-cwd`, `locked`, `contains-worktree`, `ignored-campaign-state`, `active-claim`, `peers-unreadable`, `recent-activity`, `status-failed`, `dirty-worktree`, `unpushed-*`) passes unmodified
- [ ] `bun run build` exits 0 and `git status` shows only the 8 authored files plus regenerated mirrors
- [ ] `bun run scripts/verify.ts` exits 0
- [ ] `git diff --shortstat origin/main` reports under 600 authored changed lines and no more than 12 authored files
- [ ] PR body contains `Closes #2109`, `## Proof` and `## Blast-Radius Evidence`

### Human-verifiable
- [ ] `bun run scripts/merged-branch-cleanup.ts --campaign-dir <abs .blackhole> --repo-root <abs repo-root> --dry-run` on a repo with a detached `wt-*` at `origin/main` lists it `would-remove` with `signal: "detached"`
- [ ] `recovery-protocol.md` §5 step 2a reads as a session-start step and §6(c) names the session-start and turn-end sweep

## Execution Strategy

**Pattern**: Sequential for T1, T2, T4 (all edit or depend on `scripts/lib/worktree-removal.ts` and the same test files); T3 (prose) is independent and may run in parallel with T4. T5 last.

| Agent | Task(s) | Model | Delegation Contract |
|-------|---------|-------|---------------------|
| implementer (`x-implement`) | T1, T2 | sonnet | **Objective**: forge-merged proof and detached sweep, tests first. **Output format**: commits `fix(worktree): ...`, green affected tests quoted. **Scope**: `scripts/lib/worktree-removal.ts`, `scripts/lib/worktree-removal.test.ts`, `scripts/lib/merged-branch-cleanup.test.ts`, `scripts/merged-branch-cleanup.test.ts`; read-only elsewhere. **Tool guidance**: real throwaway git repos for removal tests, fake `GitRunner` for selection tests. **Stop condition**: the named T1 and T2 tests pass and no pre-existing guard test changed. |
| implementer (`x-implement`) | T4 | sonnet | **Objective**: scratch root anchored outside a run worktree. **Output format**: commit `fix(worktree): ...`, test output quoted. **Scope**: `scripts/worktree-path.ts`, `scripts/worktree-path.test.ts`, `scripts/merged-branch-cleanup.ts`. **Tool guidance**: reuse `gitCommonDir`/`realDeps`; no new `UsageError`. **Stop condition**: the T4 tests pass and the three existing `resolveWorktreeRoot` tests pass unchanged. |
| implementer (`x-implement`) | T3 | sonnet | **Objective**: session-start step and §6(c) wording. **Output format**: commit `docs(recovery): ...`. **Scope**: `src/references/recovery-protocol.md` only. **Tool guidance**: source-path invocation only. **Stop condition**: `bun run scripts/verify.ts` exits 0. |
| implementer (`x-implement`) | T5 | sonnet | **Objective**: build mirrors, PR body, evidence. **Output format**: PR with `Closes #2109`, `## Proof`, `## Blast-Radius Evidence`. **Scope**: build outputs via `bun run build` only. **Tool guidance**: never hand-edit a generated tree. **Stop condition**: Sprint Contract machine-verifiable boxes all checked. |

**Parallelization**: T1 then T2 (same files), T4 after T2 or alongside T3; at most 2 concurrent agents; T5 after all.
