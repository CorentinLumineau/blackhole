---
type: plan
summary: "Prevent forge-sync from linking a cross-clone same-lane peer's same-prefix PR as this campaign's own by gating open-PR ownership on queue PR match or local git refs/heads (#2177)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2177"
created: 2026-12-11
last_updated: 2026-12-11
related:
  - documentation/decisions/ADR-057-peer-campaign-detection-registry.md
  - documentation/investigations/bootstrap-does-not-detect-a-second-live-campaign-on-the-same-repo-account.md
---


# Plan - Issue #2177

## Objective
Fix the HIGH residual cut from issue #2112 (PR #2175, `.blackhole/plans/issue-2112-design.md` §3 and §8): when a same-lane peer campaign in another clone or on another machine opens a same-prefix PR (e.g. `blackhole/issue-N`, `claude/issue-N`, or `<lane>/issue-N`) before this turn's `forge-sync`, `scripts/lib/forge-sync.ts` currently classifies it as `open.own`, links `pr: P` onto this campaign's queue entry, and advances `phase` to `'review'` (`advancesToReview`). Once `entry.pr` is set, PR #2175's dispatch-time claim probe (`scripts/claim.ts` `hasOwnPr`) skips its open-PR and remote-branch checks, allowing this campaign to adopt and collide with the peer's PR.

Fix:
1. Add optional `localBranches?: ReadonlySet<string>` to `SyncInput` in `scripts/lib/forge-sync.ts` and thread an ownership predicate into `openPrIndex` (`scripts/lib/forge-sync.ts:101-124`) from `syncQueue` (`scripts/lib/forge-sync.ts:288-289`). When `localBranches` is provided, a same-lane/same-prefix open PR `p` targeting issue `n` is classified as this campaign's own (`open.own`) **only** if `issues[String(n)]?.pr === p.number` (already linked on this campaign's queue entry) **or** `p.headRefName` is present in `localBranches` (`refs/heads/*` in this clone). Otherwise, it is classified as a peer open PR hold (`open PR: <headRefName>`, falling back to `open PR: #<number>` when `headRefName` is empty) in `open.foreign` when neither an owned PR nor a higher-precedence foreign-lane hold exists for issue `n`.
2. In `scripts/forge-sync.ts`, read this clone's local branches via `git -C <repoRoot> for-each-ref --format=%(refname:short) refs/heads` (`readLocalBranches`, returning `undefined` outside a git repo) and pass `localBranches` to `syncQueue` (with injectable `opts.localBranches?: ReadonlySet<string> | null` in `runForgeSync` matching `opts.peers`).
3. Keep all edits in `scripts/lib/forge-sync.ts` strictly outside lines 1 and 145–269 (`extractRepoTouchPaths`, `stampTouchPaths`, `ingest`, `reconcile`) and append new unit tests as a new trailing `describe` block at the end of `scripts/lib/forge-sync.test.ts` so this PR merges cleanly with open PR #2226 (`blackhole/issue-2225`).

Pareto: Gain 6, Effort 3, Priority = 6 × (11 − 3) = 48 (≥ 30).

## Touch-Paths
- `scripts/lib/forge-sync.ts`
- `scripts/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `scripts/forge-sync.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None — `src/references/forge-sync.md` already documents that forge-sync links "the campaign's own open PR" and holds unowned open PRs with `open PR: <branch>`; this bugfix enforces that contract for cross-clone same-lane peers without introducing any new CLI flag, queue field, config key, or note token (route `docs_impact: false`).

