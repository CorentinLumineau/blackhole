---
type: plan
summary: "M6 plan: decide-round writes reach origin (#2165), a changes_requested aggregate plans a fix-round on repos with no ai-review labels via a last_review queue field (#2090), and the umbrella #2117 closes"
status: current
review_trigger: "on milestone completion"
created: 2026-12-11
last_updated: 2026-12-11
plan_base_commit: 12646f84d5f44e07d8f598582d1bab02eab17e6d
related:
  - documentation/milestones/_active/open-backlog-burndown/README.md
  - documentation/milestones/_active/open-backlog-burndown/discovery.md
---

# Milestone 6: Campaign state flow: decide to origin, fix-round from own review

Initiative `open-backlog-burndown`, track Standard, base `main`, branch `initiative/open-backlog-burndown-m6`.
Kept issues: #2165, #2117, #2090. Dropped: none.

## Objective

1. **#2165**: a decide-round write (`campaign-record.ts` `park`, `resolve`, `decision`) reaches origin without a
   hand commit, so a fresh worktree or clone sees every new decision and parked decision.
2. **#2090**: after a `changes_requested` aggregate on a repo with no `ai-review:*` labels, `wave-plan.ts plan`
   gives the PR a `fix-round` unit and the wave receipt authorizes the `implementer` stamp (Option A, owner
   approval PD-21, `concept_approval {issue: 2090, body_hash: bb15fff7...}`): a `last_review` queue field plus a
   `drainStep` fallback. A forge sync never resets it to `review`.
3. **#2117**: the umbrella split into #2164 (merged as PR #2166, `queue.json` status `merged`) and #2165. With #2165
   in this PR nothing of #2117 remains, so the PR body also carries `Closes #2117`.

PR body trailers: `Closes #2165`, `Closes #2117`, `Closes #2090`.

## Sizing (binding budgets: 12 files, 600 lines, 5 issues, 3 domains)

| Budget | Planned | Limit | Basis |
|--------|---------|-------|-------|
| Files | 12 | 12 | hand-edited paths in Critical Files; generated trees excluded (rebuilt by `bun run build`, never planned) |
| Changed lines | about 430 | 600 | code 140, tests 235, docs 55 (estimate by file in Critical Files) |
| Issues | 3 | 5 | #2165, #2117, #2090 |
| Domains | 2 | 3 | `scripts`, `src` (`documentation/` is no domain) |
| Criteria | 9 | 12 | the criteria table in Task Breakdown |

The 12-file figure sits at the limit. Reserve rule: if a 13th file becomes necessary, drop the `phase-loop.md`
edit (T5) first; `queue-dag.md` already carries the full `last_review` lifecycle. Do not grow the PR. These
files are deliberately **not** touched although the milestone scope or the design note lists them:
`src/agents/orchestrator.md` (its review step cites `phase-review.md`), `src/references/blackhole-state.md`,
`src/references/forge-sync.md` (M1 also edits it; the preservation contract is written once in `queue-dag.md`),
`phase-implement.md`, `orchestrator-handoff.md`, `scripts/lib/state-write-guard.ts` and `wave-receipt.ts`
(already accept `fix-round` for `implementer`; #2164 already shipped the state-write-guard half of #2117).

## Task Breakdown

Acceptance criteria. #2090 criteria are quoted from `.blackhole/plans/issue-2090-design.md` (the issue's own three
criteria). #2165 and #2117 criteria are derived from the issue titles, the queue entries and the #2117 split
decision of 2026-12-10, since the issue bodies could not be read in this stage (see Sprint Contract).

