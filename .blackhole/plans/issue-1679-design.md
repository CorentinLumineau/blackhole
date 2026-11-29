---
type: design
status: draft
issue: 1679
created: 2026-11-29
last_updated: 2026-11-29
summary: Milestone-sized PRs for Blackhole. A deterministic grouping script, a revert-unit split rule, one plan and one per-criterion review per PR, all behind a regression net that ships first.
---

# Issue #1679: milestone PRs (grouping, epic split, regression net)

Judge's synthesis of three independent designs. The owner rules are binding inputs: finish
started work before starting new (WIP), split only on concerns that would be reverted
separately, layered work ships as stacked PRs, bugs first then Pareto order, and owner pins win.

## 1. Scores

Scale 1 (poor) to 5 (best).

| Criterion | A: scored script (`group-select.ts`) | B: planner-owned milestones | C: regression net first |
|---|---|---|---|
| (a) fewer, fuller PRs, Mercure milestone parity | 5 | 5 | 3 |
| (b) regression safety | 4 | 3 | 5 |
| (c) cost and reuse of existing code | 5 | 2 | 4 |
| (d) testability | 5 | 3 | 5 |
| (e) fit with the owner rules | 4 | 4 | 5 |
| **Total** | **23** | **17** | **22** |

**Winner: A.** It treats `orderIssues`/`selectBatch` (`scripts/lib/pareto-order.ts:46,75`) as the
only ordering source and adds grouping as a greedy pass over that order, so pins and bug-first
keep working without any new rule. It reuses the overlap helpers (`touchPathsOverlap`,
`globsMatchFiles` in `scripts/lib/stack-parent.ts:44-59`, `withoutRegenerated`/`REGENERATED_PATHS`
in `scripts/lib/stack-overlap.ts`), the plan path, the stacking code and the review-artifact
validator. Each grouping decision is a pure function with a golden fixture. `mode: issue` returns
singleton groups, which is today's behaviour exactly.

**Runner-up: C. The strongest case for it.** The owner named a stronger CI as a *prerequisite*,
and C is the only design that makes it one mechanically. Milestone mode cannot act until the net
exists and the consumer gate can verify a group. C sizes a group by what the gate can prove in its
time budget, so one frontend issue cannot turn a T1 group into a 45-minute e2e PR. It also runs
grouping in shadow mode first, so the affinity weights are measured on real queues before they
dispatch anything. A's weights are hand-tuned, and nothing validates them before they act.

**Why C still loses.** Its default stays `issue` until a late milestone. That delivers least on
what the owner asked for (fewer PRs) and contradicts the issue's `default: milestone`. Its
affinity table is coarser than A's: no min-affinity linkage, no pin-dilution veto, no post-plan
re-score. Its tier map adds a second sizing model that every consumer must configure. The
synthesis takes C's safety mechanisms (net first, shadow, readiness gate, tier-promotion veto,
per-issue commits, escape-rate metric) and keeps A's engine.

**B rejected.** B's planner sees the code and the acceptance criteria, so it can judge a cluster
better than a weight table can. That is its strongest point. But it lets an LLM decide the PR
unit: two runs give different units, and a size estimate that the planner writes for its own
plan can pass its own budget. B also adds a `queue.units` schema that every `queue.json` reader
would have to learn (forge-sync, status, merge-next, stack-parent, pareto-order). Three of its
ideas are grafted below: the planner may shrink a group but never grow it, the body-hash cache,
and detaching an issue whose criterion fails instead of blocking the whole PR.

## 2. Synthesized design

### 2.1 Grouping (deterministic, script-owned)

New pure module `scripts/lib/group-select.ts` and CLI `scripts/group-order.ts`, siblings of
`pareto-order.ts`. The orchestrator calls the CLI at `queue-dag.md` Step 5 in place of "take up to
`parallel_max` issues". No agent scores.

1. **Order.** `orderIssues` ranks the current wave's ready set: owner pins (`user_queue_order`),
   then stored Pareto priority, effort and age. The rank is not changed.
2. **Seed.** The first issue of that order seeds group 1. Each next unassigned issue seeds the
   next group. `parallel_max` counts groups.
