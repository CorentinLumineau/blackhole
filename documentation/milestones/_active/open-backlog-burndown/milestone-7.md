---
type: plan
summary: "M7 of open-backlog-burndown: queue.json gains an optional initiatives section and per-entry initiative/milestone_id, the state write guard refuses an incoherent initiative, and a new ADR plus an ADR-004 amendment and parity rows PM-109/PM-110 disclose the reversal (part of #2172); protocol-doc rows cut to M8 so the raw diff fits the budgets"
status: current
review_trigger: "on milestone completion"
created: 2026-12-11
last_updated: 2026-12-11
plan_base_commit: 12646f84d5f44e07d8f598582d1bab02eab17e6d
related:
  - documentation/milestones/_active/open-backlog-burndown/README.md
  - documentation/milestones/_active/open-backlog-burndown/discovery.md
---

# M7: `initiatives` in `queue.json` — schema, write guard, ADR-004 amendment

Milestone M7 of initiative `open-backlog-burndown`. Track: Standard. Base: `main`. Issues: #2172
(kept) — dropped: none. This PR is `Part of #2172`, never `Closes`: the closing slice is M8
(wave-plan plans a milestone as one unit; status reports it). Data model only.

`plan_base_commit` is `origin/main` as recorded in the reflog of the main checkout
(`.git/logs/refs/remotes/origin/main`, last entry); the planner had no shell to run
`git rev-parse`. The implement stage re-checks drift against `origin/main` before it edits.

## Re-plan context (read first)

A first implement pass already produced the code on branch `initiative/open-backlog-burndown-m7`
(worktree `/Users/morphism/Documents/git/worktrees/blackhole/open-backlog-burndown-m7`, one commit
`feat(queue): accept an initiatives section in queue.json and guard it`, `Part of #2172`): guard,
tests (`state-write-guard.test.ts` 155/155), enums, types, ADR-085, INDEX row, ADR-004 amendment,
PM-109/PM-110. It returned `failed` only on the step-5 size cap: raw diff 39 files / 724 lines, of
which 29 files were mechanical `bun run build` mirrors of the two `src/references/` edits; the
authored diff was 10 files / 350 lines.

This plan keeps that work and removes the cause: the two `src/references/` doc edits leave this PR
(cut to M8, see `scopeCut` below). With no `src/` file changed there is no mirror, so the raw diff
equals the authored diff: 8 files, about 330 lines, 1 issue, 1 domain. Nothing else changes; the
implement stage reuses the existing commit instead of rewriting it.

## Objective

`queue.json` accepts an optional root-level `initiatives` section and queue entries accept
`initiative` and `milestone_id`. `state-write-guard.ts` validates the section and refuses an
incoherent initiative. A queue without the section, and entries without the two fields, behave
byte-for-byte as today. A new ADR records the decision and carries the schema and refusal contract;
ADR-004 gets a `## Post-acceptance amendments` entry citing #2172 and parity rows PM-109 and PM-110
are updated, so the reversal of "initiative: not applicable to the campaign" is disclosed
(V-ADR-06). The forge `milestone` field name is not reused.

### Issue source

The planner had no shell and could not run `gh issue view 2172`; no `.blackhole/plans/issue-2172*.md`
or `.blackhole/staged/2172/` exists in either checkout, so there is nothing to reuse. The acceptance
criteria below come from the M7 milestone definition (`.claude/initiatives/open-backlog-burndown.json`)
and the owner direction in `discovery.md`. The implement stage reads the #2172 body first and adds
any criterion this table lacks as a test before it ships (the first pass did not reconcile them).

### Data model (the contract this PR fixes)

```json
{
  "issues": {
    "2172": { "status": "ready", "initiative": "backlog-burndown", "milestone_id": "M7" }
  },
  "initiatives": {
    "backlog-burndown": {
      "topic": "open backlog burn-down",
      "status": "active",
      "milestones": [
        { "id": "M7", "issues": [2172], "touch_paths": ["scripts/lib/state-write-guard.ts"],
          "depends_on": [], "pr": null, "status": "pending" },
        { "id": "M8", "issues": [2172], "depends_on": ["M7"], "pr": null, "status": "pending" }
      ]
    }
  }
}
```