## Critical Files
- `scripts/lib/forge-sync.ts` — pure queue-reconciliation core (openPrIndex, syncQueue, applyLane, LANE_NOTE); governs PR linking, phase advancement, and lane/peer holds.
- `scripts/forge-sync.ts` — thin CLI entrypoint (runForgeSync) feeding syncQueue from git, peer registry, and forge adapter.
- `scripts/claim.ts` — downstream consumer of the queue entry PR field (hasOwnPr) whose cross-clone open-PR guard was bypassed whenever forge-sync falsely linked a peer PR.
- `scripts/lib/record-adoption.ts` — explicit ADR-084 adoption flow (ADOPTION_NOTE clears open-PR holds and sets the adopted marker, which syncQueue preserves via liveMarker).
- `scripts/lib/pareto-order.ts` — wave scheduler (FOREIGN_HOLD matches open-PR holds so peer-held entries stay out of the ready set and drain work).

## Codebase Conventions
- **ADR-003 (pure lib + thin CLI)**: `scripts/lib/forge-sync.ts` stays 100% pure (zero filesystem, git, or network I/O); git branch discovery lives solely in `scripts/forge-sync.ts` and flows into `syncQueue` via optional `SyncInput.localBranches?: ReadonlySet<string>`.
- **Existing note vocabulary (`V-INT-02` / `V-DRY-01`)**: Reuse exported `OPEN_PR = 'open PR:'` (`scripts/lib/forge-sync.ts:65`). `LANE_NOTE` (`scripts/lib/forge-sync.ts:66`), `applyLane` (`scripts/lib/forge-sync.ts:205-209`), `FOREIGN_HOLD` (`scripts/lib/pareto-order.ts:25`), and `ADOPTION_NOTE` (`scripts/lib/record-adoption.ts:19`) already handle `open PR: <token>` for blocking, automatic release on PR close, scheduling hold, and explicit ADR-084 adoption.
- **Injectable test seams**: `runForgeSync` (`scripts/forge-sync.ts:105-108`) injects `adapter?`, `peers?`, `readLanding?`; add `localBranches?: ReadonlySet<string> | null` with the exact same `opts.x === undefined ? detect() : opts.x` pattern, and use `spawnSync('git', ['-C', repoRoot, ...], { encoding: 'utf8' })` matching `scripts/claim.ts:37-40`.
- **Fail-graceful outside git repos**: Matching `detectForCampaign` (`scripts/forge-sync.ts:103`), `readLocalBranches` returns `undefined` when `git` exits non-zero (e.g. non-git temp dir in unit tests), preserving legacy behavior when `localBranches` is `undefined`.
- **Dist-tree build**: After editing `scripts/lib/forge-sync.ts` and `scripts/forge-sync.ts`, run `bun run build` so generated mirrors under `plugins/blackhole/` and `plugins/blackhole-claude/` stay synchronized (`scripts/lib/build/targets.ts`).
- **PR #2226 merge-cleanliness discipline**: Do not modify line 1 or lines 145–269 of `scripts/lib/forge-sync.ts`; append new unit tests strictly after line 858 at the end of `scripts/lib/forge-sync.test.ts`.

## Database/API Schema Changes
No database or `queue.json` schema changes. Additive optional TypeScript input properties only (100% backwards-compatible):
- `SyncInput.localBranches?: ReadonlySet<string>` in `scripts/lib/forge-sync.ts`: local branch names (`refs/heads/*`, short form without `refs/heads/`) present in this clone. When omitted (`undefined`), `openPrIndex` retains existing lane/prefix-only ownership. When supplied (including an empty `Set`), a same-lane/same-prefix open PR is treated as this campaign's own only if `issues[String(n)]?.pr === p.number` or `localBranches.has(p.headRefName)`; otherwise it is recorded as an `open PR: <headRefName>` hold (or `open PR: #<number>` if `headRefName` is empty) unless an owned PR or a foreign-lane hold already applies for issue `n`.
- `runForgeSync` `opts.localBranches?: ReadonlySet<string> | null` in `scripts/forge-sync.ts`: optional override for tests; `undefined` reads `git -C <repoRoot> for-each-ref --format=%(refname:short) refs/heads`, `null` passes `undefined` to `syncQueue`.