3. **Hard vetoes.** A veto forces the score to minus infinity, so no weight can outvote it:
   - Two members have different `revert_unit` tags (§2.2).
   - A bug and a feature, unless both share a declared root cause. A bug is never delayed behind
     a feature.
   - More than one `migration_slot` holder in a group.
   - A pinned issue would join an unpinned seed. A pin seeds its own group and can absorb
     unpinned issues, never the reverse.
   - Different target base or stack parent, a different `package_root`, or different
     `security_review_required`.
   - A member routed `needs_clarification`, `needs_design` or `needs_brainstorm`, or parked
     `awaiting-*`.
   - A `depends_on` edge to an unmerged issue outside the group.
   - **Tier promotion** (from C), only when the consumer declares `gate_tiers`: the join would
     move the group to a stricter consumer gate tier than the seed alone triggers.
4. **Affinity.** Pair score with integer weights, overridable under `pr_sizing.weights`:

   | Signal | Weight |
   |---|---|
   | Same `milestone_plan_id` (an owner-approved milestone, §2.2) | +60 |
   | Shared root cause (route `shared_root_cause` or a "Same root cause as #N" body line) | +50 |
   | Same `epic_parent` | +40 |
   | Touch-path overlap on real paths, after `withoutRegenerated`, generated paths and config `default_touch_paths` are dropped; plan Touch-Paths when a plan exists | +30 |
   | Same forge `milestone` | +25 |
   | `depends_on` edge inside the group | +20 |
   | Same `area:` or `app:` label | +10 |
   | Same `task_type` | +5 |

5. **Linkage.** A candidate joins only when its maximum pair score to a member is at least
   `join_threshold` (default 40) and its mean score to the members is at least `mean_threshold`
   (default 25). One weak edge never glues unrelated work together.
6. **Budget.** The sum of estimated hand-written changed lines stays at or below `max_loc`
   (default 600). Plan `est_loc` is used when a plan exists. Otherwise the estimate comes from the
   size label (xs 30, s 80, m 200, l 400, xl 800). Generated output, regenerated paths, lockfiles
   and snapshots are excluded. Further caps: `max_files` 12, `max_issues` 5, `max_criteria` 12
   (the review-cost driver, from C), `max_domains` 3. A candidate that does not fit returns to the
   ready set. It is never truncated.
7. **WIP.** The group is the WIP unit. A started group (any member past `plan`) is finished before
   a new group of the same epic seeds. A new member may join a group only while that group is at
   `handle` or `plan` and the budget holds.
8. **Output and audit.** The CLI returns
   `[{group_id, lead, members, closes, score_table, loc_estimate, tier, rejected:[{n, reason}]}]`.
   The orchestrator writes `group_id`, `group_lead` and `group_members` into `queue.json` through
   `state-write-guard`. The score table is saved to `.blackhole/plans/group-<lead>-affinity.json`.
   A `GROUP <id>: [...] reason=...` line goes to the campaign log. Group decisions are cached by
   `computeBodyHash` (`scripts/lib/body-hash.ts`) over the members, so an edited body re-scores.
9. **Shadow** (from C). While the effective mode is `issue` (§2.6), the CLI still computes groups
   and logs them, and dispatch stays singleton. The weights are calibrated on real queues before
   they act.

Ordering stays in one place: no second sort exists. A bug seed may absorb same-root-cause bugs and
the docs or test children of the same epic, never a feature.

### 2.2 Epic to milestones and the looser split rule

**Split rule (one SSOT).** A pure `scripts/lib/split-decision.ts` implements `needs_split` from
structured route inputs. Its constants are the only copy, and the docs cite them.

- The router emits `route.revert_units: string[]`, short tags such as `schema`, `api`,
  `ui:cashflow` or `security`. `needs_split` is true only when there are two or more distinct
  revert units after layers are merged, or when the body declares phases with an independent ship
  order.
