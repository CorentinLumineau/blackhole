---
type: adr
summary: "One land command checks, merges and finishes a pull request: a read-only gate list, one merge call pinned to the checked commit, intent written before the merge, and resume driven by what the forge says landed; the merge train calls the same engine, prose keeps only judgment, and growing the train or splitting into three commands are rejected"
status: accepted
review_trigger: "on a change to the merge protocol, a forge merge endpoint, or the land exit codes"
created: 2026-12-28
last_updated: 2026-12-28
decision_kind: architecture
related:
  - documentation/audits/analysis-over-engineering.md
  - documentation/decisions/ADR-005-pr-merge-gate-dependency-ordering.md
  - documentation/decisions/ADR-021-durable-artifact-staging.md
  - documentation/decisions/ADR-026-actionman-workclaude-merge-ready-gate.md
  - documentation/decisions/ADR-051-stacking-only-overlap-strategy.md
  - documentation/decisions/ADR-146-async-ci-mode.md
---

# ADR-147: One command lands a pull request

## Status

accepted. The owner chose the approach and the component boundaries on 2026-12-28. Nothing is implemented.

## Context

Merging one pull request is a 19-step procedure in `phase-loop.md` § Merge protocol and `merge-gate.md`, 112 KB together and
edited 81 times in 30 days. The orchestrator model runs about 15 scripts in order, reads their exit codes, types the merge
command and writes `queue.json` itself. `phase-loop.md` says it plainly: the order of the steps, LGTM, the holds and the merge
risk verdict "bind only because the orchestrator follows this file".

What the code already gives, at `d784c5432`:

| Piece | State |
|-------|-------|
| Most gates | A library function exists behind the script |
| Hold, ordering and batch wait (`mergeEligible`) | In code: `prHolds` in `scripts/lib/pr-drain.ts` and `scripts/lib/merge-next.ts`. No merge call enforces them |
| External review verdict (`pipelineVerdict`) | Forge sync records the facts and `reviewVerdict` reads the label; matching them to the head commit is prose |
| The ordinary merge call | Prose only: `gh`, `gt` or `glab`, typed by the model. Only the native-stack merge is code |
| `merged_by`, `merged_into` | No script writes them |
| `scripts/merge-check.ts` | Read-only, GitHub only, needs `owner_gate.gate_workflow`, refuses `leave-open`, lists 17 conditions it does not check |
| `scripts/merge-train.ts` | Has a lock, writes intent before the merge and reconciles from the forge; `merged` is final, so an interrupted follow-up is never revisited |

## Requirements

- Never merge on a failed or unreadable read, and merge only the exact commit that was checked.
- Stop for the owner on a risky change.
- Safe to run again after a crash at any point, including between the merge and its follow-up steps.
- Same reach as today: the three merge modes, stacked pull requests, GitHub, Gitea and GitLab, and a merge script of the host repository.
- One code path merges when the work is done.

## Decision

`bun run scripts/land.ts --pr <N>` answers whether a pull request can land. With `--apply` it lands it. With `--resume` it
finishes every landing that was interrupted. `--stacked-into <branch>` allows a merge into a parent branch, for that call only.

```mermaid
flowchart TD
  O[Orchestrator] --> C[land.ts]
  T[merge-train.ts, batch loop] --> E
  C --> E[Land engine]
  E --> G[Gate list, read-only]
  E --> M[Merge call, exact commit]
  E --> F[Finish steps, re-runnable]
  E -->|intent and result| Q[(queue.json)]
  M --> H[Forge, native stack or host merge script]
```

### 1. Components

| Component | Responsibility | Depends on |
|-----------|----------------|------------|
| Command (`scripts/land.ts`) | Flags, one JSON object on stdout, exit code | Engine |
| Gate list | The checks in order. Each answers `pass`, `wait`, `hold`, `delegate` or `refuse`, with a reason | Existing gate libraries, forge adapter |
| Merge call | Merges one pull request at one commit with one method. Three transports: forge adapter, native stack, host merge script | Forge adapter, `native-stack.ts` |
| Engine | Writes before the merge, intent, merge, landing check, `queue.json` writes. The only code that merges | The three others |
| Finish steps | Clone refresh, stacked-child repair, landing verification, branch and worktree cleanup, claim release | Existing libraries |

### 2. Answers