| ID | Issue | Criterion | Test that proves it |
|----|-------|-----------|---------------------|
| AC1 | #2090 | After `last_review.status: changes_requested` with no `pr_facts.verdict`, `drainStep` returns `worker('fix-round','heavy')` | `pareto-order.test.ts` `drainStep` case |
| AC2 | #2090 | An existing `ai-review:*` verdict still wins: `pr_facts.verdict: 'LGTM'` with `last_review changes_requested` keeps the LGTM path | `pareto-order.test.ts` precedence case |
| AC3 | #2090 | `last_review.status: approved` reads as LGTM (reaches merge-gate), `rethink` returns `held('owner')`, absent `last_review` still returns `worker('review','light')` | `pareto-order.test.ts` three cases |
| AC4 | #2090 | A forge sync keeps `last_review` on an open PR with an unchanged or unknown head, and clears it on closed-unmerged, on a PR switch, and on a moved head for a non-approved verdict; an `approved` verdict survives a moved head | `forge-sync.test.ts` `syncQueue — last_review` block, six cases |
| AC5 | #2090 | `wave-plan.ts plan` plans `fix-round` and `check` accepts it, with no hand edit | `pareto-order.test.ts` `planWave`/`checkBatch` case on a `last_review` fixture |
| AC6 | #2165 | On a tracked-state repo, `resolve`, `decision` and `park` commit only the decide-round state files and push them to `origin/<target_branch>` | `decide-round.test.ts` against a real temp git repo with a bare origin |
| AC7 | #2165 | On `state_store: branch`, the same writes push `blackhole/state` through `pushState` | `decide-round.test.ts` with a fake `pushStateBranch` dep |
| AC8 | #2165 | A refusal (behind origin, HEAD not on the target branch, push rejected, not a git repo) never loses the decision: the local write stands and the output names the reason | `decide-round.test.ts` four refusal cases |
| AC9 | #2117 | Both halves of the umbrella are closed: #2164 merged (PR #2166) and AC6 to AC8 here; no tracked archive deletion or decide-round file is left uncommitted | `git status --porcelain -- .blackhole` empty after the AC6 test run, asserted in the test |

### T1. Red tests for `drainStep` (#2090, AC1 to AC3, AC5)

Edit `scripts/lib/pareto-order.test.ts`, inside `describe('drainStep')` and the `planWave`/`checkBatch` area,
using the existing `openPr`, `facts`, `worker`, `held` helpers:

- `last_review {status:'changes_requested'}` with `pr_facts` verdict null: expect `worker('fix-round','heavy')`.
- same, with `pr_facts.verdict 'LGTM'`: expect the LGTM path (label wins).
- `approved`: expect `action('merge-gate')`; with `notes: 'ci-red'`: expect `worker('ci-fix','heavy')`.
- `rethink`: expect `held('owner')`; `rethink` plus a label verdict: expect the label path.
- no `last_review`, null verdict: expect `worker('review','light')` (unchanged).
- `planWave` over a `changes_requested` fixture yields step `fix-round`; `checkBatch` accepts it.

Acceptance: `bun test scripts/lib/pareto-order.test.ts` fails on the new cases and passes on every existing case.

### T2. `LastReview` type and `drainStep` fallback (#2090, AC1 to AC3, AC5)

- `scripts/lib/campaign-status/types.ts`: add `export type LastReview = { status: 'approved' | 'changes_requested' | 'rethink'; head_sha?: string | null; at: string }` and `last_review?: LastReview | null` on `QueueIssue`. `PrFacts` stays untouched (its `verdict` stays the `ai-review:*` label suffix).
- `scripts/lib/pareto-order.ts` `drainStep` (lines 56 to 58): resolve `labelVerdict = issue.pr_facts?.verdict ?? null`; when it is null and `last_review.status === 'rethink'` return `held('owner')`; otherwise `verdict = labelVerdict ?? campaignVerdict` with `approved` mapped to `LGTM` and `changes_requested` to `NEEDS_CHANGES`. One resolution inside `drainStep` serves `planWave`, `checkBatch`, `heldOf`, `orderReady`, `orderIssues`, `roadmap-row.ts` and `roadmap/render.ts` unchanged.

Acceptance: T1 tests pass; `bun test scripts/lib/pareto-order.test.ts scripts/wave-plan.test.ts` green (run `scripts/**/wave-plan*.test.ts` if the file names differ).

### T3. Red tests, then `forge-sync` preservation (#2090, AC4)

