---
type: plan
summary: "Standard-track bugfix plan for issue #2096: resolve open PR headRefName and campaign lane branches across stack-parent, stack-repair, and reference docs"
status: archived
outcome: implemented
review_trigger: "on issue-close #2096"
created: 2026-12-08
last_updated: 2026-12-08
related:
  - documentation/plans/plan-discovery-worktree-guard-prefers-a-misconfigured-u-over-the-branch-own-tracking.md
---

# Plan - Issue #2096

## Objective
Fix hardcoded default-lane `blackhole/issue-<N>` branch assumptions across stack parent selection, stack recheck, and stack repair/restack/capture so lane-prefixed worker PRs (e.g. `antigravity/issue-2065` on PR `#2067`, `cursor/issue-N`, `codex/issue-N`, `claude/issue-N`) resolve to their actual open PR `headRefName` rather than nonexistent `origin/blackhole/issue-<N>`.
- **Root cause**: `pickStackParent` (`scripts/lib/stack-parent.ts:211`) returns `parentBranch: childBranchFor(parent)` (`blackhole/issue-<parent>`) without inspecting the open-PR snapshot's `headRefName` or parent queue lane; `recheck` (`scripts/stack-parent.ts:67`) builds its `owned` set via `childBranchFor(Number(id))` (default lane only, failing when `.blackhole/config.json` has no `catchup.lane` while catchup PRs carry `in-progress:antigravity`); `scripts/stack-repair.ts:84,281,592,604` hardcodes `childBranchFor(...)` without reading the PR `head.ref` or queue lane; and `src/references/queue-dag.md:79,334-336` and `src/references/phase-implement.md:12` still instruct workers to target `blackhole/issue-<parent>`.
- **Pareto**: Gain 5, Effort 2, Priority = 45 (>= 30, proceed).
- **Product Principles** (`documentation/reference/product-principles.md`, `rulings_revision: 9`): aligns with `R-005` (`stacking-is-the-only-behavior`; no config toggle added), 0 conflicts.
- **Design decision**: Strongest alternative rejected — reading only `readLaneConfig(config).lane` fails whenever `.blackhole/config.json` leaves `catchup.lane` unset while multiple lanes (`antigravity`, `cursor`, `codex`) open PRs concurrently, and fails for any slugged worker branch. Preferring the open PR's `headRefName` (`OpenPrSnapshot` / `readPrHeadRef`), falling back to unique `laneOfLabel` on the queue entry's `labels`, and only then falling back to `childBranchFor(id)` (`blackhole/issue-<id>`) handles every lane while keeping pure queue-only unit tests 100% backward-compatible.

## Touch-Paths
- `scripts/lib/stack-parent.ts`
- `scripts/lib/stack-parent.test.ts`
- `scripts/lib/forge-adapter/pr-landing.ts`
- `scripts/lib/forge-adapter/pr-landing.test.ts`
- `scripts/stack-parent.ts`
- `scripts/stack-parent.test.ts`
- `scripts/stack-repair.ts`
- `scripts/stack-repair.test.ts`
- `src/references/queue-dag.md`, plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/phase-implement.md`

## Documentation Impact
- `src/references/queue-dag.md`: update row `parent_branch` (`:79`) and Step 3b base/worktree instructions (`:334-336`) to use `<parentBranch>` / parent PR `headRefName` (`<lane>/issue-<parent>`, defaulting to `blackhole/issue-<parent>`). Preserve `CANONICAL_SENTENCE` (`:313`) verbatim (`V-STACK-03`).
- `src/references/phase-implement.md`: update named-parent base instruction (`:12`) from `blackhole/issue-<parent>` to `<parentBranch>` returned by `scripts/stack-parent.ts`. Preserve line `:14` (`git worktree add --no-track <scratchpad>/wt-<issue> -b ${lane}/issue-<issue> origin/main`) intact (`worker-git-safety.check.ts`).
- Compiled dist targets (`scripts/lib/build/targets.ts`, regenerated via `bun run build`):
  - For both `queue-dag.md` and `phase-implement.md`, regenerate all 9 companion reference mirrors: `references/`, `skills/blackhole/references/`, `.cursor/skills/blackhole/references/`, `.claude/skills/blackhole/references/`, `plugins/blackhole-claude/skills/blackhole/references/`, `plugins/blackhole/skills/blackhole/references/`, `.agents/build/skills/blackhole/references/`, `codex-skills/blackhole/references/`, `plugins/blackhole-agent-plugins/skills/blackhole/references/`.
  - Also regenerate runtime script copies under `plugins/blackhole/scripts/` and `plugins/blackhole-claude/scripts/` for `scripts/lib/stack-parent.ts`, `scripts/stack-parent.ts`, `scripts/stack-repair.ts`, and `scripts/lib/forge-adapter/pr-landing.ts`.
  - Compiled dist paths are intentionally omitted from `## Touch-Paths` via the `scripts/lib/build/targets.ts` indirection per `agents/planner.md` to satisfy `R6` (`max_files: 12`, `max_domains: 3`).