| Answer | Meaning | Next actor |
|--------|---------|------------|
| `merge` | Every gate passed. With `--apply` the pull request landed | None |
| `wait` | CI, a sibling, a parent, or a read that failed. Ask again later | Orchestrator |
| `hold` | The owner must decide; the merge-risk categories are listed | Owner |
| `delegate` | The branch must change: conflict, red CI, requested changes, missing staged file, or a restack, with the command to run | Worker or orchestrator |
| `refuse` | Wrong base, lost claim, closed pull request, invalid input | Orchestrator reports it |

An unreadable input is `wait`, never `pass`. The answer names the gate, so prose needs no table of script exit codes.

### 3. The gates

A gate runs for **every** queue entry whose `pr` is this pull request; one held entry holds it.

| Order | Gate | Logic today | Answers besides `pass` |
|-------|------|-------------|------------------------|
| 1 | Hold, `merge_after`, batch wait | `prHolds` and `mergeNextOrder`: neither alone sees every wait, and the batch wait needs its own test of each issue in scope | `wait`, `hold` |
| 2 | Review verdict for the head commit, open BLOCK findings, independence | `review-comment.ts`, `review-independence.ts` | `delegate`, `wait` |
| 3 | External review verdict | `pr_facts`, which forge sync dates against the head; not `reviewVerdict`, which falls back to the campaign's own review | `delegate`, `wait` |
| 4 | Stack position and overlap | `pickParent`; `stack-check.ts` puts the hold of a fork parent only in its text | `delegate`, `hold`, `wait` |
| 5 | Mergeable, no conflict | Forge read | `delegate` |
| 6 | Child tips known, merge settings readable when children are open | `stack-repair.ts` | `wait` |
| 7 | Base branch, native-stack position | `merge-base.ts`, `native-stack.ts` | `refuse` |
| 8 | Checks on the head commit; a batch verdict (`merge-batch.ts settle`) for that head counts; an owner approval must be newer than the head | `pr-readiness.ts`, `ci-verdict.ts`. No script stores the batch verdict yet: step 3 must | `wait`, `delegate` |
| 9 | Target branch tip: batch and train only, as today | `evaluateTargetHealth` | `wait` |
| 10 | Staged files carried | `staged-promotion-sweep.ts` | `delegate` |
| 11 | Issue link, closing keyword | Forge read | `delegate` |
| 12 | Lane claim | `standingOf` in `claim-ref.ts`; `claim.ts --check` writes to the claim | `refuse`, `wait` |
| 13 | Merge risk, or the owner's recorded yes for this head | `merge-risk.ts`, `merge-approval.ts` | `hold` |

Before the gates, a closed pull request is `refuse` and a draft is `wait`. Gate 13 finds the owner's answer by its question.

The staged-file check of an issue closed without a pull request stays a separate command.

### 4. Landing and crash safety

**Writes before the merge**, only with `--apply`:

- capture missing child tips;
- on a merge-risk `hold`, add the `needs-chef` label, comment and note once, and return the owner question. With a recorded yes for
  this head, gate 1 ignores the `needs-chef` label and note of this pull request only, gate 13 passes, and both are removed;
- on a `delegate`, write the refusal note token that `drainStep` reads (`ci-red`, `restack`, `label-missing`) to every member.
  `artifact-unpromoted` goes away with the review file (§ 7);
- remove `review:pending` once the review gate passes.

A restack is never done here: it is a `delegate` that names the command.

**Landing:**

1. Run the gates on one head commit and keep that commit.
2. Write the intent, in one write, to every entry of the pull request, folded issues included: pull request, commit, target branch,
   method, member list.
3. Merge that commit. If the call fails in any way, a script exit or a timeout included, read the landing as in Resume below.
   Remove the intent only when the forge says that nothing landed and no merge job is pending.
4. Ask the forge what landed. Its answer, not the exit code of the merge, decides the result.
5. On every member, in one write: `status: merged`, and `merged_by` when the landed head and base equal the intent.
6. Run the finish steps in this order: clone refresh, child repair, landing check, cleanup, claim release for every member.
7. Write `merged_into` when the landing check passes, then remove the intent.

**Resume.** A run that finds an intent reads the landing first:

| The forge says | Then |
|----------------|------|
| Merged at the intended commit | Continue at step 5 |
| Merged at another commit | Mark the entry merged without `merged_by`, report it, run the finish steps |
| Open, no merge job pending | Remove the intent and start again at step 1, at most three times, then report |
| Open, merge job pending | Keep the intent and its job id, answer `wait` |
| Closed without a merge | Remove the intent, answer `refuse`, never write `merged` |
| Unreadable | Keep the intent, answer `wait` |