`scripts/lib/forge-sync.test.ts`, new `describe('syncQueue — last_review')` using the existing `issue`, `pr`, `sync`
helpers and the `queue()` builder of the neighbouring `linked PR reconcile` block. Cases: (1) kept with head
unchanged; (2) kept when `row.headRefOid` is absent; (3) cleared on `closed-unmerged` (landing read); (4) cleared
when `entry.pr` switches to another own PR; (5) `changes_requested` cleared when `row.headRefOid` differs from
`last_review.head_sha`; (6) `approved` kept when the head moved (the `promote-artifact` docs commit).

`scripts/lib/forge-sync.ts` `syncQueue`: `last_review` already survives because entries are spread (`{...entry}`),
so the change is the three clears only:

- `closed-unmerged` branch (line 313): drop `last_review` next to `pr_facts`.
- own-PR link branch (line 328): when `next.pr` is a number and differs from `ownPr.number`, drop `last_review`.
- before the `pr_facts` rewrite (line 333): drop a non-approved `last_review` when both `last_review.head_sha` and the PR row's `headRefOid` are non-empty strings and differ.

`prFactsOf` stays forge-derived only. Verify first that the `ForgePr` type used by `forge-sync.ts` carries `headRefOid` (`scripts/lib/forge-adapter/types.ts`); if it is not on the sync-side type, widen the type, do not re-read the forge.

Acceptance: the six cases pass; all existing `forge-sync.test.ts` cases still pass.

### T4. Red tests, then decide-round publish (#2165 and #2117, AC6 to AC9)

Design (the owner approved no design for #2165, so this is the minimal reading of its title; the alternative below
was weighed first):

- `scripts/lib/campaign-status/decide-round.ts`: add `publishDecideState(input, deps)` returning `{status: 'pushed' | 'unchanged' | 'none' | 'refused' | 'failed'; target: 'state-branch' | 'target-branch' | null; reason?: string}`. Input: `campaignDir`, `repoRoot`, `store` (`resolveStateStore`), `kind` (`detectStateKind`), `targetBranch` (config `target_branch`), `message`. Deps `{ pushStateBranch, commitAndPush }` default to `pushState` from `scripts/lib/state-branch.ts` and a small git sequence; tests inject fakes and also run the git path for real.
- Routing: `store === 'branch'` pushes `blackhole/state` (reuse `pushState`, which already commits on top of the remote tip and never touches the working tree). Else `kind === 'tracked'`: refuse unless HEAD is the target branch and `checkStateWrite` (`repo-state-kind.ts`) says writable, then `git commit --only -- .blackhole/owner-decisions.json .blackhole/pending-decisions.json` and `git push origin HEAD:<target_branch>` (fast-forward only). Else (`local` kind, `local` store, or no git work tree): `none`, no output.
- Failure is fail-open and loud: any thrown git error becomes `failed` with the stderr line; the decision is already written, so nothing is rolled back.
- `scripts/campaign-record.ts`: `runRecord` gains one injected `publish` parameter (default the system implementation, tests pass a fake, as `hold` and `ownerGate` already do). After the write of `park`, `resolve` and `decision` it appends one line `State: <pushed|refused|failed> <target> <reason>` to the printed output, and appends nothing for `none` or `unchanged`. The `decide` subcommand writes only `decide-baseline.json` (gitignored, travels on the state branch) and is not published.
- Rejected alternative, strongest case stated: a commit on a throwaway branch plus a PR per decision keeps `main` free of direct commits (V-BRANCH-02) and needs no fast-forward race. It loses because a decision answered from a phone must be visible on the next fetch, a PR per answer is a review round per answer, and `repo-state-guard.ts` already defines tracked state as committed on the target branch, so state commits there are the established convention, not a new bypass. Only the two decision files are committed, never code.

Tests (`scripts/lib/campaign-status/decide-round.test.ts`, which already drives `runRecord`): a temp repo with a bare
`origin`, `.blackhole/` tracked, then `resolve` and `park` leave `origin/main` holding the new JSON and the
working tree clean for `.blackhole` (AC6, AC9); fake store `branch` calls `pushStateBranch` once with the message
(AC7); HEAD on a feature branch, origin ahead, rejected push and non-git directory each print the reason and keep
`owner-decisions.json` written (AC8); a `local` repo prints nothing extra.