## Execution Strategy & Stop Conditions
- Follow strict bugfix TDD: verify the baseline test suite passes first, author failing unit and CLI tests reproducing the cross-clone same-lane peer PR linking bug before editing production code, then implement the minimal diff strictly inside Touch-Paths.
- If any existing test in `scripts/lib/forge-sync.test.ts` or `scripts/forge-sync.test.ts` fails after adding `localBranches` (e.g. `twoWorktrees` host-scoped session test or fresh-checkout tests), stop immediately and inspect whether `readLocalBranches` mis-detected a non-git temp dir or changed `localBranches === undefined` fallback behavior before proceeding.
- If `git diff` touches lines 1 or 145–269 of `scripts/lib/forge-sync.ts` or edits inside `describe('syncQueue — touch_paths_by_label')` in `scripts/lib/forge-sync.test.ts`, revert those hunks and relocate edits to the designated regions so merge with PR #2226 stays conflict-free.
- If `bun run build` modifies any file outside the declared generated dist trees per `scripts/lib/build/targets.ts`, halt and inspect the dirty tree before committing.
- Do not change `LANE_NOTE`, `OPEN_PR`, `queue.json` field names, or `claim.ts` — if a test appears to require changing `claim.ts` or `pareto-order.ts`, stop and re-verify the hold note format against `LANE_NOTE` (`scripts/lib/forge-sync.ts:66`).

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run `bun test scripts/lib/forge-sync.test.ts scripts/forge-sync.test.ts` before modifying any file to verify the baseline passes. — **AC**: baseline test run exits 0 with 0 failures and pass/fail counts quoted in completion evidence.
- [ ] **Write Failing Unit Tests (`scripts/lib/forge-sync.test.ts`)**: Append a new `describe('syncQueue — same-lane peer PR guard', ...)` block after line 858 testing: (a) cross-clone same-prefix open PR (`blackhole/issue-N`, `Closes #N`, and branch-only `Part of #N`) with `localBranches: new Set(['main'])` and `pr: null` is NOT linked, does NOT advance `phase` to `'review'`, is NOT in `linked`, and blocks a `ready` or freshly-ingested entry with `notes: 'open PR: blackhole/issue-N'`; (b) configured-lane same-lane peer (`lane: 'acct-a'`, `in-progress:acct-a` label, `acct-a/issue-N` not in `localBranches`) is held and not linked; (c) own local branch present in `localBranches` links the PR and advances to `'review'`; (d) already-linked PR (`entry.pr === p.number`) stays linked even with empty `localBranches: new Set()`; (e) when both a lower-numbered unowned same-prefix peer PR and a higher-numbered own PR (in `localBranches` or `entry.pr`) are open, the own PR wins without a foreign hold; (f) `in-flight` and owner-gated (`awaiting-owner: ...`) entries keep their status/notes and do not link the peer PR; (g) when the peer PR closes, the `open PR:` hold releases back to `ready` with `notes: null`; (h) a live `adopted` marker stays adopted even when its branch is absent from `localBranches`; (i) under a configured lane, a stale abandoned peer PR (`isStale`) frees the entry to `ready` without linking (`pr: null`); (j) foreign-lane PR and same-clone `peerClaims` retain higher precedence than the unowned same-lane PR hold. — **AC**: new tests in the trailing `describe` block exist after line 858 and fail on unmodified `scripts/lib/forge-sync.ts` for the expected linking/hold reason before implementation lands.
- [ ] **Write Failing CLI Integration Tests (`scripts/forge-sync.test.ts`)**: Append a new `describe('forge-sync same-lane peer PR guard (local branches)', ...)` block testing `runForgeSync` in a real temporary git repo: (a) a same-prefix open PR whose branch does NOT exist in `refs/heads` is held as `open PR: <branch>` with `pr: null`; (b) after creating that local branch in the git repo (`git branch <headRefName>`), `runForgeSync` links the PR; (c) `opts.localBranches` injection overrides git discovery cleanly. — **AC**: new CLI tests exist in `scripts/forge-sync.test.ts` and fail before `scripts/forge-sync.ts` reads `refs/heads`.
- [ ] **Implement Pure Peer-PR Ownership Guard (`scripts/lib/forge-sync.ts`)**: Add `localBranches?: ReadonlySet<string>` to `SyncInput` (around line 49); add optional `isOwnedPr?: (issue: number, pr: ForgePr) => boolean` parameter and a `peerPr = new Map<number, string>()` bucket in `openPrIndex` (`scripts/lib/forge-sync.ts:101-124`) so an unowned same-lane PR records `${OPEN_PR} ${branch || `#${p.number}`}` and merges into `foreign` only when `!own.has(n) && !foreign.has(n)` (citing `open.own` consumer at `scripts/lib/forge-sync.ts:329` and `open.foreign` consumer at `scripts/lib/forge-sync.ts:324`); in `syncQueue` (`scripts/lib/forge-sync.ts:288-289`), build `isOwnedPr` when `input.localBranches` is defined checking `issues[String(n)]?.pr === p.number || (Boolean(p.headRefName) && input.localBranches.has(p.headRefName))` (matching `issues[key]` at `scripts/lib/forge-sync.ts:290` and `p.headRefName` at `scripts/lib/forge-sync.ts:113`). Touch zero lines in line 1 or lines 145–269. — **AC**: `bun test scripts/lib/forge-sync.test.ts` passes 100% (all pre-existing and newly added unit tests green) and `git diff scripts/lib/forge-sync.ts` does not touch line 1 or lines 145–269.
- [ ] **Wire Local Branch Discovery in CLI (`scripts/forge-sync.ts`)**: Import `spawnSync` from `'child_process'`, add `readLocalBranches(campaignDir)` running `git -C <repoRoot> for-each-ref --format=%(refname:short) refs/heads` (returning `undefined` on non-zero exit), add `localBranches?: ReadonlySet<string> | null` to `runForgeSync`'s `opts`, and pass the resolved `localBranches` into `syncQueue` (`scripts/forge-sync.ts:131`). — **AC**: `bun test scripts/forge-sync.test.ts` passes 100% (all pre-existing and newly added CLI tests green).
- [ ] **Rebuild Dist Trees & Verify Integrity**: Run `bun run build`, verify `bun test scripts/lib/forge-sync.test.ts scripts/forge-sync.test.ts`, run `bun run verify` / project typecheck & lint, and verify `git status` shows only declared Touch-Paths (plus generated dist mirrors). — **AC**: `bun run build` exits 0, both test files and project verification checks pass with 0 failures, and no file outside Touch-Paths is modified.

## Sprint Contract
- Baseline suite passes before edits (`bun test scripts/lib/forge-sync.test.ts scripts/forge-sync.test.ts`).
- Failing unit tests in `scripts/lib/forge-sync.test.ts` (appended after line 858) and failing CLI tests in `scripts/forge-sync.test.ts` reproduce cross-clone same-lane peer PR false linking before implementation.
- `scripts/lib/forge-sync.ts` gates `open.own` membership on `entry.pr === pr.number || localBranches.has(pr.headRefName)` when `input.localBranches` is provided, holds unowned same-lane PRs as `open PR: <branch>` in `open.foreign` when neither `own` nor another `foreign` hold applies, and leaves line 1 and lines 145–269 untouched for clean merge with PR #2226.
- `scripts/forge-sync.ts` populates `localBranches` from `git -C <repoRoot> for-each-ref --format=%(refname:short) refs/heads` (returning `undefined` outside git repos) with an injectable `opts.localBranches` test seam.
- `bun run build`, `bun test scripts/lib/forge-sync.test.ts scripts/forge-sync.test.ts`, and project lint/verify checks all pass with zero modifications outside Touch-Paths.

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
| `plan_over_budget` | PASS |
| `ac_facts_literal_bump` | PASS |
