---
type: adr
summary: "An adopted other-lane or bot PR is recorded through record-adoption.ts as a structured adopted queue marker; drainStep runs two adoption drain steps (plan, then promote-artifact) ahead of every verdict step, so the PR gets a route and a retroactive plan carried onto its branch before its first review, and V-AUTO-03 stays unwaivable"
status: accepted
review_trigger: "on a change to drainStep's adoption branch, on fork PRs becoming adoptable, or on issue-close #2143"
created: 2026-12-10
last_updated: 2026-12-10
related:
  - documentation/decisions/ADR-004-adaptive-phase-routing.md
  - documentation/decisions/ADR-021-durable-artifact-staging.md
  - documentation/decisions/ADR-069-route-flags-are-binding-at-dispatch.md
---

# ADR-084: Adopted PRs get a route and a retroactive plan before their first review

## Status

accepted — 2026-12-10, owner decision PD-26 (Option A as refined), concept approval PD-32 for issue #2141.



Parent: #2137. Sibling: #2142 (forge-sync keeps an adoption across passes). Related-doc lookup
(`scripts/doc-related.ts`) returned no hits, so `related:` is empty and there is no duplicate plan.

### What the owner needs to decide (R-003 executive summary)

- **Decision**: approve Option A (a structured `adopted` queue marker plus two adoption drain steps,
  `plan` then `promote-artifact`, that run before any verdict step), as refined in § Chosen design
  below. The alternatives are B (reactive `plan-missing` notes token) and C (re-enter the new-issue
  chain).
- **Why it needs you**: `scripts/design-aggregate.ts` returned `status: blocked` for two reasons.
  (1) `dominance`: all three scorers picked Option A, but the margin over the runner-up was 28.9%
  (primary), 25.0% (critic A) and 18.2% (critic B), all below the fixed 30% bar. (2)
  `critical-finding`: critic B tagged the draft of Option A `discriminating`/`CRITICAL` because it
  placed the adoption branch after `FOREIGN_HOLD` in `drainStep`
  (`scripts/lib/pareto-order.ts:51-52`). A lane-noted adopted entry would then stay
  `held('foreign')` forever. The refined design fixes this (§ Chosen design, item 2), but the script
  scored the draft, and the verdict is never re-derived by the planner.
- **Evidence**: four adopted PRs are parked by hand right now with
  `notes: awaiting-plan (#2141) ...`: #2131 for #2083, #2108 for #2133, #2110 for #2134 and #2111
  for #2135. For #2083, `route-artifacts.ts --phase pr` exits 1 with
  `route "plan" has no staged manifest entry`. #2133 to #2135 have no `route` at all. `drainStep`
  sends a NEEDS_CHANGES verdict to `fix-round`
  (`pareto-order.ts:58`), and `STEP_ROLES['fix-round']` is `['implementer']`
  (`scripts/lib/wave-receipt.ts:24`), so no receipt can bind the planner that would fix the gap.