Acceptance: the new cases pass; the existing `runRecord` tests in `decide-round.test.ts`, `record.test.ts`,
`pending-decisions.test.ts`, `route-artifacts.test.ts`, `owner-gate.test.ts` pass with no output change.

### T5. Playbook prose (#2090 lifecycle, #2165 contract)

- `src/references/queue-dag.md`: a `last_review` row in the per-issue fields table (shape, written at review triage, forge-sync preserves it and clears it on closed-unmerged, PR switch and a moved head for a non-approved verdict, cleared by the orchestrator when a `fix-round`, `ci-fix` or non-carried `rebase` returns, never cleared on `promote-artifact` or `review_carry: true`), and the `drainStep` paragraph (around line 401) states the precedence: label verdict, then `last_review`. V-VOCAB-01 reads lines that hold both `phase` and `status: <token>`: keep `phase` off every line that names `changes_requested`.
- `src/references/phase-review.md`: the aggregate-to-ledger checklist (lines 17 to 23) writes `last_review: {status, head_sha: <the --head value>, at}` next to `review_iteration` for `approved`, `changes_requested` and `rethink`, never for `error`.
- `src/references/phase-loop.md` (around lines 168 to 174 and 241): the clear on `ci-fix` and non-carried `rebase` return. First to drop if the file budget is hit.
- `src/references/decision-parking.md` § Decide round step 4: after `resolve`, `decision` or `park` the command publishes (state branch or tracked target branch), says what each status means and that a refusal never undoes the decision.

Acceptance: `bun run verify` has no V-VOCAB-01, V-CONTENTGATE-01 or V-INVOKE-01 finding; every script is invoked by source path (`bun scripts/<name>.ts`), never a `package.json` alias.

### T6. Rebuild and verify

`bun run build` (regenerates the committed target trees from `src/`; never hand-edit them), `bun run verify`, the affected tests of T1 to T4, then `git status --short` shows only the 12 planned paths plus regenerated trees.

Acceptance: build and verify exit 0; the diff of hand-edited paths equals the Critical Files list.

## Critical Files

| File | Change | Est. lines | Task |
|------|--------|-----------|------|
| `scripts/lib/campaign-status/types.ts` | `LastReview`, `QueueIssue.last_review` | +8 | T2 |
| `scripts/lib/pareto-order.ts` | `drainStep` fallback | +12 | T2 |
| `scripts/lib/pareto-order.test.ts` | red cases AC1 to AC3, AC5 | +60 | T1 |
| `scripts/lib/forge-sync.ts` | three `last_review` clears | +18 | T3 |
| `scripts/lib/forge-sync.test.ts` | six cases AC4 | +80 | T3 |
| `scripts/lib/campaign-status/decide-round.ts` | `publishDecideState` and defaults | +75 | T4 |
| `scripts/lib/campaign-status/decide-round.test.ts` | AC6 to AC9, real temp git repos | +95 | T4 |
| `scripts/campaign-record.ts` | `publish` param, output line | +25 | T4 |
| `src/references/queue-dag.md` | field row, drainStep precedence | +18 | T5 |
| `src/references/phase-review.md` | write instruction | +6 | T5 |
| `src/references/phase-loop.md` | clear instruction | +5 | T5 |
| `src/references/decision-parking.md` | publish step | +14 | T5 |

Generated trees (`.claude/`, `skills/`, `codex-*`, `.agents/build/` per `scripts/lib/build/targets.ts`) change only
through T6.

## Codebase Conventions

