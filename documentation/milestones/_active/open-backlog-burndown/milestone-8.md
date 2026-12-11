---
type: plan
summary: "M8 of open-backlog-burndown: wave-plan plans an initiative milestone as one unit judged on the R5 and R6 budgets, a closed, claimed or moved issue leaves its milestone without failing the initiative and is recorded on it, and campaign-status --json reports initiatives and per-milestone state (part of #2172); queue-dag.md and blackhole-state.md rows cut to a follow-up so the raw diff fits the budgets"
status: current
review_trigger: "on milestone completion"
created: 2026-12-11
last_updated: 2026-12-11
plan_base_commit: 4d33128e523995d960653cfc8e43456a94cfccbd
related:
  - documentation/milestones/_active/open-backlog-burndown/README.md
  - documentation/milestones/_active/open-backlog-burndown/discovery.md
---

# M8: wave-plan plans a milestone as one unit; status reports it

Milestone M8 of initiative `open-backlog-burndown`. Track: Standard. Base: `M7`
(`initiative/open-backlog-burndown-m7`, PR #2192, head `4d33128e`). Issues: #2172 (kept), dropped: none.
Branch `initiative/open-backlog-burndown-m8` is stacked on M7: it needs the `initiatives` section, the
`initiative` / `milestone_id` entry fields and `INITIATIVE_STATUSES` / `MILESTONE_STATUSES` that M7 adds.
After M7 squash-merges, rebase with
`git rebase --onto origin/main initiative/open-backlog-burndown-m7 initiative/open-backlog-burndown-m8`.

This PR is `Part of #2172`, not `Closes`: the milestone definition says `closes: [2172]`, but the
`src/references/queue-dag.md` and `blackhole-state.md` rows (carried over from M7's cut) cannot ride in
this PR without regenerating about 10 committed mirror copies per `src/` file (see `scopeCut`). The code
and the interim schema SSOT (ADR-085 § Contract) land here; the doc rows land in a one-file follow-up that
closes #2172.

`plan_base_commit` is the recorded M7 head (`headSha` in the initiative checkpoint); the planner had no
shell to run `git rev-parse`. The implement stage re-checks drift against `initiative/open-backlog-burndown-m7`
(or `origin/main` once M7 merged) before it edits.

## Objective

`wave-plan.ts` plans an initiative milestone as one unit: the milestone's open issues take one slot, keyed
by the lowest member like a `proposeGroups` group, whatever `pr_sizing.mode` is (the owner keeps `issue`
for everything else). The R5 (chain) and R6 (size) budgets are evaluated on the milestone, not on each
issue. An issue that is claimed elsewhere, closed or moved to another milestone leaves its milestone for
the wave without failing the initiative or the milestone, and the change is recorded on the milestone.
`campaign-status.ts --json` reports `initiatives` with per-milestone state. A queue without `initiatives`
plans and reports exactly as today.

### Issue source

The planner had no shell and could not run `gh issue view 2172`; `.blackhole/plans/issue-2172*.md` and
`.blackhole/staged/2172/` do not exist in either checkout, so there is no earlier plan to reuse. The
criteria below come from the M8 milestone definition, the owner direction in `discovery.md` and M7's plan.
The implement stage reads the #2172 body first and adds a test for any criterion this table lacks.

### Design decisions (the contract this PR fixes)

1. **Unit shape.** A milestone is eligible when its initiative is `active`, its status is `pending` or
   `in-flight`, and every `depends_on` milestone is `merged`. Its members are the listed issues whose
   queue entry is a wave candidate (not done, not held, not already `dropped`), whose
   `kind:step` and route chain equal the lead's. The lead is the lowest member number. The unit is a
   normal `WaveUnit` with `members`, so `buildReceipt`, `checkProposal` R6 (`leadOf`/`grouped` logic) and the
   write guard's group-member rule need no change. A milestone with one eligible member is a one-issue unit.
2. **Independent of `pr_sizing.mode`.** Milestone units form in `planWave` regardless of the effective mode
   (the pilot needs initiative milestones in `issue` mode). In effective `milestone` mode the
   existing `proposeGroups` pass skips any issue already inside a milestone unit.
3. **Budgets on the milestone.** R6 already sums `members` through `checkUnitSize` (`max_issues`, `max_loc`,
   `max_criteria`, then plan `max_files`, `max_domains`, tasks). A milestone is never re-split by `fits`:
   its issue set was fixed at design time, so an oversized milestone is refused at the implement step with
   the existing "split the unit" detail. R5 compares the unit chain with the lead's route chain
   (`ROUTE_CHAINS`); a member whose chain or step differs is held `milestone-mismatch` for the wave and stays
   in the milestone (not dropped).
4. **Leaving a milestone.** A listed issue leaves when: its entry is done (`closed` or `merged`) reason
   `closed`; its entry is held `foreign` (`another lane:`, `open PR:`, `another session:` notes) reason
   `claimed-elsewhere`; or its entry names another initiative or milestone reason `moved`. A listed issue
   absent from the queue is not a drop (design time, not yet synced). The wave keeps going with the rest.
   A milestone whose every issue has left is reported `closed` and takes no slot; the initiative is never
   failed by a drop.
5. **Recording.** `planWave` stays pure and returns `milestoneDrops: Array<{initiative, milestone, issue,
   reason}>`. `applyMilestoneDrops(initiatives, drops, at)` (pure) appends `{issue, reason, at}` to an optional
   `dropped` array on the milestone, never edits `issues` (the M7 guard requires every entry's
   `milestone_id` to resolve to a milestone that lists it, so removing from `issues` could refuse a closed
   entry), is idempotent per `(issue, reason)`, and sets the milestone `closed` when no listed issue is
   left. `wave-plan.ts plan --record-milestones` applies it to the first campaign's `queue.json` through the
   single-writer protocol (snapshot, `.tmp`, `validateStateWrite`, `installStateFile`); without the flag
   the command stays read-only.
6. **Report.** `StatusReport.initiatives: InitiativeReport[]`, `[]` when the queue has no section. Per
   initiative: `id`, `topic`, `status`, `milestones[]`. Per milestone: `id`, `status`, `pr`, `issues`,
   `merged`, `open`, `dropped` (the recorded array), `blocked_by` (unmerged `depends_on` ids). Counts come
   from the queue entries (`DONE_STATUSES`), never from the forge.

## Acceptance criteria to tests

Tests first: each row is a failing test before its code exists.

| AC | Criterion | Test |
|----|-----------|------|
| AC-1 | A queue without `initiatives`, and entries without the two fields, plan byte-for-byte as before | `pareto-order.test.ts` `describe('milestone units')`: legacy input equals the pre-change plan; every existing `planWave` test unchanged |
| AC-2 | An eligible milestone with 3 open issues plans one unit (id = lowest member, `members` set), the other two held `grouped` with the lead in `detail`, one slot used | `planWave` test, `parallelMax` 4 |
| AC-3 | The unit forms with `pr_sizing.mode: issue` and with `milestone`; in `milestone` mode `proposeGroups` does not pull an outside issue into it | two `planWave` tests |
| AC-4 | A milestone is not planned while the initiative is not `active`, its status is `merged` or `closed`, or a `depends_on` milestone is not `merged` | three `milestoneUnits` tests in `wave-group.test.ts` |
| AC-5 | A closed issue, an issue held `foreign`, and an issue whose entry names another milestone each leave with reasons `closed`, `claimed-elsewhere`, `moved`; the remaining issues still plan as one unit; the initiative is not failed | three tests plus one asserting the unit and `milestoneDrops` together |
| AC-6 | A listed issue absent from the queue is neither a member nor a drop | one test |
| AC-7 | A member whose chain or step differs from the lead's is held `milestone-mismatch`, stays in the milestone, and is not recorded as a drop | one test |
| AC-8 | R6 evaluates the milestone: a 6-issue milestone is refused at `implement` with `max_issues` 5 in the detail, allowed at `router` or `plan`; a 3-issue milestone within budget passes; a proposal that lists a held member beside its lead is refused (`should be one unit`) | `wave-plan.test.ts` `checkProposal` tests |
| AC-9 | R5 on the milestone unit: a proposal chain that differs from the lead route's chain is refused | one `checkProposal` test |
| AC-10 | `applyMilestoneDrops` appends `{issue, reason, at}`, is idempotent, never edits `issues`, closes a milestone with no listed issue left, and its output passes `validateStateWrite` | `wave-group.test.ts`, one test imports the guard |
| AC-11 | `wave-plan.ts plan --record-milestones` writes the drop through the guard; without the flag `queue.json` is byte-identical; an incoherent result is refused with exit 1 and the queue untouched | CLI tests in `scripts/wave-plan.test.ts` if it exists, else `Bun.spawn` tests added to `scripts/lib/wave-plan.test.ts` |
| AC-12 | `buildStatusReport` returns `initiatives` with per-milestone `merged`, `open`, `dropped`, `blocked_by`; `[]` without a section; the JSON contains the key | `scripts/lib/campaign-status/initiatives.test.ts` plus one `report.test.ts` key assertion |
| AC-13 | The `dropped` field, the unit rule and the report shape are documented in ADR-085 (M7's interim SSOT); `queue-dag.md` rows land in the follow-up | `bun run verify` green, `adr-status.check.ts` and doc-health pass |

## Task Breakdown

- [ ] **T1 Tests first (red).** `describe('milestone units')` in `scripts/lib/pareto-order.test.ts`
  (AC-1 to AC-3, AC-5 to AC-7), `milestoneUnits` and `applyMilestoneDrops` tests in
  `scripts/lib/wave-group.test.ts` (AC-4, AC-10), R5/R6 tests in `scripts/lib/wave-plan.test.ts`
  (AC-8, AC-9), `scripts/lib/campaign-status/initiatives.test.ts` (AC-12). Acceptance: red for the right
  reason; every pre-existing test unchanged and green.
- [ ] **T2 Types.** `scripts/lib/campaign-status/types.ts`: `dropped?: Array<{issue: number; reason: string; at: string}>`
  on `InitiativeMilestone`; `InitiativeReport`, `InitiativeMilestoneReport`; `StatusReport.initiatives`.
  Acceptance: `bun test` compiles; the optional field breaks no existing reader.
- [ ] **T3 Pure unit logic.** `scripts/lib/wave-group.ts`: `milestoneUnits(issues, initiatives, candidate)`
  returning `{initiative, milestone, lead, members, drops, mismatched}[]` and
  `applyMilestoneDrops(initiatives, drops, at)`. Reuse `DONE_STATUSES`, `drainStep`/`readyHold` through the
  caller-supplied `candidate` predicate (no import cycle: `pareto-order.ts` already imports `wave-group.ts`).
  Acceptance: T1 wave-group tests green.
- [ ] **T4 planWave wiring.** `scripts/lib/pareto-order.ts`: `WaveInput.campaigns[].initiatives?`; a milestone
  pass before the existing `proposeGroups` pass that sets `unit.members`, merges `touch_paths` and
  `migration_slot` into the lead exactly as the group pass does (extract that block into one local helper
  used by both passes, no copy), holds the rest `grouped`/`milestone-mismatch`, and returns
  `WavePlan.milestoneDrops`. Acceptance: AC-1 to AC-9 green; `checkProposal` needs no code change if the
  receipt's `members` path covers it (T1 proves it; if not, the only change is in `lib/wave-plan.ts`).
- [ ] **T5 CLI.** `scripts/wave-plan.ts`: pass `queue.initiatives` into each campaign in `loadInput`; add
  `record-milestones` to `PLAN_FLAGS`; apply `applyMilestoneDrops` through `validateStateWrite` and
  `installStateFile` (the documented write protocol). Acceptance: AC-11.
- [ ] **T6 Report.** `scripts/lib/campaign-status/initiatives.ts` (`buildInitiativeReport(queue)`) and one call
  in `scripts/lib/campaign-status/report.ts` `buildStatusReport`. No change to `dashboard.ts`
  (it renders every turn; ADR-015) or `html.ts`: JSON only. Acceptance: AC-12.
- [ ] **T7 ADR-085 contract.** Add the unit rule, the drop reasons, the `dropped` field and the report shape
  to ADR-085's `## Contract` (file from M7; take the real filename if M7 renumbered it). Acceptance: AC-13.
- [ ] **T8 Verify.** `bun test scripts/lib/pareto-order.test.ts scripts/lib/wave-group.test.ts scripts/lib/wave-plan.test.ts scripts/lib/campaign-status`,
  then `bun run verify`, then `bun run scripts/generate-doc-index.ts --check`. No `bun run build`: no `src/` file changes.

## Critical Files

| File | Change | Why critical |
|------|--------|--------------|
| `scripts/lib/pareto-order.ts` | milestone pass in `planWave`, `milestoneDrops`, `WaveInput` field | The scheduler of every campaign; a regression changes what is spawned |
| `scripts/lib/wave-group.ts` | `milestoneUnits`, `applyMilestoneDrops` | New pure rule; owns drop semantics |
| `scripts/wave-plan.ts` | load initiatives, `--record-milestones` write | The only writer path added; fail-closed through the guard |
| `scripts/lib/campaign-status/initiatives.ts` | new report builder | Shape consumed by `--json` readers |
| `scripts/lib/campaign-status/report.ts` | one call | Report contract |
| `scripts/lib/campaign-status/types.ts` | optional `dropped`, report types | Type of every queue and report reader |
| `scripts/lib/pareto-order.test.ts`, `wave-group.test.ts`, `wave-plan.test.ts`, `campaign-status/initiatives.test.ts` | tests | Prove the rule and that legacy input is unchanged |
| `documentation/decisions/ADR-085-initiatives-in-queue-state.md` | Contract additions | Interim schema SSOT until the follow-up |

## Touch-Paths

Raw diff equals this list: no `src/` file, so `bun run build` is not run and there are no mirrors.

- `scripts/lib/pareto-order.ts`
- `scripts/lib/pareto-order.test.ts`
- `scripts/lib/wave-group.ts`
- `scripts/lib/wave-group.test.ts`
- `scripts/lib/wave-plan.test.ts`
- `scripts/wave-plan.ts`
- `scripts/lib/campaign-status/initiatives.ts`
- `scripts/lib/campaign-status/initiatives.test.ts`
- `scripts/lib/campaign-status/report.ts`
- `scripts/lib/campaign-status/types.ts`
- `documentation/decisions/ADR-085-initiatives-in-queue-state.md`

`scripts/lib/unit-size.ts` is read, not changed: `checkUnitSize` already judges `members`, so R6 on a
milestone needs no edit. If T1 shows a gap, the edit is at most one function in that file (12th file).

## Size estimate (binding budgets: 12 files, 600 lines, 5 issues, 3 domains)

| Budget | Limit | Estimate | Basis |
|--------|-------|----------|-------|
| Files, raw diff | 12 | 11 (12 if `unit-size.ts` is touched) | Touch-Paths list; 0 mirrors |
| Files, plan measure | 12 | 10 | `scripts/` paths only (documentation excluded) |
| Changed lines, raw diff | 600 | about 520 | wave-group 80, pareto-order 45, wave-plan.ts 45, initiatives.ts 55, report.ts 6, types 25, tests 250 (pareto-order 90, wave-group 70, wave-plan 40, initiatives 50), ADR 20 |
| Issues | 5 | 1 | #2172 |
| Domains | 3 | 1 | `scripts` (`documentation/` is no domain) |

`scopeCut`: the `src/references/queue-dag.md` rows (root-level `initiatives`, per-issue `initiative` and
`milestone_id`, the `dropped` field, milestone unit planning in § Steps 4-5, sample schema block) and the
`src/references/blackhole-state.md` Write protocol bullet for the initiative refusal. Cause: each
`src/references/` edit regenerates 9 committed mirror copies (`.agents/build`, `.claude`, `.cursor`,
`codex-skills`, `plugins/*`, `references`, `skills`), so one `src/` file alone adds 10 files and pushes the
raw diff past 12. They already moved from M7 to M8; they move again to one follow-up issue (docs only, 2
`src/` files plus mirrors, about 22 files but about 60 lines: it needs a files-budget exception or a split
into two PRs, one per `src/` file, decided at the checkpoint). #2172 stays open until it merges, so this
PR is `Part of #2172`. Until then ADR-085 § Contract is the schema reference.

## Codebase Conventions

| Touchpoint | Convention | Source |
|------------|------------|--------|
| Pure scheduling logic | Pure functions over `Issues`; no I/O in `pareto-order.ts` / `wave-group.ts`; the CLI wires I/O | `scripts/lib/pareto-order.ts:171-205`, `scripts/lib/wave-group.ts:11-62` |
| Group unit shape | `WaveUnit.members` (lead first), non-leads held `grouped` with the lead in `detail` | `scripts/lib/pareto-order.ts:253-271`, `scripts/lib/wave-plan.ts:43,93` |
| R6 | `checkUnitsSize` over `members` and `measurePlan`; never a new budget key | `scripts/lib/unit-size.ts:54-86`, `scripts/lib/wave-plan.ts:90-104` |
| Done test | `DONE_STATUSES` from `campaign-status/queue.ts`, never a restated list | `scripts/lib/pareto-order.ts:1,21` |
| CLI | `parseFlags` / `unknownFlagKeys`, usage error exit 2, failure exit 1; flags registered in `PLAN_FLAGS` | `scripts/wave-plan.ts:49,66,162` |
| State write | snapshot, `.tmp`, `validateStateWrite`, rename via `installStateFile`; orchestrator is sole writer | `scripts/lib/state-write-guard.ts` (`installStateFile`), `blackhole-state.md` § Write protocol |
| Atomic JSON write | `writeJsonAtomic` for scratch signals only (not queue state) | `scripts/wave-plan.ts:5` |
| Report builder | one pure builder per panel called from `buildStatusReport`; JSON key is additive | `scripts/lib/campaign-status/report.ts:331,466` |
| Enum home | `INITIATIVE_STATUSES`, `MILESTONE_STATUSES` from M7, imported not restated | `scripts/lib/campaign-status/queue.ts` (M7) |
| Naming | `milestone` is the forge title; `milestone_plan_id` the epic plan; `milestone_id` the initiative milestone | `discovery.md` § Architecture Constraints |
| Build outputs | Edit `src/` only and run `bun run build`; this PR edits no `src/` file | `blackhole-protocol.md` |
| Errors | do not add a fifth `UsageError`; use `fail(code, msg)` of `wave-plan.ts` | `discovery.md` Caution |

## Dependency Blast-Radius

| Changed File | Downstream Consumers | Blast Radius |
|--------------|----------------------|-------------|
| `scripts/lib/pareto-order.ts` (`planWave`, `WaveInput`, `WavePlan`) | `scripts/lib/wave-plan.ts` (`checkProposal`), `scripts/wave-plan.ts`, orchestrator wave step, `pareto-order.test.ts`, `wave-plan.test.ts`, receipt consumers (`validate-worker-json.ts --receipt`) | HIGH: every spawn decision flows through it; the new input is optional |
| `scripts/lib/wave-group.ts` | `pareto-order.ts`, `wave-group.test.ts` | LOW: two added exports |
| `scripts/wave-plan.ts` | orchestrator and `campaign-chains` invocations of `plan` and `check` | MEDIUM: one new flag; default behavior read-only |
| `scripts/lib/campaign-status/report.ts`, `types.ts` | `dashboard.ts`, `html.ts`, `data.ts`, `campaign-status.ts --json`, status page template, tests asserting report keys | MEDIUM: one additive key, `[]` when absent |
| ADR-085 | `adr-status.check.ts`, `doc-health.check.ts` | LOW |

**Overall blast radius**: MEDIUM (HIGH surface, but the path is a no-op without `initiatives`).

## Blast Radius

| Surface | Outside the diff | Why it matters |
|---------|------------------|----------------|
| Callers | `planWave` in `lib/wave-plan.ts` and `scripts/wave-plan.ts`; orchestrator prose calling `wave-plan.ts plan` | an added `WavePlan` field must not break receipt or proposal code |
| Consumers | readers of `StatusReport` JSON (status page, `--json` users, `db-batch` writers) | an added key must not fail a strict key-set test or the db-batch writer |
| Config | none (no new config key; V-CONFIG-02 not triggered) | |
| Data | the live `queue.json` (143 forge `milestone` entries, no `initiatives` until the owner adds one) | must plan and report identically |
| CI | `bun run verify` (doc-health, adr checks), the `bun test` suite | green on the stacked branch |

**Safety fact** (required), quoted in the PR body under `## Blast-Radius Evidence`:

1. `executed: bun run scripts/wave-plan.ts plan --campaign-dir <copy of live .blackhole> --pace '{"verdict":"GO"}' --usage '{"verdict":"GO","workers":4}' --resource '{"verdict":"ok","batch_size":4}'` on M7's head and on this branch, output diffed: identical JSON for a queue with no `initiatives` (the legacy path is untouched).
2. `executed: bun test scripts/lib/pareto-order.test.ts scripts/lib/wave-plan.test.ts scripts/lib/wave-group.test.ts`: all pre-existing tests pass unchanged next to the new suites.
3. `executed: bun run verify`: green with no generated-tree drift.

## Risk Assessment

| Risk | Severity | Mitigation |
|------|----------|------------|
| A milestone pass changes plans of queues without `initiatives` (the scheduler is shared by all campaigns) | HIGH | optional input; AC-1 and safety fact 1 compare legacy output byte for byte |
| `--record-milestones` writes a queue the guard refuses, or edits `issues` and breaks an entry's `milestone_id` | HIGH | record only appends to `dropped`; output runs through `validateStateWrite` (AC-10, AC-11); refusal leaves the queue untouched |
| A milestone member drop is misread as an initiative failure and halts a wave | MEDIUM | drops never change initiative `status`; only an empty milestone becomes `closed` (AC-5) |
| Receipt/guard group rule rejects a milestone unit because members' queue entries lack `group_members` | MEDIUM | unit-level tests use `members` through `buildReceipt`; writing `group_*` on claim is M10 (just-in-time claim), stated out of scope; the AC-8 proposal test names the case |
| Size over 600 lines | MEDIUM | estimate 520; Stop Condition 2 drops `--record-milestones` (T5, AC-11) to the follow-up before growing the PR |
| Docs rows only in ADR-085 until the follow-up (V-DOCSYNC-01 flag) | MEDIUM | declared in `scopeCut`; follow-up filed at the checkpoint; ADR-085 § Contract is complete |
| Name drift `milestone` / `milestone_plan_id` / `milestone_id` | LOW | tests use all three keys on one entry |

## Stop Conditions

The executor halts and reports instead of pushing on when:

1. Safety fact 1 differs: a queue with no `initiatives` plans differently. Fix the milestone pass, never the legacy path or the fixture.
2. `git diff --stat` shows a `src/` file or a generated tree, more than 12 files, or more than 600 changed lines: drop T5's `--record-milestones` (keep the pure `applyMilestoneDrops` and `milestoneDrops` output) and report the cut; never override the cap.
3. M7's types or enums are missing on the base (M7 not rebased or renumbered): stop and rebase on `initiative/open-backlog-burndown-m7`; do not re-declare them.
4. A criterion needs a change outside the Touch-Paths other than `unit-size.ts`: halt and file an issue.

## Execution Strategy

**Pattern**: Sequential, one implementer, one PR on `initiative/open-backlog-burndown-m8` stacked on M7.
Tests before code. No parallel agents: T3, T4 and T5 share `planWave` types.

| Agent | Task(s) | Model | Delegation Contract |
|-------|---------|-------|---------------------|
| implementer | T1, T2, T3, T4 | sonnet | **Objective**: tests first, then the milestone unit rule and its `planWave` wiring. **Output format**: commits plus quoted red then green `bun test` output. **Scope**: `scripts/lib/{pareto-order,wave-group}.ts`, their tests, `scripts/lib/wave-plan.test.ts`, `scripts/lib/campaign-status/types.ts`. **Tool guidance**: `bun test <file>`; read `unit-size.ts`, edit only if T1 proves a gap. **Stop condition**: AC-1 to AC-10 green, legacy tests unchanged. |
| implementer | T5, T6, T7 | sonnet | **Objective**: CLI recording, report builder, ADR contract. **Output format**: commits. **Scope**: `scripts/wave-plan.ts`, `scripts/lib/campaign-status/{initiatives,report}.ts`, the ADR file. **Tool guidance**: `installStateFile`, `validateStateWrite`; `Bun.spawn` for CLI tests. **Stop condition**: AC-11 to AC-13 green. |
| implementer | T8 | sonnet | **Objective**: run the gate, write the PR body. **Output format**: PR with `Part of #2172`, `## Proof`, `## Blast-Radius Evidence`, the AC table, the cut rows. **Scope**: no source edits. **Tool guidance**: `bun run verify`, `bun run scripts/generate-doc-index.ts --check`. **Stop condition**: every Sprint Contract box checked. |
| reviewer | review | sonnet | **Objective**: review the diff against AC-1 to AC-13. **Output format**: `ai-review` verdict. **Scope**: read-only. **Tool guidance**: none. **Stop condition**: verdict recorded. |

**Parallelization**: none. Commits: Conventional Commits (`feat(wave-plan): plan an initiative milestone as one unit`).
No AI attribution lines. PR body says `Part of #2172`.

## Sprint Contract

### Machine-verifiable
- [ ] `bun test scripts/lib/pareto-order.test.ts scripts/lib/wave-group.test.ts scripts/lib/wave-plan.test.ts scripts/lib/campaign-status` passes, pre-existing tests unchanged.
- [ ] `bun run verify` exits 0; `bun run scripts/generate-doc-index.ts --check` exits 0.
- [ ] Safety fact 1: legacy plan output identical before and after.
- [ ] `git diff --stat <base>...HEAD` lists only the Touch-Paths, at most 600 changed lines, no `src/` file, no generated tree.
- [ ] `git diff <base>...HEAD | grep -c '^+.*TODO'` prints 0.
- [ ] `bun run scripts/campaign-status.ts --json --no-gh` on a fixture queue with one initiative prints `initiatives` with `merged`, `open`, `dropped`, `blocked_by`.

### Human-verifiable
- [ ] PR body says `Part of #2172`, quotes the Blast-Radius Evidence and names the cut `queue-dag.md` / `blackhole-state.md` rows.
- [ ] ADR-085 § Contract matches `milestoneUnits` and `applyMilestoneDrops` reason names.

Out of scope, owned elsewhere: topic clustering and the owner gate (M9), just-in-time claim, writing `group_*` on claim and plan reuse (M10), the pilot comparison reader (M11), per-initiative budget keys and any change to `pr_sizing.mode` (owner decision after the pilot).

## Quality Gate (plan-quality-checklist)

| Check | Result |
|-------|--------|
| 1 Measurable acceptance criteria per task (blocking) | pass: AC-1 to AC-13 mapped to tests; each task states acceptance |
| 2 Touch-paths within budget | pass: 11 files, about 520 lines, 1 domain |
| 3 Tests before code | pass: T1 precedes T3 to T6 |
| 4 Risks with mitigations | pass: two HIGH, Stop Conditions emitted |
| 5 Blast radius with executed proof | pass: three executed facts named |
| 6 Dependencies and order | pass: depends on M7 (stacked) |
| 7 Reuse before new code | pass: `members`/`grouped` machinery, `checkUnitSize`, `DONE_STATUSES`, `installStateFile` reused; pass-sharing helper instead of copy |
| 8 Codebase Conventions populated (blocking) | pass: table above |

Open item, not a marker: the #2172 body was not readable by the planner (no shell); the implement stage reconciles it with AC-1 to AC-13 first. The file was written with a single Write call because the planner has no `mv`.