An issue may appear in more than one milestone of an initiative (#2172 is split across M7 and M8);
the entry's `milestone_id` names the one milestone that has claimed it now. Uniqueness therefore
holds inside one milestone's `issues`, not across milestones.

- `initiatives` is a keyed object, `<initiative id>` to `{topic, status, milestones[]}`.
- Initiative `status`: `proposed | active | done`. Milestone `status`: `pending | in-flight | merged | closed`.
  Both enums are exported from `scripts/lib/campaign-status/queue.ts` beside `QUEUE_STATUSES`.
- Milestone: `id` (non-empty string, unique within its initiative), `issues` (non-empty unique
  positive integers), optional `touch_paths` (string[]), optional `depends_on` (milestone ids of the
  same initiative, acyclic, no self-edge), optional `pr` (positive integer or null), `status`.
- Entry: `initiative` (initiative id) and `milestone_id` (milestone id), both or neither. The name
  `milestone_id` is distinct from the forge `milestone` title and from `milestone_plan_id`
  (epic-orchestration milestone plans under `pr_sizing.mode: milestone`).

## Acceptance criteria to tests

Tests first: every row is a failing test before the guard code exists (already satisfied on the
first pass; the implement stage re-runs red-before-green by stashing the guard hunk only if a
criterion is added).

| AC | Criterion | Test or check |
|----|-----------|-------|
| AC-1 | A queue with no `initiatives` and entries with neither field is accepted exactly as today, including entries that carry a forge `milestone` title | `state-write-guard.test.ts` `describe('initiatives')`: legacy queue with `milestone: "v1"` entries passes; existing suites unchanged |
| AC-2 | A coherent `initiatives` section plus matching entry fields is accepted on a first write and on a rewrite | valid fixture passes with no live file and with a live file |
| AC-3 | The section is refused when malformed: not an object; initiative missing a non-empty `topic`; bad initiative or milestone `status`; `milestones` empty or not an array; empty or duplicate milestone `id`; `issues` empty, non-integer, non-positive or duplicated within the milestone; `touch_paths` not string[]; `pr` not a positive integer or null | one refusal test per clause, each asserting the reason names the initiative and milestone |
| AC-4 | `depends_on` is refused when it names a milestone of the same initiative that does not exist, names itself, or closes a cycle | three tests |
| AC-5 | An entry with exactly one of `initiative` / `milestone_id`, with an initiative or milestone that does not exist, with a milestone that does not list the issue, or any field while the queue has no `initiatives` section, is refused | four tests |
| AC-6 | A milestone listing an issue that is absent from the queue, or whose entry carries no initiative fields, is accepted (design time, not yet claimed); an issue listed by two milestones of one initiative is accepted when the entry names either one | two tests |
| AC-7 | The rule judges the written queue, changed or not, as the group rule does | unchanged incoherent initiative against an identical live file is still refused |
| AC-8 | The CLI reports an initiative refusal with exit 1 and the reason on stderr | one `state-write-guard CLI` test |
| AC-9 | Enums and types exist: `INITIATIVE_STATUSES`, `MILESTONE_STATUSES`, `QueueJson.initiatives`, `QueueIssue.initiative` / `milestone_id` | the guard tests import the enums; `bun test` compiles the types (no `typecheck` script exists in this repo) |
| AC-10 | The schema, both entry fields, the three-way name distinction and the new refusal are documented in ADR-085; `queue-dag.md` and `blackhole-state.md` rows land in M8 (cut, see `scopeCut`) | `bun run verify` green; ADR-085 section "Contract" lists every refusal clause of AC-3 to AC-5 |
| AC-11 | A new ADR is accepted and indexed; ADR-004 carries a `## Post-acceptance amendments` entry citing #2172; PM-109 and PM-110 reflect the reversal | `adr-status.check.ts`, `adr-supersession.check.ts` (V-ADR-06) and `parity-matrix.check.ts` pass inside `bun run verify` |

## Task Breakdown

- [ ] **T0 Reuse and trim the existing commit.** In the m7 worktree, restore
  `src/references/queue-dag.md` and `src/references/blackhole-state.md` from `origin/main`
  (`git restore --source=origin/main -- <those two paths>`), run `bun run build` so every mirror
  returns to `origin/main`, and amend the single commit. Acceptance:
  `git diff --stat origin/main...HEAD` lists exactly the 8 Touch-Paths below, 0 generated trees, and
  at most 600 changed lines; the interrupted work (tests 155/155) is not re-written. If the branch is
  missing, recreate it from `origin/main` and re-apply T1 to T3 and T5 to T7 in order.
- [ ] **T1 Tests first (red).** `describe('initiatives')` in `scripts/lib/state-write-guard.test.ts`
  covering AC-1 to AC-8 in the `refusal(candidate, live)` style of the group suite, keeping the forge
  `milestone` field alongside `milestone_id` to prove the two never interact. Acceptance: red for the
  right reason before T3; every pre-existing test unchanged and green.
- [ ] **T2 Enums and types.** `INITIATIVE_STATUSES` and `MILESTONE_STATUSES` in
  `scripts/lib/campaign-status/queue.ts`; `Initiative`, `InitiativeMilestone`, `QueueJson.initiatives?`
  and `QueueIssue.initiative?` / `milestone_id?` in `scripts/lib/campaign-status/types.ts`.
  Acceptance: AC-9; no existing consumer of `QueueIssue` changes.
- [ ] **T3 Guard rule (green).** `initiativeError(queueRoot)` in `scripts/lib/state-write-guard.ts`,
  called in `validateStateWrite` for `entityKey === 'issues'` directly after `groupError`, over the
  whole parsed document. Reuse `asRecord`; no fifth `UsageError`; no new helper module. Pure function
  of the written queue: shape first, then cross-references (`depends_on` resolution and DFS cycle
  check; entry-to-milestone agreement). The `receiptBindingError` path and the shrink and
  container-kind checks stay untouched. Acceptance: T1 green; every refusal reason names initiative,
  milestone and field.
- [ ] **T5 ADR.** `documentation/decisions/ADR-085-initiatives-in-queue-state.md` (`type: adr`,
  `status: accepted`, heading shape per `ADR_SHAPES`) and its row in
  `documentation/decisions/INDEX.md` (ADR-style header). Content: context (ADR-004 "not applicable",
  owner direction 2026-12-11), decision (optional section, entry fields, guard rule, no forge
  `milestone` reuse, single-writer unchanged, bookkeeping stays out of PR branches), a **Contract**
  section carrying the data model above and the full refusal list (it is the interim SSOT until M8
  lands the `queue-dag.md` rows), rejected alternatives (reuse `group_*`; reuse forge `milestone`; a
  separate `initiatives.json`: it would need its own write-guard entity key and archive retention, and
  the cross-reference to `issues` is only atomic when both live in `queue.json`), consequences (M8 to
  M11 consume the model; the Workflow loop stays rejected). The number 085 is provisional: before the
  push, glob `documentation/decisions/` on `origin/main` and list open PRs touching it, and take the
  next free number (V-ADR-05).
- [ ] **T6 ADR-004 amendment.** `## Post-acceptance amendments` in
  `documentation/decisions/ADR-004-adaptive-phase-routing.md`: one entry dated 2026-12-11 citing
  `#2172`, the new ADR and exactly what is reversed (the `x-initiative` row "not-applicable" of the
  Appendix: an initiative construct now exists above the per-issue route, as queue data and a design
  step, not as the mercure `Workflow` loop); the Appendix rows for `x-initiative` and `x-archive` point
  at it; bump `last_updated`. The implementing plan for #2172 under `.blackhole/plans/` declares
  `supersedes_adr: [ADR-004]` so the V-ADR-06 leg-1 check binds the entry to this PR.
- [ ] **T7 Parity matrix.** `documentation/audits/mercure-parity-matrix.md`: PM-109 becomes
  `in-flight(#2172)` (milestones that depend on a parent in code stack on the parent branch; wiring
  lands in M8 to M11); PM-110 stays `N/A(...)` for the Claude-only mechanisms but drops the
  initiative-as-`Workflow`-loop "not a gap" claim for the initiative construct and states that only
  the loop stays rejected; `verified` is `2026-12-11, #2172` on both. This is an exception to the
  file's "prj-mercure-sync is the sole writer" note: the owner direction of 2026-12-11 is the
  authority, recorded in the ADR. `documentation/audits/mercure-sync.md` stays as written (dated
  sync record).
- [ ] **T8 Verify.** `bun test scripts/lib/state-write-guard.test.ts`, `bun run verify`, then
  `bun run scripts/generate-doc-index.ts --check`. Acceptance: AC-10, AC-11, blast-radius facts 1 to 3
  quoted in the PR body. No `bun run build` is needed: no `src/` file changes.

## Critical Files

| File | Change | Why critical |
|------|--------|--------------|
| `scripts/lib/state-write-guard.ts` | `initiativeError`, one call in `validateStateWrite` | Sole writer-side validator of `queue.json`; a false refusal blocks every queue write |
| `scripts/lib/state-write-guard.test.ts` | `describe('initiatives')` | Proves the rule and that legacy queues pass |
| `scripts/lib/campaign-status/queue.ts` | two exported enums | Enum home shared by the guard and the status page |
| `scripts/lib/campaign-status/types.ts` | `Initiative`, `InitiativeMilestone`, optional fields | Type of every queue reader |
| `documentation/decisions/ADR-085-initiatives-in-queue-state.md` | new | The recorded decision and the interim schema SSOT |
| `documentation/decisions/INDEX.md` | one row | V-ADA-02 / `adr-status.check.ts` |
| `documentation/decisions/ADR-004-adaptive-phase-routing.md` | amendment section, two appendix rows | V-ADR-06 disclosure |
| `documentation/audits/mercure-parity-matrix.md` | PM-109, PM-110 | Parity matrix stays truthful (`parity-matrix.check.ts`) |

## Touch-Paths

Measured by `measurePlan` (backtick paths only, documentation excluded) and equal to the raw diff,
because no `src/` file is in the PR and `bun run build` is not run:

- `scripts/lib/state-write-guard.ts`
- `scripts/lib/state-write-guard.test.ts`
- `scripts/lib/campaign-status/queue.ts`
- `scripts/lib/campaign-status/types.ts`
- `documentation/decisions/ADR-085-initiatives-in-queue-state.md`
- `documentation/decisions/INDEX.md`
- `documentation/decisions/ADR-004-adaptive-phase-routing.md`
- `documentation/audits/mercure-parity-matrix.md`

## Size estimate (binding budgets: 12 files, 600 lines, 5 issues, 3 domains)

| Budget | Limit | Estimate | Basis |
|--------|-------|----------|-------|
| Files, raw diff | 12 | 8 | the Touch-Paths list; 0 mirrors |
| Files, plan measure | 12 | 4 | `scripts/` paths only (documentation excluded) |
| Changed lines, raw diff | 600 | about 330 | guard 110, tests 170, enums and types 35, ADR 60, ADR-004 amendment 15, INDEX 1, parity 6 (first pass measured 350 authored including about 20 lines of the cut doc rows) |
| Issues | 5 | 1 | #2172 |
| Domains | 3 | 1 | `scripts` (`documentation/` is no domain) |

`scopeCut`: the `src/references/queue-dag.md` rows (root-level `initiatives`, per-issue `initiative` and
`milestone_id`, sample schema block) and the `src/references/blackhole-state.md` Write protocol step 3
bullet for the initiative refusal. Cause: each `src/references/` edit regenerates about 14 committed
mirror copies, which put the raw diff at 39 files / 724 lines. They move to M8, whose scope already
lists `queue-dag.md` (add `blackhole-state.md` to M8's scope); the checkpoint files the follow-up.
Until M8 merges, ADR-085 § Contract is the schema reference.

## Codebase Conventions

| Touchpoint | Convention | Source |
|------------|------------|--------|
| State validation | Pure `xxxError(entries): string \| null` helpers called from `validateStateWrite`, reason names entry and field | `scripts/lib/state-write-guard.ts:65,72,99` (`queueKeyError`, `queueEnumError`, `groupError`) |
| Narrowing | Reuse `asRecord`; judge the written queue, changed or not | `scripts/lib/state-write-guard.ts:171`, group rule docstring `:91-98` |
| Enum home | Exported `readonly string[]` constants beside `QUEUE_STATUSES` / `QUEUE_PHASES` | `scripts/lib/campaign-status/queue.ts:14-15` |
| Queue types | Optional fields with a one-line doc comment on `QueueIssue` / `QueueJson` | `scripts/lib/campaign-status/types.ts:62-84` |
| Test style | Bun test, `refusal(candidate, live)` helper, one test per refusal clause, CLI test through `Bun.spawn` | `scripts/lib/state-write-guard.test.ts:768-850` |
| Write protocol | Snapshot, `.tmp`, `validateStateWrite`, rename via `installStateFile`; the orchestrator stays sole writer | `src/references/blackhole-state.md` § Write protocol, `state-write-guard.ts:284` |
| Build outputs | Edit `src/`, run `bun run build`; never hand-edit generated trees (this PR edits no `src/` file) | `blackhole-protocol.md` § Campaign state vs. agent handoff dirs |
| ADR shape and status | bare enum `accepted`; INDEX row in ADR-style columns; heading shape per `ADR_SHAPES` | `doc-governance.md` § ADR Status Enum, `scripts/checks/adr-shape.check.ts` |
| ADR reversal disclosure | `## Post-acceptance amendments` entry that cites the issue ref | `scripts/checks/adr-supersession.check.ts:14,31` (V-ADR-06) |
| Parity row | `covered \| adapted \| gap \| in-flight(ref) \| N/A(reason)`, seven columns | `scripts/checks/parity-matrix.check.ts:17,91-124` |
| Naming | `milestone` is the forge title; `milestone_plan_id` is the epic milestone plan; the new field is `milestone_id` | discovery § Architecture Constraints |

## Dependency Blast-Radius

| Changed File | Downstream Consumers | Blast Radius |
|--------------|----------------------|-------------|
| `scripts/lib/state-write-guard.ts` | `forge-sync.ts`, `record-group.ts`, `record-route.ts`, `pareto-score.ts`, `queue-migrate.ts` (queue writers through `installStateFile`, `entityKey: 'issues'`), every campaign-owned `queue.json` write | MEDIUM: each write now passes `initiativeError`; a queue with no section is a no-op |
| `scripts/lib/campaign-status/types.ts`, `queue.ts` | readers of `QueueIssue` / `QueueJson` in `scripts/lib/campaign-status/*`, `wave-plan.ts` | LOW: optional fields and two new exports only |
| `scripts/lib/forge-sync.ts` `reconcile` (unchanged) | spreads each entry (`{ ...entry, ... }`) | LOW: `initiative` and `milestone_id` are not in `RECONCILE_KEYS`, so a sync keeps them |
| `receiptBindingError`, `isForgeSyncAdvance` (unchanged) | compare entry fields for in-flight transitions | LOW: the new fields are not bound fields |
| ADR, INDEX, parity matrix | `adr-status.check.ts`, `adr-supersession.check.ts`, `parity-matrix.check.ts`, `doc-health.check.ts` via `verify.ts` | LOW: the new ADR must satisfy V-ADR-01..05 and V-ADR-06 |

**Overall blast radius**: MEDIUM (the guard is fail-closed on every queue write; the rule is a no-op
without the section). M8 to M11 read the model and M8 is stacked on this PR, so the field names are
frozen in ADR-085.

## Blast Radius

| Surface | Outside the diff | Why it matters |
|---------|------------------|----------------|
| Callers | the five `issues`-entity queue writers above | a writer that rebuilds the root object would drop `initiatives` |
| Consumers | status page and `wave-plan` readers of `QueueJson` ignore unknown keys | no behavior change |
| Config | none | |
| Data | every existing `queue.json`, including the live one with 143 forge `milestone` entries | must still validate |
| CI | `bun run verify` checks above | ADR, INDEX and parity must pass |

**Safety fact** (required), quoted in the PR body under `## Blast-Radius Evidence`:

1. `executed: bun run scripts/lib/state-write-guard.ts --tmp <copy of the live .blackhole/queue.json> --entity-key issues --live .blackhole/queue.json` before and after the change, both exit 0: the real legacy queue, with forge `milestone` entries and no `initiatives`, still validates.
2. `executed: bun test scripts/lib/state-write-guard.test.ts`: the existing group, receipt and enum suites pass unchanged next to the new `initiatives` suite.
3. `executed: bun run verify`: ADR, parity and doc-health checks green with no generated-tree drift (no `src/` change).

## Risk Assessment

| Risk | Severity | Mitigation |
|------|----------|------------|
| The new rule refuses a legitimate write of an existing queue and halts the campaign (the guard is fail-closed) | HIGH | Section and fields are optional; the rule is a no-op without them; AC-1 and safety fact 1 run the real queue; every refusal is a precise reason, never a crash |
| A queue writer rebuilds the root object and silently drops `initiatives` | MEDIUM | grep the five writers at T3; if one rebuilds the root, file an issue instead of widening the PR (no writer is in the Touch-Paths) |
| ADR number taken by a concurrent PR | MEDIUM | T5 re-reads `origin/main` and open PRs for the next free number; V-ADR-05 catches a duplicate |
| Schema documented only in the ADR until M8 lands the `queue-dag.md` rows (V-DOCSYNC-01 flag) | MEDIUM | the cut is declared in `scopeCut`, ADR-085 § Contract lists every field and refusal, M8 is stacked on this PR and owns the rows |
| Name drift between `milestone`, `milestone_plan_id` and `milestone_id` | MEDIUM | the three-way distinction is written once in ADR-085 § Contract and the discovery constraint is cited |
| Reversing ADR-004 without disclosure (V-ADR-06) | MEDIUM | T6 plus the `supersedes_adr` declaration in the issue plan |
| Scope creep into wave-plan, design step or status output | LOW | explicitly M8 to M11; the PR is data model only |

## Stop Conditions

The executor halts and reports instead of pushing on when:

1. Safety fact 1 fails: the real `queue.json` is refused by the new rule. Fix the rule, never loosen the live data.
2. `git diff --stat origin/main...HEAD` shows a generated tree, a `src/` file, or more than 12 files or 600 changed lines: stop and trim to the Touch-Paths, never grow the PR or override the cap.
3. A queue writer is found that drops unknown root keys and its fix is outside the Touch-Paths: stop and file an issue; do not widen the PR.

## Execution Strategy

**Pattern**: Sequential, one implementer, one PR on `initiative/open-backlog-burndown-m7`, cut from
`origin/main` (base `main`, no dependencies, no precondition PRs). Tests before code.

| Agent | Task(s) | Model | Delegation Contract |
|-------|---------|-------|---------------------|
| implementer | T0, T1 to T3 (verify only) | sonnet | **Objective**: trim the existing commit to the 8 Touch-Paths and confirm the guard suite. **Output format**: amended commit plus quoted `git diff --stat` and `bun test` output. **Scope**: the m7 worktree; restore the two `src/references/` files and rebuild, touch nothing else. **Tool guidance**: `git restore --source=origin/main`, `bun run build`. **Stop condition**: `git diff --stat origin/main...HEAD` lists exactly the 8 paths and the guard suite is green. |
| implementer | T5, T6, T7 | sonnet | **Objective**: finish the ADR (add § Contract), the ADR-004 amendment and the parity rows. **Output format**: three documentation edits. **Scope**: the four `documentation/` paths in Touch-Paths. **Tool guidance**: re-glob `documentation/decisions/` for the next free ADR number. **Stop condition**: `adr-status`, `adr-supersession`, `parity-matrix` checks pass in `bun run verify`. |
| implementer | T8 | sonnet | **Objective**: run the gate and write the PR body. **Output format**: PR with `Part of #2172`, `## Proof`, `## Blast-Radius Evidence`, the AC table. **Scope**: no source edits. **Tool guidance**: `bun run verify`, `bun run scripts/generate-doc-index.ts --check`. **Stop condition**: every Sprint Contract box checked. |
| reviewer | review | sonnet | **Objective**: review the diff against AC-1 to AC-11. **Output format**: `ai-review` verdict. **Scope**: read-only. **Tool guidance**: none. **Stop condition**: verdict recorded. |

**Parallelization**: none (T5 to T7 touch different files but are small; one implementer keeps the
single commit). M8 is stacked on this branch; after M7 squash-merges, M8 rebases with
`git rebase --onto origin/main initiative/open-backlog-burndown-m7 initiative/open-backlog-burndown-m8`.

Commits: Conventional Commits (`feat(queue): accept an initiatives section in queue.json and guard
it`). No AI attribution lines. PR body says `Part of #2172`, never `Closes`.

## Sprint Contract

### Machine-verifiable
- [ ] `bun test scripts/lib/state-write-guard.test.ts` passes, including every pre-existing test.
- [ ] `bun run verify` exits 0 (ADR, parity, doc-health, no generated-tree drift).
- [ ] `bun run scripts/generate-doc-index.ts --check` exits 0.
- [ ] The live `queue.json` validates before and after (safety fact 1).
- [ ] `git diff --stat origin/main...HEAD` lists exactly the 8 Touch-Paths, at most 600 changed lines, no generated tree, no `src/` file.
- [ ] `git diff origin/main...HEAD | grep -c '^+.*TODO'` prints 0.
- [ ] ADR-085 (or the next free number) is `accepted`, has an `INDEX.md` row, and ADR-004's `## Post-acceptance amendments` cites `#2172`; PM-109 and PM-110 changed.

### Human-verifiable
- [ ] The PR body says `Part of #2172`, quotes the Blast-Radius Evidence and names the cut doc rows moving to M8.
- [ ] ADR-085 § Contract matches the guard's refusal reasons clause for clause.

Out of scope, owned by later milestones: the `queue-dag.md` and `blackhole-state.md` rows (M8),
`wave-plan.ts` treating a milestone as a unit and its R5/R6 budgets (M8), `campaign-status.ts --json`
reporting initiatives (M8), topic clustering and the owner sign-off gate (M9), just-in-time claim
(M10), the pilot comparison (M11), per-initiative budget keys and any change to `pr_sizing.mode`
(owner decision after the pilot).

## Quality Gate (plan-quality-checklist)

| Check | Result |
|-------|--------|
| 1 Measurable acceptance criteria per task (blocking) | pass: AC-1 to AC-11 mapped to tests or checks; each task states its acceptance |
| 2 Touch-paths listed and within budget | pass: 8 files raw, about 330 lines, 1 domain |
| 3 Tests before code | pass: T1 precedes T3 |
| 4 Risks with mitigations | pass: one HIGH, Stop Conditions emitted |
| 5 Blast radius with executed proof | pass: three executed facts named |
| 6 Dependencies and order | pass: no dependencies; M8 stacked after |
| 7 Reuse before new code | pass: existing commit reused; `asRecord`, enum home and group-rule pattern reused; no new helper module |
| 8 Codebase Conventions populated (blocking) | pass: table above |

Open item, not a marker: the #2172 body was not readable by the planner (no shell); the implement
stage reconciles it with AC-1 to AC-11 first and adds a test for any missing criterion.