| Touchpoint | Convention | Source | Required by |
|------------|------------|--------|-------------|
| Injected collaborators in a CLI core | `runRecord(argv, now, hold, ownerGate, readInput)`: a default system implementation and a test fake as the next positional parameter | `scripts/campaign-record.ts:235-241` | V-INT-01..03 |
| State write | snapshot, `.tmp`, `validateStateWrite`, rename via `installStateFile`; decisions files already go through it | `scripts/lib/campaign-status/record.ts:138-148`, `pending-decisions.ts:211-227` | V-INT-02 |
| State-branch push | `pushState` commits plumbing-only on the remote tip and never touches the working tree; reuse, never reimplement | `scripts/lib/state-branch.ts:68-92` | V-INT-02 |
| Tracked-state freshness | `checkStateWrite`, `detectStateKind` | `scripts/lib/repo-state-kind.ts:22-77` | V-INT-02 |
| State store resolution | `resolveStateStore(campaignDir, env)` | `scripts/lib/campaign-status/keep-awake.ts:59-70` | V-INT-02 |
| Forge-derived cache vs orchestrator state | `pr_facts` is forge truth and rewritten every sync; orchestrator-owned verdicts live in their own field | `scripts/lib/forge-sync.ts:213-221,333-336`; `scripts/lib/campaign-status/types.ts:218-224` | V-INT-01, V-SOLID-01 |
| Verdict precedence | an external `ai-review:*` label verdict wins (ADR-026, R-004) | `scripts/lib/pareto-order.ts:56`; `documentation/decisions/ADR-026-actionman-workclaude-merge-ready-gate.md` | V-INT-01 |
| Test helpers | `openPr`, `facts`, `worker`, `held` (`pareto-order.test.ts:80-85`); `issue`, `pr`, `sync` (`forge-sync.test.ts:10-28`); no new helper file | the named files | V-INT-04 |
| CLI flags | `parseFlags` from `scripts/lib/argv-flags.ts`; `campaign-record.ts` keeps its own `Flags` type and adds no new flag here | `scripts/lib/argv-flags.ts:15`; `campaign-record.ts:79-109` | V-INT-01 |
| Playbook script invocation | source path only, `bun scripts/<name>.ts` | ADR-056, V-INVOKE-01 | V-INT-01 |
| Do not add a fifth `UsageError` | new errors in this plan are plain `Error` as in `campaign-record.ts` | discovery.md caution | V-INT-04 |

## Dependency Blast-Radius

| Changed File | Downstream Consumers | Blast Radius |
|--------------|----------------------|--------------|
| `scripts/lib/pareto-order.ts` (`drainStep`) | `heldOf`, `isCandidate`, `orderIssues`/`orderReady`, `planWave`, `checkBatch` (same file); `scripts/lib/campaign-status/roadmap-row.ts:43`; `scripts/lib/roadmap/render.ts:51,99`; `scripts/wave-plan.ts` and `scripts/lib/wave-plan.ts` through `planWave`/`checkBatch` | MEDIUM (behavioural only when `last_review` is present; absent field is identical) |
| `scripts/lib/campaign-status/types.ts` (`QueueIssue`) | every importer of `QueueIssue`; additive optional field | LOW |
| `scripts/lib/forge-sync.ts` (`syncQueue`) | `scripts/forge-sync.ts` entrypoint, `forge-sync.md` playbook, M1's adopted-entry change in the same function | MEDIUM |
| `scripts/campaign-record.ts` and `decide-round.ts` | `/blackhole decide` playbook, every `park`/`resolve`/`decision` caller, `pending-decisions.test.ts`, `record.test.ts`, `route-artifacts.test.ts`, `owner-gate.test.ts` (all call `runRecord`) | MEDIUM |

**Overall blast radius**: MEDIUM

## Blast Radius

| Surface | Outside the diff | Why it matters |
|---------|------------------|----------------|
| Callers | `scripts/wave-plan.ts:165`, `scripts/lib/wave-plan.ts` (`checkProposal`, `buildReceipt`) | they call `planWave`/`checkBatch`, which now may return `fix-round`; `STEP_ROLES` (`scripts/lib/wave-receipt.ts:24`) already binds `fix-round` to `implementer` |
| Consumers | `scripts/validate-worker-json.ts:196-205`, `scripts/lib/state-write-guard.ts:231-250` | accept a fix-round `implementer` once the receipt holds the unit; no change needed |
| Config | none (no new key, no `config-template.md` row, V-CONFIG-02 not triggered) | publishing reuses `target_branch` and `state_store` |
| Data | `.blackhole/queue.json` entries gain optional `last_review`; `origin/<target_branch>` and `blackhole/state` receive state commits | additive field; the two decision files only |
| CI | `bun run verify`: `vocabulary.check.ts` (V-VOCAB-01), `content-gates.check.ts`, `schema.check.ts`, `queue-coherence.check.ts` | prose size ceilings and the `phase`/`status:` line scan apply to the edited references |