`--resume` runs at every turn start over each pull request that has an intent, **whatever its status**, because forge sync may have
written `merged` first. It also takes entries marked `merged` that have no `merged_into` and still have an open stacked child or
an unreleased claim: that is how a pull request merged by a person, `leave-open` included, gets its finish steps. It never writes
`merged_by` for those.

**When a finish step fails:**

| Step | Effect |
|------|--------|
| Clone refresh | Blocks new dispatch this turn, keeps the intent |
| Child repair | `delegate` for that child, keeps the intent until it is repaired |
| Landing check: not landed | Writes today's `merge-landing-unverified` note, no `merged_into`, removes the intent |
| Landing check: could not run | Writes today's `merge-landing-uncheckable` note, keeps the intent |
| Cleanup | A warning; does not keep the intent |

Stacked-child repair writes `queue.json` itself. The engine therefore reads the file again after each finish step and never writes a
copy it read before one.

### 5. Modes

| Mode | Behaviour |
|------|-----------|
| `immediate` | `land --apply` per pull request |
| `gated-batch` | The batch wait and a green target tip are gates. The orchestrator's loop calls `land --apply`; where a queue file is used, `merge-train.ts` keeps the order and the lock and calls the engine in process |
| `leave-open` | Dry run only: `--apply` exits 2. Hold, ordering and batch wait are skipped, as today. The hold label is still written, by the orchestrator, which also keeps the delivered note |
| `ci_mode: async` | The CI gate reads once. In `blocking` mode the caller schedules the next try; `land` never sleeps |

`merge_command` stays, as the host merge script transport of the merge call, not as a second place where gates run. The engine
passes the checked commit to it and confirms the landing itself.

### 6. What prose keeps

Conflict resolution, restacks, CI diagnosis and reruns, review fixes, asking the owner, migrations and deploy checks. The JSON answer
says when a migration or deploy check is owed and carries each child's `review_carry`, on `--resume` too.

### 7. What is not carried over

- **The build in the main clone (step 3).** CI verifies the same commit. A repository without CI loses its only build check here
  and must add one as a required check.