- Staged durable plan artifact: `documentation/plans/plan-discovery-stack-parent-hardcodes-blackhole-issue-n-instead-of-pr-head-branch.md` (with `documentation/INDEX.md` updated at carry time). Search-before-write checked via `scripts/doc-related.ts`: `duplicate_plan: null`; existing related plan `documentation/plans/plan-discovery-worktree-guard-prefers-a-misconfigured-u-over-the-branch-own-tracking.md` addresses git tracking rather than stack branch resolution. No ADR or `ARCHITECTURE.md` update needed.

## Critical Files
- `scripts/lib/stack-parent.ts`
- `scripts/lib/forge-adapter/pr-landing.ts`
- `scripts/stack-parent.ts`
- `scripts/stack-repair.ts`
- `src/references/queue-dag.md`
- `src/references/phase-implement.md`

## Codebase Conventions
- Branch & lane helpers: reuse `workerBranchFor`, `parseCampaignWorkerBranch`, and `isCampaignWorkerBranch` from `scripts/lib/campaign-branch.ts`, `childBranchFor(issue, lane?)` from `scripts/lib/stack-merge.ts:16`, and `laneOfLabel` from `scripts/lib/lane.ts:17` (`V-INT-02`, `V-DRY-01`).
- Clean module layering: in `scripts/lib/stack-parent.ts:2`, import `childBranchFor` from `./stack-merge.ts` rather than `../stack-repair.ts`.
- Zero extra API calls in `dispatch`: `OpenPrSnapshot.prs` (`scripts/lib/open-pr-snapshot.ts`) already carries `headRefName`; extract `parentBranches` from the single `readSnapshot()` call in `scripts/stack-parent.ts`.
- Dry-run isolation & seams: `scripts/lib/forge-adapter/pr-landing.ts` accepts an injected `PrRowFetcher`, and `scripts/stack-repair.ts` accepts `(argv, fetchRow, git)` through `main` (`:718-733`) while keeping non-`--apply` dry-runs free of git or forge I/O when no `fetchRow` is supplied.
- CLI flag discipline: parse all new flags via `parseFlags` (`scripts/lib/argv-flags.ts`, guarded by `argv-flags-adoption.check.ts`).
- `V-STACK-01` (`scripts/pr-lint.sh`): checks PR `baseRefName` against `stacked_on_pr`; returning accurate `parentBranch` restores `stack-parent` and `stack-repair` alignment with `V-STACK-01`.

## Database/API Schema Changes
No persisted queue schema breaking changes (`StackCandidate` / `StackedIssue` already allow optional `labels` and `parent_branch`). Backward-compatible TypeScript and CLI additions (`V-API-01`):
- `scripts/lib/stack-parent.ts`:
  - `StackCandidate`: add optional `labels?: string[]`.
  - `StackParentOptions`: add optional `parentBranches?: Record<string, string>` (keyed by parent issue ID string -> open PR `headRefName`).
  - Export pure helpers `snapshotParentBranches(issues, snapshot)` (maps open queue issue IDs with matching `pr` in `snapshot.prs` to `headRefName`) and `isOwnedQueueBranch(branch, issues)` (parses `<lane>/issue-<N>` via `parseCampaignWorkerBranch` across all campaign lanes and returns `true` when `String(parsed.issue)` exists in `issues`).
  - `pickStackParent(issues, issue, opts = {})`: keeps existing 3-argument signature; resolves `parentBranch` via precedence: (1) non-empty `opts.parentBranches?.[String(parent)]`, (2) unique `laneOfLabel` in `issues[String(parent)]?.labels` -> `childBranchFor(parent, lane)`, (3) fallback `childBranchFor(parent)`.
