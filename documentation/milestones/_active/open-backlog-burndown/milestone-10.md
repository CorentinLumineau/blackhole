---
type: plan
summary: "M10 of open-backlog-burndown: a just-in-time milestone claim (re-check open, lane label, open PR, remote branch; label in-progress:initiative; log each drop), a design step that never changes a started milestone, and a read-only list of existing plans and staged artifacts to reuse (part of #2173); the phase-plan and orchestrator-dispatch prose rows cut to a follow-up so the raw diff fits the budgets"
status: current
review_trigger: "on milestone completion"
created: 2026-12-11
last_updated: 2026-12-11
plan_base_commit: 068400733e978dfe03b87e04e20057710da24ec0
related:
  - documentation/milestones/_active/open-backlog-burndown/README.md
  - documentation/milestones/_active/open-backlog-burndown/discovery.md
---

# M10: Just-in-time claim, re-clustering, plan reuse

Milestone M10 of initiative `open-backlog-burndown`. Track: Standard. Base: `M9`
(`initiative/open-backlog-burndown-m9`, PR #2198, head `06840073`), itself stacked on M8 (PR #2195) and
M7 (PR #2192). Issues: #2173 (kept), dropped: none.
After M9 squash-merges, rebase with
`git rebase --onto origin/main initiative/open-backlog-burndown-m9 initiative/open-backlog-burndown-m10`.

This PR is `Part of #2173`, never `Closes`: the milestone definition lists `closes: [2173]`, but the two prose
files it names (`phase-plan.md`, `orchestrator-dispatch.md`) cannot fit the budget (see `scopeCut`). The
closing slice is the docs follow-up (#2197 holds the M9 prose; the checkpoint adds these two files to it or
files a sibling) which carries `Closes #2173`. Same pattern as M8 (`Part of #2172`, follow-up #2194).

`plan_base_commit` is the recorded M9 head (`headSha` in the initiative checkpoint); the planner had no shell
to run `git rev-parse`. The implement stage re-checks drift against `initiative/open-backlog-burndown-m9` (or
`origin/main` once M9 merged) before it edits, and verifies the M9 files it builds on exist
(`scripts/lib/initiative-design.ts`, `scripts/initiative-design.ts`).

## Objective

Three things, all code, no prose:

1. **Just-in-time claim.** `scripts/initiative-claim.ts --initiative <id> --milestone <id>` re-checks each
   listed issue of one milestone at the moment its plan starts (open, no other lane's `in-progress:*` label,
   no open linking PR, no remote branch naming the issue) and labels the survivors `in-progress:initiative`
   (lane `initiative`, through `ForgeAdapter.claim`). A failing issue is dropped from the milestone and the
   drop is logged in the milestone's `dropped` array (`{issue, reason, at}`); `issues` is never edited. The
   design step never claims or labels anything.
2. **Re-clustering never changes a started milestone.** `designInitiative` takes an optional list of the
   target initiative's milestones; a milestone that is not `pending`, or whose issues already carry its
   `milestone_id`, is started: its issues are never proposed again and new milestone ids continue after the
   highest existing one.
3. **Plan reuse.** The claim output lists, per claimed issue, the existing `plans/issue-N.md`,
   `plans/issue-N-design.md` and `staged/N/manifest.json` of the campaign dir, so the milestone planner
   reads them instead of re-deriving.

The release half (`--release`, removing the label when the milestone PR opens, README § Execution model)
ships here too, because a claim with no release is a partial feature.

### Issue source

The planner had no shell and could not run `gh issue view 2173`; `.blackhole/plans/issue-2173*.md` and
`.blackhole/staged/2173/` do not exist in the main checkout, so there is no earlier plan to reuse. The
criteria below come from the M10 milestone definition, the M9 plan, ADR-085 and `discovery.md`. The implement
stage reads the #2173 body first and adds a test for any criterion this table lacks (budget: 12 criteria, so
it swaps rather than adds).

### Design decisions (the contract this PR fixes)

1. **Lane, not a new label mechanism.** The claim is `ForgeAdapter.claim(issue, 'initiative', user)`: the
   label `laneLabel('initiative')` = `in-progress:initiative` plus the assignee, the 24-hour lease, the
   closed/foreign-label/open-PR checks and the rollback race rule of `claimIssue`
   (`scripts/lib/forge-adapter/claim.ts`). Verdicts map: `CLAIMED`, `ALREADY-OWN`, `RECLAIMED` mean claimed;
   `HELD` means drop `claimed-elsewhere`; `CLOSED` means drop `closed`. No second label writer
   (`claim-labels.ts` is the contract-label path and is not used).
2. **Remote branch probe.** `claimIssue` cannot see a branch with no PR, so the module adds one check before
   any forge write: a remote head whose name carries the issue as a whole number token
   (`branchNamesIssue`, `scripts/lib/claim-release.ts`) drops the issue `claimed-elsewhere`. Heads starting
   with `initiative/<initiative id>-` are the initiative's own branches and are ignored (otherwise
   `initiative/x-m10` would match issue #10). The probe is a dependency (`remoteBranches(): Promise<string[]>`);
   the CLI default runs `git ls-remote --heads origin`; a non-zero exit throws, so an unverifiable branch
   check labels nothing (fail loud, never a silent pass).
3. **Local checks first, forge second, in listed order.** For each listed issue not already in `dropped`: absent
   from the queue is `unsynced` (not claimed, not dropped, as in `milestoneUnits`); `DONE_STATUSES` is `closed`;
   an entry naming another initiative or milestone is `moved`; a branch match is `claimed-elsewhere`; else the
   forge claim. Sequential calls, never parallel.
4. **Eligibility.** The milestone must be eligible exactly as `milestoneUnits` defines it: initiative `active`,
   milestone `pending` or `in-flight`, every `depends_on` milestone `merged`. Otherwise the function throws
   and nothing is labelled. Re-running on an `in-flight` milestone is the idempotent resume path
   (`ALREADY-OWN`, recorded drops skipped).
5. **Queue result (pure `applyClaim`).** Claimed entries gain `initiative` and `milestone_id`; the milestone
   becomes `in-flight`; drops go through `applyMilestoneDrops` (`wave-group.ts`, which dedups and closes a
   milestone whose listed issues have all left). The CLI writes through `installStateFile` with
   `entityKey: 'issues'` (the write guard validates the section); a refusal exits 1.
6. **Started milestone.** `isStarted(m, issues)` is `m.status !== 'pending'` or any member entry with
   `milestone_id === m.id`. `designInitiative(issues, sizing, existing?)`: a `ready` entry without
   `initiative` that a started milestone still lists (not in its `dropped`) is excluded
   `started-milestone`; new ids are `M{max + 1}` and up; with `existing` omitted the output is identical to
   M9's. The started milestones are never copied into the output and the input is never mutated.
7. **Plan reuse.** `reusableArtifacts(campaignDir, issue)` returns the absolute paths of
   `plans/issue-N.md`, `plans/issue-N-design.md` and `staged/N/manifest.json` that exist, in that order;
   absent files are omitted. Read-only (`fs.existsSync`).
8. **Release.** `--release` calls `ForgeAdapter.release(issue, 'initiative')` for every queue entry whose
   `milestone_id` is the milestone and writes nothing to the queue (the `initiative` and `milestone_id`
   fields stay: they record membership until the milestone is `merged`).
9. **Output.** One JSON line `{initiative, milestone, claimed: number[], dropped: [{issue, reason}],
   unsynced: number[], reuse: {"<N>": string[]}}`; release prints `{initiative, milestone, released: [...]}`.
   Exit 0 on every verdict, 2 on a usage error, 1 on an ineligible milestone, a forge or `ls-remote` failure
   or a refused queue write.

## Acceptance criteria to tests

Tests first: each row is a failing test before its code exists. "Fake deps" means the injected
`{claim, remoteBranches}` pair the CLI test also uses; no forge is called by any test.

| AC | Criterion | Test |
|----|-----------|------|
| AC-1 | A listed issue the forge reports `CLOSED`, or a done queue entry, is dropped `closed` and never labelled | `initiative-claim.test.ts` `describe('re-check')`, two tests |
| AC-2 | A `HELD` verdict (another lane's `in-progress:*` label, or an open linking PR, both come back as `HELD` from `claimIssue`) is dropped `claimed-elsewhere`; an entry naming another initiative is dropped `moved`; neither is labelled | three tests; the `HELD` fake wraps real `claimIssue` over an in-memory `ClaimOps` so the label and open-PR rules run |
| AC-3 | A remote head naming the issue drops it `claimed-elsewhere` before any forge call (`claim` not called); `issue-123` does not match #12; `initiative/<id>-m10` is ignored; a throwing probe propagates and labels nothing | four tests (the failing input proves the check can fail) |
| AC-4 | A free issue is claimed with lane `initiative`, label `in-progress:initiative`, and appears in `claimed`; listed order is kept and calls are sequential | two tests |
| AC-5 | `applyClaim` tags claimed entries with `initiative` and `milestone_id`, sets the milestone `in-flight`, appends `{issue, reason, at}` to `dropped`, leaves `issues` unedited, mutates nothing, and the result passes `validateStateWrite` | three tests |
| AC-6 | Every listed issue dropped sets the milestone `closed` and labels nothing; a re-run skips an issue already in `dropped` with no forge call and repeats no drop; an issue absent from the queue is `unsynced` | three tests |
| AC-7 | An ineligible milestone (initiative not `active`, milestone `merged` or `closed`, an unmerged dependency, unknown id) throws and calls neither probe nor forge | four tests |
| AC-8 | The design step never claims: `initiative-design.ts` and `scripts/initiative-design.ts` import no `claim`, `forge-adapter` or `claim-release` module, and the M9 CLI test (queue byte-identical) stays green | one source-import test plus the existing M9 test |
| AC-9 | `designInitiative` with a started milestone never proposes its issues (`started-milestone`), numbers new ids after the highest existing id, leaves the `existing` argument deep-equal, and with `existing` omitted equals the M9 output (all M9 tests unchanged) | `initiative-design.test.ts` `describe('started milestones')`, four tests |
| AC-10 | `reusableArtifacts` returns the existing plan, design and staged manifest paths in order and omits absent ones; the claim output carries them under `reuse` per claimed issue | two tests in `initiative-claim.test.ts`, one in the CLI test |
| AC-11 | `--release` calls `release(issue, 'initiative')` for each entry of the milestone, tolerates `NOT-HELD`, and leaves `queue.json` byte-identical | `initiative-claim.test.ts` `describe('CLI')`, two tests |
| AC-12 | CLI: a missing or unknown flag, an unknown initiative or milestone id exits 2 (usage, via `UsageError`); an ineligible milestone, an `ls-remote` failure and a refused queue write exit 1 with `queue.json` untouched; success exits 0 with the JSON line | `Bun.spawnSync` plus the `runInitiativeClaim(argv, {adapter, remoteBranches})` seam like `runClaim`, five tests |

## Task Breakdown

- [ ] **T1 Tests first (red).** `scripts/lib/initiative-claim.test.ts` (AC-1 to AC-7, AC-10),
  `scripts/initiative-claim.test.ts` (AC-10 output, AC-11, AC-12), and the new `describe('started milestones')`
  plus the import-guard test in `scripts/lib/initiative-design.test.ts` (AC-8, AC-9). Fixture builders for
  queue entries, an `initiatives` section and an in-memory `ClaimOps`. Acceptance: red because the modules do
  not exist; every pre-existing test unchanged and green.
- [ ] **T2 Claim core.** `scripts/lib/initiative-claim.ts`: `claimMilestone(deps, args)` with the eligibility
  check, the local and branch checks, the forge claim and the verdict mapping. Reuse `claimIssue` via
  `adapter.claim`, `branchNamesIssue`, `DONE_STATUSES`, `MilestoneDropReason`, `laneLabel`. Acceptance: AC-1
  to AC-4, AC-7 green.
- [ ] **T3 Queue result and reuse.** `applyClaim` (over `applyMilestoneDrops`) and `reusableArtifacts`.
  Acceptance: AC-5, AC-6, AC-10 (lib half) green.
- [ ] **T4 Started milestones.** `scripts/lib/initiative-design.ts`: `isStarted`, the optional `existing`
  argument, the `started-milestone` exclusion, id continuation. Acceptance: AC-8, AC-9 green and the M9 suite
  unchanged.
- [ ] **T5 CLI.** `scripts/initiative-claim.ts`: flags `--initiative`, `--milestone`, `--campaign-dir`,
  `--user`, `--release`; `claimAdapter`, `loadClaimConfig`, `resolveCampaignDir`, `runClaimCli`,
  `UsageError` from `scripts/lib/claim-cli.ts`; the `git ls-remote --heads origin` default probe;
  `installStateFile` for the write. Acceptance: AC-10 (CLI), AC-11, AC-12 green.
- [ ] **T6 ADR-085 contract and verify.** Replace "claim timing is a later slice" in ADR-085 § Design step
  with a `### Claim timing` subsection (decisions 1 to 8 above, five to eight lines). Then
  `bun test scripts/lib/initiative-claim.test.ts scripts/initiative-claim.test.ts scripts/lib/initiative-design.test.ts scripts/initiative-design.test.ts scripts/claim.test.ts scripts/lib/forge-adapter/claim.test.ts scripts/lib/wave-group.test.ts`,
  `bun run verify`, `bun run scripts/generate-doc-index.ts --check`. No `bun run build`: no `src/` file
  changes. Acceptance: the Sprint Contract's machine-verifiable boxes.

## Critical Files

| File | Change | Why critical |
|------|--------|--------------|
| `scripts/lib/initiative-claim.ts` | new: `claimMilestone`, `applyClaim`, `reusableArtifacts` | The only code that labels issues for an initiative; a wrong verdict mapping steals or strands an issue (#1929, #1791 precedent) |
| `scripts/initiative-claim.ts` | new CLI | The one forge-writing and queue-writing entry point of the step |
| `scripts/lib/initiative-design.ts` | optional `existing` argument, `started-milestone` reason, id continuation | Backward compatible with M9; the rule that protects a started milestone |
| `scripts/lib/initiative-claim.test.ts`, `scripts/initiative-claim.test.ts`, `scripts/lib/initiative-design.test.ts` | tests | Prove each rule including the failing branch and closed inputs |
| `documentation/decisions/ADR-085-initiatives-in-queue-state.md` | Claim timing subsection | Interim contract until the prose follow-up |

Read, not changed: `scripts/lib/forge-adapter/claim.ts` (`claimIssue`), `scripts/lib/claim-release.ts`
(`branchNamesIssue`), `scripts/lib/claim-cli.ts`, `scripts/lib/lane.ts` (`laneLabel`),
`scripts/lib/wave-group.ts` (`applyMilestoneDrops`, `MilestoneDropReason`), `scripts/lib/state-write-guard.ts`
(`installStateFile`, `validateStateWrite`), `scripts/claim.ts` (the pattern to follow, not edited).

## Touch-Paths

Raw diff equals this list: no `src/` file, so `bun run build` is not run and there are no mirrors.

- `scripts/lib/initiative-claim.ts`
- `scripts/lib/initiative-claim.test.ts`
- `scripts/initiative-claim.ts`
- `scripts/initiative-claim.test.ts`
- `scripts/lib/initiative-design.ts`
- `scripts/lib/initiative-design.test.ts`
- `documentation/decisions/ADR-085-initiatives-in-queue-state.md`

`scripts/claim.ts` is in the milestone scope but stays untouched: the milestone claim is a sibling CLI
(`initiative-claim.ts`) that reuses the same adapter flow, so the single-issue lane claim keeps its contract
and its 74-line file.

## Size estimate (binding budgets: 12 files, 600 lines, 5 issues, 3 domains)

| Budget | Limit | Estimate | Basis |
|--------|-------|----------|-------|
| Files, raw diff | 12 | 7 | Touch-Paths list; 0 mirrors |
| Files, plan measure | 12 | 7 | same list |
| Changed lines, raw diff | 600 | about 540 | initiative-claim.ts 115, its test 170, CLI 90, CLI test 65, design edit 30, design test 50, ADR 20 |
| Issues | 5 | 1 | #2173 |
| Domains | 3 | 1 | `scripts` (`documentation/` is no domain) |
| Criteria | 12 | 12 | AC-1 to AC-12 |
| Plan tasks | 12 | 6 | T1 to T6 |

The line estimate is within 10 percent of the cap. If the diff reaches 600 first, cut in this order, each
reported in the PR body: the `--release` mode (AC-11, the README names it but nothing else depends on it),
then the `reuse` field (AC-10).

`scopeCut`: `src/references/phase-plan.md` (the milestone plan consumes `reuse` and the existing plans and
staged artifacts) and `src/references/orchestrator-dispatch.md` (the just-in-time claim step, the
`in-progress:initiative` label and the release at PR open, beside the lane-claim section). Cause: each
`src/references/` edit regenerates 9 committed mirror copies (`.agents/build`, `.claude`, `.cursor`,
`codex-skills`, `plugins/*`, `references`, `skills`), so one such file plus the 7 code and doc files is 17
files and both are 27. Follow-up: one docs-only PR per `src/` file (each 10 files, a few lines), batched with
the M9 prose already filed as #2197; the last of them carries `Closes #2173`. This PR is `Part of #2173`.

## Codebase Conventions

| Touchpoint | Convention | Source |
|------------|------------|--------|
| Claim flow | One claim and release flow behind every backend; call `adapter.claim(issue, lane, user)`, never write labels directly or fork `claimIssue` | `scripts/lib/forge-adapter/claim.ts:36-76` |
| Lane label | `laneLabel(lane)` = `in-progress:<lane>`; the lane name matches `LANE_NAME` | `scripts/lib/lane.ts:7,14` |
| Branch match | `branchNamesIssue` (whole number token), never a second regex | `scripts/lib/claim-release.ts:14` |
| Claim CLI shell | `runClaimCli`, `resolveCampaignDir`, `loadClaimConfig`, `claimAdapter`, the shared `UsageError`; no fifth `UsageError` | `scripts/lib/claim-cli.ts:11-46`, `discovery.md` Caution |
| CLI seam | An exported `run*(argv, opts)` taking an injected adapter, tested without a forge | `scripts/claim.ts:29`, `scripts/claim.test.ts:16-25` |
| Flags | `parseFlags` / `unknownFlagKeys`; a flag given without a value is a usage error | `scripts/claim.ts:30-37` |
| Drop log | `applyMilestoneDrops` and `MilestoneDropReason`; `issues` never edited; repeats skipped | `scripts/lib/wave-group.ts:64,111` |
| Queue write | snapshot, `.tmp`, `validateStateWrite`, rename through `installStateFile` with `entityKey: 'issues'`; refusal exits 1 | `scripts/wave-plan.ts:162-173`, `src/references/blackhole-state.md` § Write protocol |
| Single writer | The orchestrator alone writes `queue.json`; the CLI is what the orchestrator runs, never a worker | `src/references/blackhole-state.md` § Single-writer invariant |
| Done test | `DONE_STATUSES`, never a restated list | `scripts/lib/campaign-status/queue.ts` |
| Initiative types | `Initiative`, `InitiativeMilestone`, `INITIATIVE_STATUSES` imported, not redeclared | `scripts/lib/campaign-status/types.ts:87-103` |
| Pure design module | `scripts/lib/initiative-design.ts` stays free of I/O and forge imports (AC-8) | `scripts/lib/initiative-design.ts:9-11` |
| Naming | `milestone` is the forge title, `milestone_plan_id` the epic plan, `milestone_id` the initiative milestone | ADR-085 decision 5 |
| Playbook invocation | Prose invokes scripts by source path; this PR writes no prose, the follow-up must use `bun run scripts/initiative-claim.ts` (V-INVOKE-01) | `blackhole-vcodes.md` V-INVOKE-01 |
| Build outputs | Edit `src/` only and run `bun run build`; this PR edits no `src/` file | `blackhole-protocol.md` |

## Dependency Blast-Radius

| Changed File | Downstream Consumers | Blast Radius |
|--------------|----------------------|-------------|
| `scripts/lib/initiative-design.ts` (edit) | `scripts/initiative-design.ts` (passes no third argument), its two M9 tests | LOW: the new argument is optional and the M9 output is unchanged without it |
| `scripts/lib/initiative-claim.ts`, `scripts/initiative-claim.ts` (new) | their tests; the follow-up prose | LOW: no existing consumer |
| ADR-085 | `adr-status.check.ts`, `doc-health.check.ts`, `generate-doc-index.ts` | LOW |

Fewer than 3 existing consumers change, so no consumer-impact estimate beyond the table. `claim.ts`,
`claim-release.ts`, `claim-cli.ts`, `lane.ts`, `wave-group.ts` and `state-write-guard.ts` are imported
read-only, so wave planning, review, merge and the status page are untouched. **Overall blast radius**: LOW.

## Blast Radius

| Surface | Outside the diff | Why it matters |
|---------|------------------|----------------|
| Callers | none yet; the orchestrator prose that runs the claim is in the follow-up | an unreferenced script is inert, not a regression |
| Consumers | `wave-plan.ts plan --record-milestones` and `campaign-status.ts --json` read the same `initiatives` section and `dropped` array this PR appends to | the drop shape `{issue, reason, at}` must equal M8's, so both readers keep working |
| Config | none: no new config key (V-CONFIG-02 not triggered); the lane name `initiative` is a constant, the lease the fixed 24 hours | |
| Data | the live `queue.json` (143 forge `milestone` entries): written only by an explicit claim, never by design | a claim on a copy must leave every other entry byte-identical |
| Forge | `in-progress:initiative` label and assignee on the claimed issues | a label on an issue another lane holds is the failure to avoid (AC-2, AC-3) |
| CI | `bun run verify` (doc-health, adr checks, V-INVOKE-01 playbook check), the `bun test` suite | green on the stacked branch |

**Safety fact** (required), quoted in the PR body under `## Blast-Radius Evidence`:

1. `executed: bun test scripts/lib/initiative-claim.test.ts scripts/initiative-claim.test.ts scripts/lib/initiative-design.test.ts scripts/initiative-design.test.ts scripts/lib/wave-group.test.ts scripts/claim.test.ts`: new suites green, M9, M8 and lane-claim suites unchanged and green.
2. `executed: bun run scripts/initiative-design.ts --campaign-dir <copy of live .blackhole>` before and after the change on the same copy: identical JSON proposal when the copy has no `initiatives` section, and `sha256sum queue.json` unchanged (design stays read-only).
3. `executed: bun run verify`: green with no generated-tree drift.

No live forge claim is run in the PR: the claim is proven against fake deps and a real `claimIssue` over an
in-memory `ClaimOps`, and the first live use is the owner's next `plan` stage of an initiative.

## Risk Assessment

| Risk | Severity | Mitigation |
|------|----------|------------|
| The claim check is vacuous: the branch or lane re-check always passes, so an issue another lane holds is labelled (V-UNFALSIFIABLE-01; #1929, #1791 precedent) | HIGH | AC-2 and AC-3 each run a failing input (a foreign label, an open PR through the real `claimIssue`, a matching branch, a throwing probe) and require the drop; the branch probe throws instead of returning an empty list on failure |
| The label is written but the queue write is refused, leaving a labelled issue the queue does not know | MEDIUM | the claim is idempotent (`ALREADY-OWN`, recorded drops skipped), so a re-run completes it; the CLI prints the claimed list before exiting 1 |
| Re-clustering still re-proposes a started milestone's issue (a pending milestone whose claim crashed) | MEDIUM | `isStarted` also counts a member entry with `milestone_id`; AC-9 covers both start signals |
| `initiative/<id>-mN` branches match a small issue number | MEDIUM | the own-branch prefix is ignored (AC-3); other branch names fall back to `branchNamesIssue` |
| Docs rows absent until the follow-up (V-DOCSYNC-01 flag) | MEDIUM | declared in `scopeCut`; ADR-085 § Claim timing is the interim contract; follow-up filed at the checkpoint |
| M9 files absent or renamed on the base (not rebased) | MEDIUM | Stop Condition 2 |
| Size over 600 lines | LOW | estimate 540; cut order stated; Stop Condition 3 |
| `ls-remote` slow or rate limited on a large remote | LOW | one call per claim, `--heads` only |

## Stop Conditions

The executor halts and reports instead of pushing on when:

1. An AC-2 or AC-3 failing input does not produce its drop: fix `claimMilestone`, never weaken the test or
   catch the probe error into an empty list.
2. `scripts/lib/initiative-design.ts`, `scripts/initiative-design.ts`, the M7 `Initiative` types or the M8
   `applyMilestoneDrops` are absent on the base: stop and rebase on `initiative/open-backlog-burndown-m9`; do
   not redeclare them.
3. `git diff --stat` shows a `src/` file or a generated tree, more than 12 files, or more than 600 changed
   lines: apply the cut order above, never override the cap.
4. A criterion needs an edit outside the Touch-Paths (for example a new `ForgeAdapter` method for branches, or
   an edit to `claim.ts`): halt and file an issue.

## Execution Strategy

**Pattern**: Sequential, one implementer, one PR on `initiative/open-backlog-burndown-m10` stacked on M9.
Tests before code. No parallel agents: every task shares the `MilestoneClaim` result type.

| Agent | Task(s) | Model | Delegation Contract |
|-------|---------|-------|---------------------|
| implementer | T1, T2, T3, T4 | sonnet | **Objective**: tests first, then claim core, queue result, reuse list and the started-milestone rule. **Output format**: commits plus quoted red then green `bun test` output. **Scope**: the two `scripts/lib/initiative-*` source files and their tests only. **Tool guidance**: `bun test <file>`; read-only use of `claimIssue`, `branchNamesIssue`, `applyMilestoneDrops`. **Stop condition**: AC-1 to AC-10 (lib half) green. |
| implementer | T5, T6 | sonnet | **Objective**: the CLI, its test and the ADR-085 subsection. **Output format**: commits; PR with `Part of #2173`, `## Proof`, `## Blast-Radius Evidence`, the AC table, the two cut `src/references/` rows. **Scope**: `scripts/initiative-claim*.ts`, the ADR file. **Tool guidance**: `bun run verify`, `bun run scripts/generate-doc-index.ts --check`. **Stop condition**: every Sprint Contract box checked. |
| reviewer | review | sonnet | **Objective**: review the diff against AC-1 to AC-12 and the Stop Conditions. **Output format**: `ai-review` verdict. **Scope**: read-only. **Tool guidance**: none. **Stop condition**: verdict recorded. |

**Parallelization**: none. Commits: Conventional Commits
(`feat(initiative): claim a milestone's issues just in time`). No AI attribution lines. PR body says
`Part of #2173`.

## Sprint Contract

### Machine-verifiable
- [ ] `bun test scripts/lib/initiative-claim.test.ts scripts/initiative-claim.test.ts scripts/lib/initiative-design.test.ts scripts/initiative-design.test.ts scripts/lib/wave-group.test.ts scripts/claim.test.ts` passes, pre-existing tests unchanged.
- [ ] `bun run verify` exits 0; `bun run scripts/generate-doc-index.ts --check` exits 0.
- [ ] Safety fact 2: the design proposal and `queue.json` hash are unchanged by a design run on a copy of the live campaign dir.
- [ ] `git diff --stat <base>...HEAD` lists only the Touch-Paths, at most 600 changed lines, no `src/` file, no generated tree.
- [ ] `git diff <base>...HEAD | grep -c '^+.*TODO'` prints 0.
- [ ] `bun run scripts/initiative-claim.ts --initiative x --milestone M1 --campaign-dir <fixture>` with the fixture's fake adapter path prints `claimed`, `dropped`, `unsynced` and `reuse`, and a second run changes nothing.
- [ ] `grep -nE "claim|forge-adapter" scripts/lib/initiative-design.ts scripts/initiative-design.ts` prints no import line.

### Human-verifiable
- [ ] PR body says `Part of #2173`, quotes the Blast-Radius Evidence and names the two cut `src/references/` rows and the follow-up that closes #2173.
- [ ] ADR-085 § Claim timing matches the lane, the branch rule, the eligibility rule and the exit codes in `initiative-claim.ts`.

Out of scope, owned elsewhere: the `phase-plan.md` and `orchestrator-dispatch.md` prose and the phase-handle,
epic-orchestration and clarify-gates rows (docs follow-ups); recording a design proposal into `queue.json`
(the orchestrator's step, not this PR's); the pilot comparison reader (M11); per-initiative budget keys and
any change to `pr_sizing.mode` (owner decision after the pilot).

## Quality Gate (plan-quality-checklist)

| Check | Result |
|-------|--------|
| 1 Measurable acceptance criteria per task (blocking) | pass: AC-1 to AC-12 mapped to tests; each task states acceptance |
| 2 Touch-paths within budget | pass: 7 files, about 540 lines, 1 domain, 6 tasks, 12 criteria |
| 3 Tests before code | pass: T1 precedes T2 to T6 |
| 4 Risks with mitigations | pass: one HIGH, Stop Conditions emitted |
| 5 Blast radius with executed proof | pass: three executed facts named |
| 6 Dependencies and order | pass: depends on M9 (stacked; M7 types, M8 `applyMilestoneDrops`) |
| 7 Reuse before new code | pass: `claimIssue` via `adapter.claim`, `branchNamesIssue`, `applyMilestoneDrops`, `claim-cli.ts` shell, `installStateFile`, `DONE_STATUSES` reused; no label writer or `UsageError` added |
| 8 Codebase Conventions populated (blocking) | pass: table above |

Open items, not markers: the #2173 body was not readable by the planner (no shell), so the implement stage
reconciles it with AC-1 to AC-12 first; and the file was written with a single Write call because the planner
has no `mv`, so `bun run scripts/generate-doc-index.ts --write` is left to the checkpoint step.