- **Options**:
  1. **Approve Option A as refined** (recommended). Adds a new queue field, one new script
     (`record-adoption.ts`), one new member of `DrainWorkerStep`, a router re-route checkpoint
     `adoption`, a planner `adoption` spawn directive (not a new track) and a carry path to an
     adopted branch. It also gives #2142 the marker it needs.
  2. **Approve Option A without the `adoption` re-route checkpoint**. The router runs only for an
     entry with no route, and an existing route (for example #2083's `ui: true` at confidence 60)
     is kept. This is smaller, but #2083's retroactive plan would then emit a UI Interpretation
     Gate on a diff with no frontend files, which parks it for you anyway.
  3. **Option B**: not recommended. Its first review of every adopted PR is guaranteed to fail,
     its token lives in the `notes` slot that forge-sync rewrites, and it gives #2142 no marker.
- **Also on approval**: #2141's own route has `needs_design: true`, so implement dispatch needs a
  concept approval recorded for `(2141, 73bdeb99…ce18f)`. Its route also has
  `needs_analysis: true`, so dispatch needs a staged `analyze` entry. Neither exists yet: there is
  no `plans/issue-2141-analysis.md` and no `staged/2141/`.

## Requirements Framing

From the issue body and the recorded route (`task_type: bugfix`, `plan_mode: full`,
`needs_design`, `needs_analysis`, `docs_impact`, `security: false`, `ui: false`):

- **R1 (AC1)**: an adopted PR, whether it comes from another lane or a bot branch, gets a
  recorded route and a retroactive plan that describes the existing PR. The plan is staged and
  carried onto the adopted branch, so `route-artifacts.ts --phase pr` passes. V-AUTO-03 stays
  unwaivable: the gate is satisfied, never relaxed.
- **R2 (AC2)**: `wave-plan.ts` offers a step whose receipt binds the planner for that adoption,
  and never loops a `fix-round` that the implementer cannot satisfy.
- **R3 (AC3)**: a test takes an adopted PR with sound code to LGTM with no hand-written queue
  edits.
- **Out of scope**: forge-sync re-blocking adopted entries (#2142). This design defines the
  marker #2142 reads, so #2142 should `depends_on` #2141, or land its reader against the field
  shape fixed here.
- **Non-goals**: retroactive design, brainstorm or research for code that is already written;
  restacking or merging a foreign-named branch (see Assumption Audit A7).

## Options + Trade-off Matrix

Decision type `architecture-choice` (`design-rubric.md`): Risk 30, Maintainability 25,
Complexity 20, Reversibility 15, Consistency-with-existing-pattern 10. Scores are on a 1-5 scale,
where 5 is best. These are the primary's scores; the critics' scores are in the next section.

| Option | Risk | Maint. | Complexity | Revers. | Consistency | Weighted |
|---|---|---|---|---|---|---|
| **A**: `adopted` marker + adoption drain steps ahead of the verdict steps | 4 | 4 | 3 | 4 | 4 | 3.80 |
| **B**: reactive `plan-missing` notes token, mapped to a planner drain step | 2 | 2 | 4 | 4 | 2 | 2.70 |
| **C**: re-enter the new-issue chain (`plan` → `implement` → `review`) from `phase: handle` | 2 | 2 | 2 | 2 | 3 | 2.10 |

**Strongest alternative (B), stated before rejecting it.** B needs no new queue field and no
adoption concept. It repairs *any* PR that reaches review without a plan, adopted or not,
including one the campaign never meant to adopt. Its receipt side is free, because
`plan → planner` and `promote-artifact → implementer` already exist in `STEP_ROLES`. It is also
the smallest diff.

It is rejected for three reasons. First, the AC asks for the plan *before the first review*,
and B is reactive by construction: one review per adopted PR always fails, and the ledger gets
rows for a gap we already know about. Second, it adds a parsing judgment to `drainStep` ("are the
only BLOCKs a V-AUTO-03 plan absence?"). A misclassification would send a PR with a real BLOCK to
the planner instead of a fix-round, which weakens a gate indirectly. Third, its token rides the
single `notes` slot that forge-sync rewrites with lane holds (`applyLane`,
`scripts/lib/forge-sync.ts:325`). That is the same bug class #2142 exists to fix, and B gives
#2142 no marker. Unrouted entries (#2133 to #2135) also get no route under B.

**Why not C.** An adopted entry has `pr` set, and `drainStep` keys on `pr` (`pareto-order.ts:48`),
so C needs a `drainStep` exemption. `planWave`/`checkProposal` R5 compare the chain against
`chainFor(route)` (`scripts/lib/wave-plan.ts:86`), so C needs a signature change there too.
Resetting `phase` fights forge-sync's `advancesToReview` (`forge-sync.ts:329`), so the entry would
flap. Its `implement` step is heavy (it takes a test slot) and invites rewriting foreign code.

**ADR citations** (amendments read first, issue #775):
- **ADR-021** (staging and carry): amendment A2 says "the reviewer must not author the review
  artifact". The implementer promotes it, which is consistent with A putting the carry in the
  implementer's `promote-artifact` step. Acknowledged.
- **ADR-069** (route flags are binding at dispatch): has no `## Post-acceptance amendments`
  section. A keeps its unwaivable, fail-closed verdict untouched.

## Adversarial Evaluation

Two blind critique-only `planner` invocations scored the options with the Chosen field stripped.
They wrote no files.

| Scorer | A | B | C | Winner | Margin |
|---|---|---|---|---|---|
| primary | 3.80 | 2.70 | 2.10 | A | 28.9% |
| critic A | 3.60 | 2.70 | 2.10 | A | 25.0% |
| critic B | 3.35 | 2.70 | 1.80 | A | 18.2% |

`design-aggregate.ts` verdict: `status: blocked`, reasons `[dominance, critical-finding]`. The
aggregate received the critics' scores and every finding's `option`/`tag`/`severity` verbatim;
the finding `note` texts were abridged, and the verdict does not read them.

Synthesis (display only, never the verdict source):
- **Both critics**: A is the only option that serves #2142. B and C each carry a `CRITICAL`
  finding: B's token is lost to forge-sync note rewrites, and C's phase reset fights `drainStep`,
  V-WAVE-02 and `advancesToReview`.
- **Critic B, CRITICAL on A (accepted, fixed in the refined design)**: `FOREIGN_HOLD` precedes the
  adoption branch, so adopted lane-noted entries would never be planned. The fix: the adoption
  branch runs ahead of `FOREIGN_HOLD` for a marker whose `pr` matches the entry's `pr`, a live
  `another session:` peer hold still wins, and `adopt` clears lane holds. Forge-sync's entry
  spreads already keep unknown fields.
- **Critic B, NOTABLE (accepted)**: a planner return for an adoption changes only
  `adopted.stage`, through the script, and never `phase`. A parked re-route sets an owner-gate
  note so the planner is not re-spawned every wave. `advance` is monotonic. The push to a foreign
  branch checks the live `headRefName`, is fast-forward only, and aborts if the branch moved or
  the PR is no longer open. V-BRANCH-03 gets an explicit adopted-branch exemption.
- **Critic A, NOTABLE (accepted)**: `plan` becomes a member of both `DrainWorkerStep` and
  `ChainStep`, so the exhaustiveness tests in `wave-shape.test.ts` need updating.

## Chosen design (Option A, refined after critique; approved by the owner, PD-26)

1. **Marker.** Add an optional queue field
   `adopted: { pr: number, head_ref: string, at: ISO8601, stage: "plan" | "carry" | "done", plan_attempts?: number }`
   (`queue-dag.md` § Per-issue fields; `QueueIssue` in `scripts/lib/campaign-status/types.ts`).
   It is written only by the new `scripts/record-adoption.ts` (shaped like `record-route.ts`: it
   uses `installStateFile`, the orchestrator stays the single writer, and exit codes are
   0/1/2).
   - `adopt --campaign-dir <abs> --issue N --pr P --head-ref R --pr-file <gh pr view json>`
     refuses a cross-repository (fork) PR, a closed or merged PR, an entry that is absent, and a
     live `another session:` peer hold. It sets `pr: P` and `adopted{stage: plan}`, and clears a
     lane, `open PR:` or `awaiting-plan` note. #2142's forge-sync then honours the marker.
   - `advance --to carry` checks that the staged manifest has a valid `plan` entry
     (`dispatchGaps(['plan'], manifest)` is empty) and that the route is recorded with no park or
     thinking flags.
   - `advance --to done --diff-file <changed files>` checks that `checkRouteArtifacts` returns no
     gaps.
   - `advance` is monotonic (plan → carry → done) and refuses to move backwards.
   - The checks read files, never a worker's claim (V-UNFALSIFIABLE-01: the producer is not the
     checker).
2. **Drain step.** In `drainStep`, insert one branch after `if (issue.dispatch) return held('running')`,
   before `FOREIGN_HOLD`. When `adopted.pr === pr`, `stage !== 'done'`, the PR is open and the
   notes carry no `another session:` hold, return
   `worker(stage === 'plan' ? 'plan' : 'promote-artifact', 'light')`. Owner and trunk gates in
   `notes` still win: inside the branch, a matching `OWNER_GATE` or `TRUNK_GATE` returns
   `held('owner')` or `held('trunk-fix')` before the worker step. Only the lane and `open PR:`
   holds are overridden by the marker.
   - Add `'plan'` to `DrainWorkerStep` (`scripts/lib/wave-shape.ts:5`). `STEP_WEIGHT`,
     `STEP_ROLES` and R5 need no edit, and the receipt binds `planner` through the existing
     `plan → planner` row.
   - A verdict-based `review` or `fix-round` is never offered before the plan is carried, which
     closes R2's loop.
3. **Route.** Before spawning the planner, the plan unit runs the router at a new re-route
   checkpoint, `adoption` (`router.md` checkpoint table). The router is never receipt-bound. Its
   evidence includes the PR's changed-file list, and it bumps `route.revision`. The orchestrator
   records the route with `record-route.ts`.
   - If the route has a park flag, or any of `needs_design`, `needs_brainstorm`,
     `needs_research`, `needs_investigation` or `needs_analysis`, the orchestrator parks it
     through `askOrPark()` (`awaiting-owner-on-return`, an owner gate) and spawns no planner. A
     retroactive design of already-written code would be a rubber stamp.
   - This keeps `promisedRoutes` equal to `['plan']`, so the honest artifact set is exactly one
     plan.
4. **Planner.** Add an `adoption: {pr, head_ref}` spawn directive to `planner.md`. It modifies the
   Quick or Standard track; it is not a sixth track, so the ADR-004 Accretion Guard does not
   fire. The plan:
   - describes the existing diff;
   - sets Touch-Paths to the PR's source files, plus the generated-trees phrase;
   - stamps `plan_base_commit` as the PR's merge-base with the target branch, and adds
     `adopted_pr: P` to the frontmatter;
   - maps each issue AC to a test in the PR, or lists it as a task when the PR lacks it. A later
     review NEEDS_CHANGES is then satisfiable, because the fix-round has a plan.
   It stages through the normal durable plan staging (Step 7). A `blocked` return parks the
   entry (`awaiting-plan-approval`). `plan_attempts` reaching 2 also parks it, so a failing
   planner never respawns without bound.
5. **Carry.** `promote-artifact` on an adopted entry at `stage: carry` runs § Carry Staged
   Artifacts in a worktree checked out at `origin/<head_ref>`:
   - first re-read the live `headRefName` and the open state;
   - commit, then push `HEAD:<head_ref>` fast-forward only;
   - abort if the remote tip moved since checkout;
   - never force-push.
   The adopted-entry branch goes in gate module 11 (`gate-modules/11-promote-review-artifact.md`).
   Review-artifact promotion is unchanged. `phase-implement.md`'s V-BRANCH-03 checklist accepts
   `adopted.head_ref`.
6. **Review.** After `advance --to done`, `drainStep` falls through to the existing verdict table
   (review → fix-round → ... → merge-gate). If a bot later force-pushes away the carried plan,
   `--phase pr` fails again. The fix-round implementer re-carries as part of its normal Carry
   Staged Artifacts step, and the plan exists, so there is no loop.
7. **Playbook.** `phase-catchup.md` gains § Adopting another lane's PR. When the owner decides to
   adopt (recorded with `campaign-record.ts decision`), run `record-adoption.ts adopt`, then let
   the wave pick up the entry. The four hand-parked entries migrate through that command, not
   through hand edits.

## Component Decomposition

The design is multi-component: it adds a new boundary between the adoption recorder and the
scheduler, and between the planner and the foreign-branch carry.

| Component | Responsibility |
|---|---|
| `scripts/record-adoption.ts` + `scripts/lib/record-adoption.ts` | Sole writer of `adopted`; checks the inputs of each stage transition |
| `scripts/lib/pareto-order.ts` `drainStep` | Maps `adopted.stage` to the next drain worker step |
| `scripts/lib/wave-shape.ts` | Adds `'plan'` to `DrainWorkerStep` |
| `router.md` | `adoption` re-route checkpoint (PR diff as evidence) |
| `planner.md` | `adoption` directive: a retroactive Quick or Standard plan |
| `gate-modules/11-promote-review-artifact.md` / implementer | Carry onto `origin/<head_ref>` |
| `route-artifacts.ts` | Unchanged; still unwaivable |

```mermaid
flowchart LR
  O[owner decision] --> RA[record-adoption.ts adopt]
  RA --> Q[(queue.json adopted.stage=plan)]
  Q --> DS[drainStep -> plan]
  DS --> WP[wave-plan.ts check -> receipt binds planner]
  WP --> RT[router: adoption checkpoint] --> RR[record-route.ts]
  RR -->|thinking/park flags| PK[askOrPark: owner]
  RR --> PL[planner adoption directive -> staged plan]
  PL --> AV1[record-adoption.ts advance --to carry]
  AV1 --> DS2[drainStep -> promote-artifact]
  DS2 --> IM[implementer: carry on origin/head_ref, ff push]
  IM --> AV2[record-adoption.ts advance --to done]
  AV2 --> RV[review -> route-artifacts --phase pr passes]
```

## Design Principles Validation

| Axis | Score | Justification |
|---|---|---|
| SRP | ✓ | Recording, scheduling, planning and carrying each stay with their existing owners; the new script only records and checks transitions |
| OCP | ✓ | `drainStep` gains one guarded branch, and the existing step kinds and roles are extended by data |
| DIP | ~ | `record-adoption.ts` reads the manifest and diff files directly, as `route-artifacts.ts` does; there is no injected abstraction, which matches the local pattern |
| DRY | ✓ | Reuses `dispatchGaps`, `checkRouteArtifacts`, `installStateFile`, `record-route.ts`, carry-staged-artifacts and `STEP_ROLES` (V-INT-02) |
| KISS | ~ | A three-state stage machine is the smallest that orders plan before carry before review, using queue state alone |
| YAGNI | ✓ | No retroactive design, research or brainstorm path; those park for the owner |
| Pattern | ✓ | Mirrors the `record-route.ts` single-writer script and the existing drain-token-to-worker-step table |

## Refactoring Impact Analysis

| Consumer (file:line) | Class | Note |
|---|---|---|
| `scripts/lib/pareto-order.ts:47` `drainStep` | TRANSPARENT | The new branch fires only when `adopted.pr === pr` |
| `scripts/lib/wave-shape.ts:5` `DrainWorkerStep` | TRANSPARENT | Adds `'plan'`; `STEP_WEIGHT` already keys it |
| `scripts/lib/wave-receipt.ts:15` `STEP_ROLES` | TRANSPARENT | `plan → planner` and `promote-artifact → implementer` already exist |
| `scripts/lib/wave-plan.ts:86` R5 | TRANSPARENT | Drain units carry `chain: [step]` |
| `scripts/lib/roadmap/render.ts:51` | TRANSPARENT | Prints `drain: plan` generically |
| `scripts/lib/campaign-status/roadmap-row.ts:43` | TRANSPARENT | Prints `#N plan` |
| `scripts/lib/forge-sync.ts:324-337` | TRANSPARENT | Spreads keep `adopted`; closed-unmerged nulls `pr`, so a stale marker is inert |
| `scripts/lib/state-write-guard.ts` (V-WAVE-02) | TRANSPARENT | Stage writes touch no stamp, status or phase |
| `scripts/lib/campaign-status/types.ts` `QueueIssue` | TRANSPARENT | Optional field |
| `gate-modules/11-promote-review-artifact.md` | TRANSPARENT | Adds a branch; review promotion unchanged |
| `scripts/lib/stack-merge.ts` `assertOwnedBranch` | TRANSPARENT | Not touched by this ADR; #2143 later made it accept the `head_ref` of a live marker (see A7) |

No BREAKING consumers.

## Assumption Audit

| # | Assumption | Mark | Note |
|---|---|---|---|
| A1 | Adopted PRs are same-repo branches the campaign can push to | ~ | True for #2131 (`antigravity/issue-2083`) and #2108 (a `stitch/...` bot branch, `isCrossRepository: false`); forks are refused at `adopt` |
| A2 | A bot will not force-push over the carry commit | ◐ | Not guaranteed. This is mitigated, not prevented: a later fix-round re-carries (item 6) |
| A3 | The router can produce a no-thinking-flag route for already-written code | ~ | #2083's current route has no thinking flags; the `adoption` checkpoint is new router behaviour |
| A4 | An `adoption` directive is not a new planner track under the ADR-004 Accretion Guard | ~ | Contestable. It reuses the Quick and Standard templates unchanged and only changes the input |
| A5 | `drainStep` stays a pure function of the queue | ✓ | Stage lives in the queue; files are read only by `record-adoption.ts` |
| A6 | V-AUTO-03 is unchanged | ✓ | No edit to `route-artifacts.ts` or `lib/route-artifacts.ts` |
| A7 | An adopted PR can merge once LGTM | ◐ | `assertOwnedBranch` (`stack-merge.ts:137`) refuses replay-merge pushes to a foreign branch, so restacking an adopted PR under R-005 would fail with `unowned`. This is outside the AC (which stops at LGTM); resolved by #2143, which accepts the `head_ref` of a live marker |
| A8 | #2142 will read `adopted` rather than its own marker | ~ | Needs a `depends_on` edge or coordination; otherwise two markers would exist (V-INT-04) |

## Gate

- `autonomy.design_autonomy`: absent from config, so it resolves to the default `true`
  (`config-template.md:62`).
- `design-aggregate.ts` verdict: **`status: blocked`**, `winner: null`, reasons
  `[dominance, critical-finding]`. The scorer winners were all Option A, with margins of 28.9%,
  25.0% and 18.2%.
- Result: blocked pending an owner decision (`design_pending_approval`). No ADR, INDEX row or
  ARCHITECTURE bullet is staged, because staging runs only on `ready` or on
  `resume_context: design_approved`.
- On approval, a planner spawned with `resume_context: design_approved` promotes this note
  verbatim to `ADR-084-adopted-pr-route-and-retroactive-plan.md`. 084 is the next free number;
  re-check it at promotion time. That spawn also stages the INDEX row.
- Cross-Cutting Heuristic preview: Breadth is yes (scheduler, router, planner, implementer and
  forge-sync), Enforcement stakes are yes (V-AUTO-03, V-WAVE-02) and Foreclosure is yes (it rules
  out hand-edited adoptions). That is 3 of 3, so the Active Constraints bullet would be staged at
  promotion: `- Record a PR adoption only through record-adoption.ts; an adopted PR is reviewed
  only after its retroactive plan is carried (ADR-084)`.
- Rulings ledger revision 9 has no conflicts: R-003 is satisfied by the summary above, and R-005
  is the reason A7 needs the follow-up.
- **Owner decision (2026-12-10)**: Option A as refined approved (PD-26); concept approval PD-32
  recorded for `(2141, 73bdeb99…ce18f)`. Promoted verbatim from `.blackhole/plans/issue-2141-design.md`
  with `resume_context: design_approved`; `design-aggregate.ts` was not re-run.