- `scripts/lib/forge-adapter/pr-landing.ts`:
  - Extend `PrRow.head` with optional `ref?: string | null`.
  - Export `readPrHeadRef(forge, repo, pr, fetchRow = defaultFetch): string | null` sharing one safe row reader with `readPrHeadSha` and rejecting missing/empty/dash-leading refs.
- `scripts/stack-parent.ts`:
  - `dispatch`: compute `parentBranches` from the existing `readSnapshot()` call when `--repo-slug` is passed; accept optional `--parent-branches <json>` flag override for deterministic CLI runs.
  - `recheck`: replace line `67`'s default-only `owned` set (`childBranchFor(Number(id))`) with `(branch) => isOwnedQueueBranch(branch, issues)` and support optional `--open-prs <path>` snapshot fixture path for offline CLI tests.
- `scripts/stack-repair.ts`:
  - `StackedIssue`: add optional `labels?: string[]` and `parent_branch?: string | null`.
  - Share one branch resolver `resolveIssueBranch` across all four sites (`--parent-branch`/`--child-branch` > `readPrHeadRef` when `allowForge` is true and PR number exists > queue `parent_branch` when matching `stacked_on` (for parents) or unique `laneOfLabel(labels)` > fallback `childBranchFor(id)`):
    - Line `84` (`findStackedChildren(issues, parentIssue, opts?)`): keeps optional 3rd `opts` defaulting to pure queue lookup (including `laneOfLabel(entry.labels)`), while `repair` (`:523`) passes `repoSlug`/`forge`/`fetchRow`/`allowForge: apply`.
    - Line `281` (`capture`): passes `fetchRow` from `main`, resolves `parentBranch` via `--parent-branch` > `readPrHeadRef` (when `--repo-slug` + parent `pr` exist) > parent `labels` `laneOfLabel` > `childBranchFor(parentIssue)`, and falls back to `origin/${parentBranch}` in `revParse` when local branch ref is absent.
    - Line `592` (`restack` `parentBranch`) & line `604` (`restack` `child.branch`): `main` (`:722-724`) forwards `fetchRow` and `git` to `restack` and `capture`; `restack` accepts optional `--child-branch <b>`, resolves both branches via `resolveIssueBranch` with `allowForge: apply || fetchRow !== undefined`, keeping dry-run CLI zero-I/O when no `fetchRow` is passed.

## Dependency Blast-Radius
Triggered by `>= 3` codebase consumers across modified interfaces (`childBranchFor` has 6 prod call sites + 1 re-export + 7 test refs; `findStackedChildren` has 2 prod + 5 test refs; `pickStackParent` has 1 prod + 37 test assertions; `readPrHeadSha`/`PrRow` has 1 prod + 7 test refs):

| Consumer | Classification | Compatibility Note | Baseline Verification |
|---|---|---|---|
| `scripts/stack-parent.ts:109` (`pickStackParent`) | `TRANSPARENT` | Optional `parentBranches` field extends existing options without breaking callers | `executed: bun test scripts/stack-parent.test.ts -> 12 pass, 0 fail (7d75e3eca)` |
| `scripts/lib/stack-parent.test.ts:40-364` (`pickStackParent`) | `TRANSPARENT` | Existing calls omit `parentBranches`/`labels` and keep `blackhole/issue-<parent>` fallback | `executed: bun test scripts/lib/stack-parent.test.ts -> 54 pass, 0 fail (7d75e3eca)` |
| `scripts/stack-parent.ts:67` (`childBranchFor`) | `TRANSPARENT` | Replaced inside `recheck` by `isOwnedQueueBranch` supporting all lanes including `blackhole` | `executed: bun test scripts/stack-parent.test.ts -> 12 pass, 0 fail (7d75e3eca)` |
| `scripts/stack-repair.ts:84,281,523,592,604,672` (`findStackedChildren`, `childBranchFor`) | `TRANSPARENT` | Optional `opts`/`fetchRow` preserve existing 2-arg calls and zero-I/O dry-runs | `executed: bun test scripts/stack-repair.test.ts -> 74 pass, 2 fail at pre-existing lines 626,649 (nativeRetargetGuard reads repo-root .blackhole/config.json)` |
| `scripts/stack-repair.test.ts:42,56,294,345,445,746,783` | `TRANSPARENT` | Existing fixtures omit `labels` and `fetchRow`, retaining `blackhole/issue-<N>` outputs | `executed: bun test scripts/stack-repair.test.ts -> 74 pass, 2 fail (same pre-existing lines 626,649)` |
| `scripts/lib/forge-adapter/pr-landing.ts:60` (`PrRow`, `readPrHeadSha`) | `TRANSPARENT` | Optional `PrRow.head.ref` leaves `readPrHeadSha` behavior identical | `executed: bun test scripts/lib/forge-adapter/pr-landing.test.ts -> 11 pass, 0 fail (7d75e3eca)` |