**Safety fact** (required): the `last_review` name is unused anywhere in the code and playbooks today, so adding it
cannot collide with an existing reader, and `drainStep` has exactly the callers listed above. Proven by
`rg -n "last_review|lastReview" src scripts` returning no match outside `documentation/` (the earlier repo-wide
search returned only `documentation/plans/plan-docs-lifecycle-contract-version-drift-unmanaged-blackhole-side.md`
and `documentation/decisions/ADR-073-mercure-compatibility-watermark-ships-in-the-plugin.md`, an unrelated
frontmatter use) and `rg -n "drainStep\(" scripts --glob '!*.test.ts'` returning only `pareto-order.ts`
(lines 47, 79, 88, 133, 225, 311, 313), `roadmap-row.ts:43`, `roadmap/render.ts:51,99`. T6 re-runs both commands
and quotes the output in the PR body's `## Blast-Radius Evidence` as `executed: <command> -> <result>`.

## Edge Cases & Boundary Conditions

| Boundary Type | Scenario | Acceptance Criterion |
|---------------|----------|---------------------|
| Precedence | `ai-review:LGTM` label with campaign `changes_requested` (an ActionMan repo where the bot posted first) | the label wins by AC2; documented in `queue-dag.md` as the strict reading of the issue's third criterion |
| Missing SHA | `last_review.head_sha` absent or `headRefOid` undefined (off-window landing, minimal fixtures) | kept, never cleared by guesswork (AC4 case 2) |
| Approved then docs commit | `promote-artifact` pushes `documentation/reviews/review-*.md` after LGTM | `approved` survives the moved head, so no `promote-artifact` to `review` loop (AC4 case 6) |
| Rethink | round limit reached | `held('owner')`, never routed back to implement (`review-core.md:105`) |
| Publish: behind | origin has new state commits on the target branch | `refused`, reason names `git pull --rebase`, decision stays written |
| Publish: wrong branch | main clone HEAD is a feature branch | `refused`, nothing pushed to the target branch |
| Publish: no remote or no git | temp dirs, CI containers | `none`, no output change for existing tests |

## Risk Assessment