- Size, LOC, file count and domain count never set `needs_split`.
  `issue-splitting.md` drops the ">1 day / >~400 LOC", "`size:m` spans 3+ domains" and "schema +
  UI + lib would be huge" rows. The last becomes a stacked-milestone note. `epic-orchestration.md`
  section 1 stops treating `size:l`/`size:xl` as epic-shaped. Size raises `needs_analysis` only.
- Low confidence on an issue with acceptance criteria and a single revert-unit tag resolves to
  `false`, not to the old cautious `true`. Other low-confidence cases first run a cheap
  local-analyze scan (the pattern of the router's plan-mode confidence boost) and open a split
  gate only if the scan finds two concerns.

**Who decides.** The planner proposes, `scripts/lib/milestone-plan.ts` validates, and the owner
approves at the existing epic PO gate (`epic-orchestration.md` section 3). The card now shows one
row per milestone (goal, closes, est_loc, stacked_on) instead of one row per child. No new gate.

**Plan shape.** `.blackhole/plans/epic-<N>-milestones.md` holds one row per milestone:
`milestone_id`, a one-sentence goal, `issues[]` (existing children mapped in) or new child specs,
`revert_unit`, `depends_on_milestone`, `layer` (schema, lib, ui or none), `est_loc`, and the
epic criterion ids it closes. `milestone-plan.ts` checks:

- Every epic criterion appears in exactly one milestone.
- Each milestone has exactly one revert unit.
- Layers form a DAG.
- A milestone holds at most one migration.
- An oversize single-concern milestone is split by layer into stacked milestones, never into
  arbitrary halves.

**Children.** Existing children are re-attached through `milestone_plan_id`, which scores +60 in
grouping, so an approved milestone becomes one group automatically. A child issue is filed only
when a milestone has no existing home. Epic grouping and ready-set grouping run on the same engine.

**Stacking.** Reused verbatim. `depends_on_milestone` maps to `depends_on`, and the existing
Step 3/3b overlap logic (`stacked_on`, `parent_branch`, `Part of #N` then `Closes` after retarget,
`stack-check.ts`) stacks layered milestones. No new stacking code. `STACK_DEPTH_CAP` (4) still
applies. Epic closure (section 6) closes the parent when every milestone has merged.

### 2.3 One plan per PR

Plans keep their path: `plans/issue-<lead>.md`, so `planTargetPath`, `planTouchPaths` and
`withPlanTouchPaths` keep working.

- **Frontmatter:** `group: {lead, members, revert_unit, est_loc, affinity_file}`.
- **`## Issues`** (required when the group has more than one member): one `### #N <title>` block
  per closed issue, its criteria as `#N.k` (1-based), the task that satisfies each criterion, and
  a **test map** row per criterion. The row gives the test path and tag in the consumer's format
  (`pr_sizing.ac_tag_pattern`, for example the monorepo's `[US-XX-NN#k]`), and the tier.
- **`## Touch-Paths`** is the union, so the overlap and stacking readers need no change.
- **Consumer trailers.** The plan carries `Story:` and `Changelog:` per issue, so one PR can name
  several stories.
- **Quality gate.** `planner.md` step 8 extends the existing `scripts/plan-quality-gate.ts`. It
  does not add a second CLI. The new check `issue_coverage` passes when every member has a
  criterion, every criterion maps to a task, and every criterion has a test-map row.

**`scripts/group-check.ts`** runs after the planner returns and before implement. It re-scores the
group with the plan's real Touch-Paths and returns one of three verdicts:

- `ok`.
- `demote:[n]`: a member's affinity fell below the threshold, its revert unit differs, or the
  group is over budget. The demoted members return to the ready set and their plan blocks are
  dropped. The planner is not re-run.
- `refuse`: a concern mix with no clean seam. The group dissolves to singletons and a ledger entry
  is written.

The planner may shrink a group but never grow it. Only the script adds members.

**Implementer.** One logical commit per member issue, each with an `Issue: #N` trailer, so a
split, a detach or a revert is a mechanical commit range. A script generates the PR body from
`group_members`: `Closes #a, #b, #c` plus per-issue revert instructions. `pr-lint.sh` requires the
exact member set.

### 2.4 Review

`reviewer.md` gets a **Group Review Contract**, loaded when the plan has more than one member.

1. A script, `scripts/check-ac-coverage.ts`, matches each plan criterion against the tags found in
   the diff or already on trunk. It emits the criterion table first. It reads the consumer tag
   format and does not reimplement the consumer's own gate (monorepo `story-coverage.ts`).
2. The reviewer judges only two things: the unmapped rows, and whether each mapped test really
   asserts its criterion. It returns a per-issue verdict, which extends Objective Fulfillment to
   N issues.
3. New V-codes, all BLOCK unless noted. Severity is fixed in `blackhole-vcodes.md`:
   - **V-GROUP-01:** a diff hunk outside the union of declared Touch-Paths (an unaccounted diff).
   - **V-GROUP-02:** a `Closes` criterion with no proof.
   - **V-GROUP-03:** the diff mixes revert units.
   - **V-GROUP-04 (WARN):** the actual diff size is over budget. It is re-measured from the diff,
     not taken from the plan's estimate (from B).
4. `check-review-artifact.ts` (with `merge-gate/review-artifact.ts`) refuses LGTM on a group
   review artifact without a complete per-criterion table.
5. **Detach, don't block** (from B). When one member fails V-GROUP-02 or V-GROUP-03, the
   orchestrator cherry-picks that member's commits off, returns it to the ready set with a ledger
   entry, edits the PR body, and keeps the clean members. No issue closes unproven.
6. Recheck rounds stay interdiff-only (`review-core.md`), plus the full-diff per-criterion table.

### 2.5 Regression net (CI)

The net has two layers, kept separate. The net is milestone 1, before any behaviour changes.

**A. Blackhole's own CI** (`verify.yml`, still the one required check, already runs `bun run test`
and `bun run verify`):

1. **Unit fixtures** for each pure module, in the style of `pareto-order.test.ts`:
   `group-select.test.ts`, `split-decision.test.ts`, `milestone-plan.test.ts`,
   `group-check.test.ts`, `check-ac-coverage.test.ts`. Goldens live under
   `tests/fixtures/grouping/`. Required cases:
   - Two ready issues sharing an epic form one group (#1679 acceptance).
   - Two issues sharing only a default touch path form two groups.
   - A shared root cause beats size.
   - A revert-unit mismatch vetoes the group.
   - Budget overflow rejects the third member.
   - A pin is never diluted.
   - Bug-first order is unchanged.
   - At most one migration per group.
   - The tier-promotion veto holds.
   - WIP: a started group finishes first.
   - Determinism: shuffled input gives the same groups.
   - Property tests: no group exceeds the budget, and `mode: issue` equals today's `selectBatch`
     output on every existing pareto-order fixture.
2. **Router pin:** a `size:xl` issue with a single revert unit gives `needs_split: false`, and a
   two-concern issue gives `true` (#1679 acceptance).
3. **Scenario harness: the #1244 tier 1 slice only.** A fake forge shim, scripted worker returns,
   and golden `queue.json`, ledger and status files. No LLM; it runs in seconds per PR.
   Scenarios, added in the milestone that builds each behaviour:
   - Group dispatch gives one PR with `Closes #a, #b`.
   - Demotion after the plan re-score.
   - An epic gives a milestone plan and then stacked PRs.
   - A review with a missing criterion row is refused, and the failing member is detached.
   - A mixed-concern refusal.
   - Stacked-child replay after the parent merges.
4. **Docs-contract test**, modelled on `scripts/stack-docs-contract.test.ts`. It fails when
   `issue-splitting.md`, `queue-dag.md` Step 5, `router.md` or `config-template.md` disagree with
   the `pr_sizing` keys or the `split-decision.ts` constants.
5. **Live smoke (#1244 tier 2):** a release gate, not a per-PR check. Three seeded issues, two of
   them related, must give two PRs, one of which closes two issues.

**B. Consumer CI contract** (the monorepo epic #6110; Blackhole reads this gate and never
reimplements it):

1. Every criterion a group PR closes has a tagged test. The plan, then the review, check this
   before the consumer ratchet sees the PR.
2. A diff-aware gate: a group PR (label `blackhole:group`) runs the affected-test closure and the
   e2e tag of each story it touches, not only the fast subset. This is requested as a #6110 child
   issue, not Blackhole code.
3. Base-drift refusal works per group PR (monorepo I-1). A group PR lives longer, so the drift risk
   rises.
4. **Batched merge verification** means *the group is the batch*: one PR, verified once. A stack
   of group PRs merges parent first with the existing replay (`merge-gate.md` section 7) and one
   post-merge `main-verify`. A merge queue that batches many PRs behind one run is a non-goal.
5. Gates are never lowered. Bigger PRs only add checks.

**Escape-rate metric** (from C). The findings ledger and status page record post-merge reds per
group size and members per PR. That data, not taste, retunes `max_loc` and `max_issues`.

### 2.6 Readiness and rollout

The template default is `mode: milestone`, as the issue asks. The **effective** mode is decided by
`scripts/doctor.ts`, which gains a `pr_sizing` check:

- **Effective mode `milestone`** requires three things: Blackhole's net present (harness and
  fixtures), the consumer declaring `consumer_gate_ready: true`, and the doctor detecting the tag
  convention and an affected-test lane.
- **Otherwise** the effective mode is `issue`, with shadow grouping logged. The doctor prints why.
- **T1-only consumer:** `gate_tiers` is declared but has no T2 lane, so `max_issues` is capped at 2.
- **Rollback:** set `mode: issue`. Dispatch is then identical to today's.

## 3. Config surface (`config-template.md`, `wave_scheduling.pr_sizing`)

```json
"wave_scheduling": {
  "pr_sizing": {
    "mode": "milestone",
    "consumer_gate_ready": false,
    "max_loc": 600,
    "max_files": 12,
    "max_issues": 5,
    "max_criteria": 12,
    "max_domains": 3,
    "join_threshold": 40,
    "mean_threshold": 25,
    "weights": {
      "milestone_plan": 60, "root_cause": 50, "epic": 40, "touch_paths": 30,
      "forge_milestone": 25, "depends_on": 20, "area_label": 10, "task_type": 5
    },
    "size_loc": { "xs": 30, "s": 80, "m": 200, "l": 400, "xl": 800 },
    "ac_tag_pattern": null,
    "gate_tiers": null
  }
}
```

| Key | Meaning |
|---|---|
| `mode` | `milestone` or `issue`. The effective mode resolves to `issue` until the doctor's `pr_sizing` check passes (§2.6). Absent block means `issue`. |
| `consumer_gate_ready` | Consumer-declared: its CI meets the §2.5 B contract. |
| `max_*` | Group budget. Hand-written lines only; generated, regenerated and lockfile paths are excluded. |
| `join_threshold`, `mean_threshold` | Linkage thresholds (§2.1, step 5). |
| `weights`, `size_loc` | Affinity weights and pre-plan LOC estimates. Wrong types throw with the key path. |
| `ac_tag_pattern` | The consumer's criterion tag regex, for example monorepo `\[US-[A-Z]+-\d+#\d+\]`. `null` checks only the plan test map. |
| `gate_tiers` | Optional: path globs per consumer tier. Enables the tier-promotion veto and the T1-only cap. |

Every key is registered in the config-registration fixture and `state-write-guard` in milestone 1.
New queue fields (`group_id`, `group_lead`, `group_members`, `milestone_plan_id`) and new route
fields (`revert_units`, `shared_root_cause`) are registered there too, or the guard refuses the
writes.

## 4. Delivery milestones (one PR each, net first)

1. **M1: Regression net and config, no behaviour change.**
   - The #1244 tier 1 slice: fake forge shim, scenario runner, and a golden for today's singleton
     dispatch.
   - `pr_sizing` config, queue and route fields registered.
   - The doctor `pr_sizing` check.
   - The docs-contract test skeleton.
   - The scenarios that later milestones fill in are added as expected-fail placeholders.
   - Exit: `verify.yml` is green within its current time budget.
2. **M2: Grouping engine, in shadow.** `group-select.ts`, `group-order.ts`, the affinity table,
   vetoes, linkage, budget and WIP rules, the score-table artifact and the body-hash cache, wired
   at Step 5. It logs `GROUP` lines and still dispatches singletons. It also brings the full
   fixture suite, including the `mode: issue` equivalence property test, and the Step 5 docs in
   `queue-dag.md` and `config-template.md`.
3. **M3: Group plan and gate.**
   - The `## Issues` section with `#N.k` criteria and the test map.
   - `issue_coverage` in `plan-quality-gate.ts`.
   - `group-check.ts` (re-score, demote, refuse).
   - Logical commits per issue, the PR-body generator, and the exact-Closes check in `pr-lint.sh`.
4. **M4: Group review, then activation.**
   - The Group Review Contract, `check-ac-coverage.ts`, V-GROUP-01..04, and the
     `check-review-artifact.ts` extension.
   - The detach flow.
   - The grouping scenarios go from expected-fail to green.
   - Groups dispatch when the doctor passes.
5. **M5: Epic to milestones and the looser split.**
   - `split-decision.ts`, router `revert_units` and `needs_split`, and the router pin test.
   - `issue-splitting.md` and `epic-orchestration.md` rewritten.
   - `milestone-plan.ts`, the planner epic output, and the PO card showing milestones.
   - Children re-attached through `milestone_plan_id`.
   - The scenario: an epic gives stacked milestone PRs.

   This lands after M4 so that a bigger single-concern issue already meets per-criterion review
   and the budget.
6. **M6: Consumer contract, batched merge and default on.**
   - The consumer CI contract doc, plus #6110 child issues for the diff-aware group gate and
     per-group base drift.
   - Stack-tip single verification in `merge-gate.md`.
   - The escape-rate metric on the ledger and status page.
   - The tier 2 live smoke as a release gate.
   - The monorepo sets `consumer_gate_ready: true` only after its #6110 lanes are green, and the
     effective mode becomes `milestone`.

## 5. Non-goals

- No merge queue that batches several PRs behind one verification run. The group is the batch,
  consistent with the monorepo's dropped merge queue.
- No lowering of any consumer or Blackhole gate. Grouping only adds checks.
- No LLM-decided grouping or splitting. Agents supply only tags (`revert_units`,
  `shared_root_cause`) and judge criterion evidence. Scripts decide.
- No new stacking, overlap or ordering code. Existing modules are reused.
- No second criterion-tag parser. The consumer gate stays authoritative.
- No change to Pareto scoring, owner-pin semantics or the epic closure rules.
- No implementation of the monorepo #6110 lanes inside Blackhole. Those issues own that work.
- Not the full #1244 epic. Only the tier 1 slice this design needs, and tier 2 as a release gate.

## 6. Risks

| Risk | Mitigation |
|---|---|
| Before planning, touch paths are mostly defaults, so early groups lean on weaker signals | `group-check.ts` re-scores after planning; demotion is cheap (per-issue plan blocks, no planner re-run) |
| Hand-tuned weights | Shadow mode in M2, persisted score tables, the escape-rate metric, `mode: issue` rollback |
| A bad member costs a whole review round | Vetoes, two-threshold linkage, per-issue commits, detach instead of block |
| Revert-unit tags are LLM judgement and may under-split | V-GROUP-03 at review and the one-revert-unit check in `milestone-plan.ts` are the backstops |
| Bigger PRs on a weak consumer CI | Effective mode gated by the doctor and `consumer_gate_ready`; T1-only cap of 2 |
| Longer-lived PRs hit base drift and stack depth (`STACK_DEPTH_CAP` 4) | Budget keeps groups short-lived; monorepo I-1; one rebase before merge |
| Schema churn (queue, route, config fields) | Registered in M1 before any writer exists |
| #1244 slips | M1 limits it to the shim and runner; the unit fixtures alone still pin every decision |
| Owner gates: this design needs concept approval, and monorepo workflow files need `owner-approved` | Concept gate before M1; consumer changes go through #6110 issues |

## Story impact

Blackhole has no user-story catalog. In the monorepo this design touches no `US-XX-NN`
acceptance criteria. Its PRs carry `Story: none`.