- **Promotion of the review file (step 2.5) and the CI wait it causes (step 2.7).** The owner answered on 2026-12-28 that a
  pull request comment is enough ([R-001 reviews answer](https://github.com/CorentinLumineau/blackhole/pull/3916#issuecomment-8154131245)). The review gate reads the recorded verdict for the head commit. The independence check stays.
  The promotion step is also what removes the `review:pending` label today, so the engine takes that over (§ 4).

## Principles check

| Principle | Result | Note |
|-----------|--------|------|
| Single responsibility | Pass | Checking, merging and finishing change for different reasons and are separate |
| Open/closed | Pass | A new gate is one more entry in the list |
| Liskov substitution | Pass | The three transports share one contract: exact commit in, landing read from the forge |
| Interface segregation | Pass | Gates get readers only and cannot write |
| Dependency inversion | Pass | The engine gets its transports and readers as arguments, as `merge-train.ts` does |
| DRY | Warn | Two merge paths exist until step 5 of the order below |
| KISS | Pass | Three transports, all in use today; no plug-in system |
| YAGNI | Pass | No component without a current caller |
| Separation of concerns, Law of Demeter | Pass | Only the engine writes landing state |
| Fail fast | Pass | Flags, mode and config are checked before the first forge read |
| Composition over inheritance | Pass | Plain functions |

Patterns used: Strategy for the transports, Chain of Responsibility for the gate list.

## Alternatives Considered

Scores are weighted, out of 120: simplicity 5, safety 5, maintainability 4, DRY 4, reversibility 3, effort 3.

| Option | Score | Why not |
|--------|-------|---------|
| **One command (chosen)** | 95 | Most new code; safest after a crash and leaves one engine |
| Three commands: check, merge, finish | 71 | The model still runs the sequence, and a crash before the third leaves stacked pull requests broken until someone notices |
| Grow `merge-train.ts` | 70 | Good crash handling on a base that is GitHub only and needs an owner gate, with a second state file |

An independent critic attacked all three. Its two critical findings on the chosen option, writing progress after the fact and
building on `merge-check.ts`, are answered by § 4 and by step 1 of the order below. A later review of this record against the
code added the gate table, the resume table and the writes before the merge.

## Refactoring impact

| Changed | Consumers | Impact |
|---------|-----------|--------|
| `phase-loop.md` § Merge protocol, `merge-gate.md` | `ci-pipeline.md`, `project-thread-mode.md`, `merge-conflict-protocol.md`, `queue-dag.md`, `orchestrator-runtime.md`, `orchestrator-dispatch.md`, `orchestrator-delegation.md`, `merge-risk.md`, `forge-sync.md`, `config-template.md`, `implementer.md`; the checks and tests that pin wording | BREAKING for the pinned wording; changed in the same pull request as the prose |
| `merge-train.ts` merge path | Queue files with `merge_command` | BREAKING: the command becomes a transport. Gates that ran inside it run again there without harm |
| `merge-check.ts` | Its callers | DEPRECATION: becomes `land` without `--apply`, then is removed |
| Review promotion | `gate-modules/11-promote-review-artifact.md`, `merge-gate.md` § 5, `promote-review-artifact.ts`, `check-review-artifact.ts`, `consumer-promote-review.sh`, and host merge scripts that call them | BREAKING for those host scripts: they stop calling the check before it is removed |
| Single-gate scripts | The prose steps | TRANSPARENT: kept while anything calls them |
| `queue.json` | Schema and every reader | TRANSPARENT: one optional field |
| Forge adapter | GitHub, Gitea, GitLab | TRANSPARENT to callers, but real work: a merge method; for Gitea and GitLab, readers for readiness, workflow runs and the target tip, which only GitHub has today, and for GitLab the changed files; a landing reader that returns head and base on all three |

More than five consumers change, so the migration is phased.

## Implementation order

1. **Gate list and dry run.** Readers go through the forge adapter and do not need an owner gate. A reader that a forge does not
   have yet answers `wait`. Reuse `prHolds`; do not write it again.
2. **Shadow.** The orchestrator runs the dry run beside today's procedure and logs both answers. Leave this step after 30
   consecutive landings in which `land` never said `merge` where the procedure stopped, with every other difference explained. A landing whose dry run could not read a gate does not count, and at least one stop must
   have been compared. A stop at a step that § 7 removes, or at the local-head check, needs an explanation but does not restart the count.
3. **Merge call, engine and finish steps**, with a test for each row of the resume table and a crash after each write. Child repair
   first tests whether its replay was already pushed; today a crash between its push and its queue write can replay it twice.
4. **Switch `immediate` and the orchestrator-run `gated-batch` loop** to `land --apply`, then replace the prose steps with the answer table.
5. **Switch the merge train** to the engine, delete its own merge path and drop its GitHub and owner-gate requirements. Its
   `merging` state then comes from the intent in `queue.json`. Until then this decision is not complete.
6. Remove `merge-check.ts` and each script no caller names.

To undo steps 4 or 5, revert that pull request: the old procedure works on the same `queue.json`, which ignores the extra field.

## Key assumptions

| Assumption | Mark | Evidence |
|------------|------|----------|
| Most gates can be called as functions | ✓ Validated | Script imports read on 2026-12-28 |
| One orchestrator per campaign writes `queue.json` | ~ Contestable | `blackhole-state.md` relies on it and defers locking; the engine re-reads instead of adding a lock |
| Every forge can pin a merge to a commit | ~ Contestable | `forge-channels.md` documents it for all three; not exercised on GitLab here |
| CI covers what the local build covered | ~ Contestable | True with required checks; § 7 states the exception |
| A shadow run finds the differences that matter | ⚡ Oversimplified | It cannot exercise crashes, so step 3 tests those directly |

## Risks

| Risk | Impact | Mitigation |
|------|--------|------------|
| `land` merges what the prose would have stopped | High | Shadow exit condition; unreadable is `wait` |
| The two engines coexist for months | Medium | Step 5 is part of this decision, not a follow-up |
| A host merge script merges a different commit | High | The engine confirms the landed head and reports a mismatch as a failed landing |
| A finish step keeps failing | Medium | The intent stays, so every turn retries it and the status page can show it |

## Decisions this record changes

| Record | Change |
|--------|--------|
| ADR-021 D3 | The review file is no longer required in the pull request ([R-001, owner answer of 2026-12-28](https://github.com/CorentinLumineau/blackhole/pull/3916#issuecomment-8154131245)). Plans are unchanged |
| ADR-005, ADR-026, ADR-051 | Rules unchanged; they run as gates instead of prose steps |