## Execution Strategy & Stop Conditions
- Before heavy test runs in the worktree, verify available host memory (`MemAvailable >= 2000MB` / serial execution per `testlock_carveout`); if memory is below threshold, halt and wait instead of running parallel test suites.
- Baseline pre-existing failure check: when running T0 in the clean implementer worktree (no `.blackhole/config.json` in `process.cwd()`), verify `scripts/stack-repair.test.ts` lines 626 and 649; if they still fail cleanly outside the live `.blackhole` directory, stop and diagnose whether `7d75e3eca` has a regression on `main` before modifying any test assertions.
- Backward-compatibility guard: if any existing unit test calling `pickStackParent` or `findStackedChildren` with bare queue entries (`{ status, pr }` without `labels` or `parentBranches`) stops returning `blackhole/issue-<N>`, abort and fix fallback ordering before proceeding.
- Dry-run isolation guard: if `scripts/stack-repair.ts restack` or `repair` without `--apply` and without an injected `fetchRow` spawns `git` or forge calls, halt and restore the `allowForge` gate.
- Doc/verify guard: if `bun run verify` fails `V-STACK-03` (`stacking-only`), `worker-git-safety` (keep `refs/heads/blackhole/` in `src/references/orchestrator-dispatch.md:45` and `git worktree add --no-track` in `src/references/phase-implement.md:14` unchanged), or `argv-flags-adoption`, stop and repair the source change rather than altering any verify rule.
- Dist diff guard: if `bun run build` modifies generated files outside the expected `queue-dag.md`/`phase-implement.md` reference mirrors and edited `scripts/` plugin runtime copies, revert and stop to inspect `scripts/lib/build/targets.ts`.