| Risk | Severity | Mitigation |
|------|----------|------------|
| `forge-sync.ts` overlaps M1 (#2175: adopted entries kept across passes, same `syncQueue` loop); V-STACK-02 refuses an overlap with an open PR | HIGH | before T3: `git fetch origin` then check M1 is merged (`git log origin/main --oneline -- scripts/lib/forge-sync.ts`); cut from `main` after it, or rebase; the planned hunks are three one-line clears, kept apart from M1's lines |
| Direct state commits to the target branch from a decide round | HIGH | only the two decision files, fast-forward only, refuse when behind or off-branch, owner-visible output line; branch-store runs never touch the target branch |
| File budget at 12 of 12 | MEDIUM | reserve rule in Sizing; no new files |
| Orchestrator forgets to write or clear `last_review` (prose-driven, no CLI) | MEDIUM | fails loud: `wave-plan.ts check` plans `review` and the receipt guard refuses a fix-round stamp; `head_sha` auto-clear covers the non-approved stale case; a `record-review.ts` wrapper stays out of scope (V-YAGNI-01) |
| `queue-dag.md` or `phase-loop.md` over a content-gate section ceiling | LOW | `bun run verify` in T6 |

## Stop Conditions

> On encountering any condition below, halt and return a structured `halted` result rather than improvising.

1. **Scope drift**: if implementation needs a file outside Critical Files (a 13th file), halt, drop the T5 `phase-loop.md` edit first, and only if that is not enough return `failed` so the checkpoint splits the work.
2. **M1 conflict**: if `scripts/lib/forge-sync.ts` or `src/references/forge-sync.md` conflicts with a merged or open M1 change in the same lines, halt instead of resolving by guess.
3. **Concept approval stale**: if `route-artifacts.ts` reports #2090's `route.body_hash` no longer matches `bb15fff7643e1e0b2bd09391947a730fb5658509d3d6fe088b1c32114f55a8fd` (V-AUTO-03), halt; do not re-derive the design.
4. **Test regression**: if a previously green test outside T1 to T4 turns red and the cause is outside this plan, halt and report.
5. **Remote write**: never run a real `git push` to the repository's own `origin` during tests; T4 tests use a temp bare repository only.

## Execution Strategy

**Pattern**: Sequential, one implementer (shared review surface, 12 files, one PR). T1 to T4 are each red-then-green; T5 and T6 follow. Tasks T1/T3/T4 touch disjoint files and may be written in any order, but the single worker keeps one verification stream.

| Agent | Task(s) | Model | Delegation Contract |
|-------|---------|-------|---------------------|
| implementer | T1 to T6 | sonnet | **Objective**: land #2165, #2090 and the closure of #2117 in one PR within 12 files and about 430 lines. **Output format**: commits per task (Conventional Commits, no AI attribution), a PR body with `Closes #2165`, `Closes #2117`, `Closes #2090` and `## Blast-Radius Evidence`. **Scope**: exactly the Critical Files table; never generated trees by hand. **Tool guidance**: `bun test <file>` per task, `bun run build`, `bun run verify`; read-only grep for the Blast Radius commands. **Stop condition**: T6 acceptance met, or any Stop Condition above fires. |

**Parallelization**: none; ordering T1, T2, T3, T4, T5, T6. Only one issue-wave worker holds the milestone at a time (initiative sequential loop).

## Sprint Contract

### Machine-verifiable
- [ ] `bun test scripts/lib/pareto-order.test.ts scripts/lib/forge-sync.test.ts scripts/lib/campaign-status/decide-round.test.ts` -> all pass, including the new AC1 to AC9 cases
- [ ] `bun test scripts/lib/campaign-status/record.test.ts scripts/lib/campaign-status/pending-decisions.test.ts scripts/route-artifacts.test.ts scripts/lib/campaign-status/owner-gate.test.ts` -> pass, output unchanged
- [ ] `bun run build` -> exits 0
- [ ] `bun run verify` -> exits 0 (V-VOCAB-01, V-CONTENTGATE-01, V-INVOKE-01 clean)
- [ ] `git diff --name-only origin/main` minus generated trees equals the 12 Critical Files
- [ ] [NEEDS CLARIFICATION: the bodies of #2165 and #2117 could not be read in this stage (no forge CLI in the planner's tool scope), so AC6 to AC9 are derived from titles, queue entries and the 2026-12-10 split decision; the implementer reads `gh issue view 2165 2117` first and maps each stated criterion to a test, adding to T4 only if it fits the budget.]

### Human-verifiable
- [ ] The PR body names the three closes, quotes the two Blast Radius commands, and states the publish routing (state branch vs target branch vs none) so the owner can veto direct state commits.
- [ ] `queue-dag.md` states the label-wins precedence in one sentence the owner can accept or change.

## Plan Quality Gate

| Check | Result |
|-------|--------|
| 1 Measurable criteria per task (blocking) | Pass: AC1 to AC9 each name a test; one criterion marker recorded above |
| 2 Task ordering, tests first | Pass: T1, T3, T4 start with red tests |
| 3 Touch-paths exact | Pass: 12 paths, no globs |
| 4 Risk assessment | Pass: 2 HIGH items, Stop Conditions emitted |
| 5 Blast radius | Pass: Dependency Blast-Radius and Blast Radius sections with executed commands |
| 6 Edge cases | Pass |
| 7 Sizing | Pass: 12 files, about 430 lines, 3 issues, 2 domains, 9 criteria |
| 8 Codebase Conventions (blocking) | Pass: populated |