## Task Breakdown
1. **T0 TDD Baseline**: run `scripts/lib/stack-parent.test.ts`, `scripts/stack-parent.test.ts`, `scripts/stack-repair.test.ts`, and `scripts/lib/forge-adapter/pr-landing.test.ts` inside the clean implementer worktree before making edits. — **AC**: exact pass/fail counts are recorded in completion notes (`lib/stack-parent`: 54 pass, `stack-parent`: 12 pass, `pr-landing`: 11 pass, and `stack-repair` verified cleanly in worktree cwd).
2. **T1 RED tests for lane-prefixed branches & PR head refs**: add failing unit and CLI tests in `scripts/lib/forge-adapter/pr-landing.test.ts` (`readPrHeadRef` reads `head.ref` on GitHub/Gitea rows and returns `null` on missing/empty/`-`-prefixed/unreadable rows), `scripts/lib/stack-parent.test.ts` (`pickStackParent` prefers `parentBranches[parent]` e.g. `antigravity/issue-2065`, falls back to unique `laneOfLabel` e.g. `in-progress:antigravity` -> `antigravity/issue-2065`, and falls back to `blackhole/issue-N`; `snapshotParentBranches` extracts `headRefName` from `OpenPrSnapshot`; `isOwnedQueueBranch` matches `antigravity/issue-N`, `cursor/issue-N`, `codex/issue-N`, `blackhole/issue-N` for queued issues and rejects unknown branches), `scripts/stack-parent.test.ts` (CLI `--issue --parent-branches` emits `antigravity/issue-2065`; `recheck` with `--open-prs` treats `antigravity/issue-2065` as owned), and `scripts/stack-repair.test.ts` (lane-prefixed parent/child PRs in `findStackedChildren`, `capture` with PR head ref / `origin/<lane>/issue-N`, `repair` with injected `fetchRow`, and `restack` dry-run/apply). — **AC**: every new RED test fails prior to production code edits for the expected `blackhole/issue-N` hardcode or missing helper reason.
3. **T2 Implement `readPrHeadRef` and `stack-parent` PR head/lane resolution**: add `readPrHeadRef` and optional `PrRow.head.ref` in `scripts/lib/forge-adapter/pr-landing.ts`; in `scripts/lib/stack-parent.ts`, import `childBranchFor` from `./stack-merge.ts`, add `labels?` to `StackCandidate` and `parentBranches?` to `StackParentOptions`, export `snapshotParentBranches` and `isOwnedQueueBranch`, and update `pickStackParent`; in `scripts/stack-parent.ts`, populate `parentBranches` from `readSnapshot()` (with `--parent-branches` flag override) in `dispatch` and switch `recheck` `:67` to `isOwnedQueueBranch` (with optional `--open-prs` flag). — **AC**: all T1 tests in `pr-landing.test.ts`, `lib/stack-parent.test.ts`, and `stack-parent.test.ts` pass while existing `blackhole/issue-N` tests remain green.
4. **T3 Implement lane/PR-ref branch resolution in `scripts/stack-repair.ts`**: add optional `labels?` and `parent_branch?` to `StackedIssue`, unify branch resolution across lines `:84` (`findStackedChildren`), `:281` (`capture`), `:592` (`restack` `parentBranch`), and `:604` (`restack` `child.branch`), forward `fetchRow` and `git` into `restack` and `capture` from `main` (`:718-733`), add optional `--child-branch` on `restack`, and fall back to `origin/${parentBranch}` in `capture` `revParse` only when local branch ref is absent. — **AC**: all T1 `stack-repair.test.ts` cases pass and dry-run tests execute zero git/forge I/O when `fetchRow` is omitted.
5. **T4 Update docs & regenerate `bun run build` dist trees**: update `src/references/queue-dag.md:79,334-336` and `src/references/phase-implement.md:12` to use `<parentBranch>` / parent PR head branch rather than hardcoded `blackhole/issue-<parent>` (retaining `V-STACK-03` canonical sentence and line 14 worktree command), run `bun run build` to regenerate all 9 mirror copies for both docs plus `plugins/blackhole*/scripts/` runtime copies, and carry the staged plan into `documentation/plans/` with `documentation/INDEX.md` updated. — **AC**: `grep -n 'blackhole/issue-<parent>' src/references/queue-dag.md src/references/phase-implement.md` returns 0 matches and `bun run verify` reports zero build-drift or stack-doc contract failures.
6. **T5 Full Verification, Lint & Bugfix Decision Record**: run `bun run lint`, `bun run verify`, `bun test`, and verify PR requirements (`Closes #2096`, `## Root-Cause Decision Record` for `task_type: bugfix`, and `## Dependency Blast-Radius` post-change verification per `V-INT-05`). — **AC**: `bun run lint`, `bun run verify`, and `bun test` exit 0 with quoted pass counts and zero skipped or weakened assertions.

## Sprint Contract
Per-task ACs above are the contract. Done when: `pickStackParent` and `scripts/stack-parent.ts` (`dispatch` and `recheck`) use actual open PR `headRefName` with queue label lane fallback and default `blackhole/issue-N` fallback; `scripts/stack-repair.ts` (`findStackedChildren`, `capture`, `repair`, `restack`) resolves lane-prefixed parent and child branches without breaking zero-I/O dry-runs; `src/references/queue-dag.md`, `src/references/phase-implement.md`, all 9 compiled doc mirror trees, and plugin script mirrors are cleanly rebuilt via `bun run build`; staged durable plan is carried into `documentation/plans/` + `documentation/INDEX.md`; `bun run lint`, `bun run verify`, and `bun test` pass with zero failures; and the PR body carries `Closes #2096`, `## Root-Cause Decision Record`, and post-change `## Dependency Blast-Radius` proof (`V-INT-05`).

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
