---
type: adr
decision_kind: architecture
summary: "Issue state labels (claim, phase, park) are repaired by backlog-hygiene on every turn and at stop, own-lane only, with a read-only check whose surviving drift is recorded in the checkpoint, which is always written; the prose calls stay as the fast path"
status: accepted
review_trigger: "on a change to lib/backlog-hygiene.ts planners, on a new queue status or lifecycle phase, on a second label authority appearing, or on a campaign where the check reports drift on more than one turn in ten"
created: 2026-12-08
last_updated: 2026-12-08
related:
  - documentation/decisions/ADR-067-backlog-hygiene-default-on-gated-close.md
  - documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md
  - documentation/decisions/ADR-057-peer-campaign-detection-registry.md
---

# ADR-082: Backlog hygiene owns issue state label repair

## Status

accepted — 2026-12-08 (owner chose approach A′ at design Gate 2 and approved the component
decomposition at Gate 3, in the session that produced the invest audit
`documentation/audits/analysis-blackhole-state-machine.md` in the monorepo).

## Context

The campaign writes three label families on an issue: the claim (`claim_labels`, for example
`in-progress:claude`, or the lane claim), one exclusive `phase:*` label, and the park labels a
consumer contract expects (`needs-owner`, `awaiting-decision`, `blocked/<reason>`). Every write
happens because the orchestrator model reads a sentence in a playbook and runs
`phase-label.ts`, `claim-labels.ts` or `release-claims.ts`. Those scripts fail open. Nothing
compares `queue.json` with the forge afterwards, so a skipped sentence or a failed write leaves
no trace.

Measured on the invest consumer on 2026-12-08 (129 open issues, 60 most recent closed):

| Observation | Count |
|-------------|-------|
| Queue entries `blocked` | 96 |
| Open issues with a park label (`needs-owner` 23, `awaiting-decision` 1) | 24 |
| Closed issues still carrying `in-progress:*` | 25 of 60 |
| Open issues carrying `phase:*` | 0 |
| `phase-stop.md` Exit Invariants naming the phase clear | 0 (it sits in a trailing paragraph) |

Two facts shape the decision. `backlog-hygiene.ts` (ADR-067) already repairs part of this class
with guarded pure planners: `findStaleOwnClaims` and `findStrayPhaseLabels`, executed through an
injected adapter, own lane only, peers respected. It runs once, at Phase 0 bootstrap. And the
park reason of a queue entry is free text in `notes`, so no script can derive a park label today.

## Decision

1. **One label authority for repair.** `lib/backlog-hygiene.ts` gains one pure planner,
   `planStateLabels`. From the queue (`status`, `phase`, `pr`, `park_kind`) and the forge view it
   returns, per own-lane issue, the labels to add and remove and the issues it held. It covers
   what the two existing planners do not: a claim or phase missing on in-flight work, a claim
   left on a closed or merged issue, and a park label missing on a blocked entry. A park label
   is only ever added: the queue cannot tell one the campaign set from one a person set, so
   removing it stays with a person.
2. **Same guards as today.** The planner touches only the campaign's own lane and its configured
   `claim_labels`. It holds an issue that a peer claims, that has a live lease, or that an open PR
   links. It plans nothing when the open issue list is incomplete or the peers are unreadable.
3. **Run on every turn and at stop.** `backlog-hygiene.ts run` moves from bootstrap-only to
   bootstrap, every orchestrator turn start, and the last step of every `stop` tier. Writes are
   capped per run; what the cap leaves is repaired on the next turn.
4. **A read-only check that reports.** A new `backlog-hygiene.ts check` subcommand runs the same
   plan with no writes and exits 1 while drift remains. Every turn end runs it before the
   checkpoint; on drift it runs one repair pass and checks again. The checkpoint is always
   written (owner decision 2026-12-08: resume state is never lost): when drift survives the
   repair pass it carries a `label drift: #N…` line under `## Blocking the run`, so a turn cannot
   end "clean" over drifted labels. The model is no longer the one that decides whether the
   labels are right. No script writes the checkpoint, so the step lives in
   `checkpoint-protocol.md` § Write order, not in `campaign-record.ts`.
5. **Structured park reason.** A queue entry gains an optional `park_kind`
   (`needs-owner` | `awaiting-decision` | `blocked/<reason>`), written by the park step. No park
   label is derived when it is absent, so existing blocked entries are never labelled by guess.
6. **The prose stays as the fast path.** Playbooks keep their `phase-label` and `claim-labels`
   calls so a label appears at the transition, not a turn later. Hygiene is the net under them.
   `phase-stop.md` Exit Invariants gain the phase clear and the check.
7. **The launch gate flags an unset `claim_labels`** when the consumer repo carries
   `in-progress:*` labels, since the campaign label fallback cannot mean "claimed" on a repo
   where every backlog issue has it.

```mermaid
flowchart TD
  Q[queue.json] --> P[lib/backlog-hygiene.ts planners]
  F[forge issueList and prList] --> P
  P -->|plan| R[backlog-hygiene.ts run: bootstrap, turn start, stop]
  P -->|plan| C[backlog-hygiene.ts check: read-only, exit 1 on drift]
  R -->|labelAdd, labelRemove, capped| F
  C -->|label drift line| K[checkpoint, always written]
```

## Components

| Component | Responsibility | Change |
|-----------|----------------|--------|
| `planStateLabels` (`lib/backlog-hygiene.ts`) | Pure label diff per own-lane issue, with the existing guards | new function |
| `backlog-hygiene.ts run` | Execute the plan, capped; report `actions` and `failedCount` as today | extended, new cadence |
| `backlog-hygiene.ts check` | Same plan, no writes, exit 1 on drift | new subcommand |
| `park_kind` queue field | Structured park reason | new optional field |
| `checkpoint-protocol.md` § Write order | Run the check, one repair pass, then write the checkpoint with a drift line if drift remains | one playbook step |
| Playbooks (`src/references`) | Stop invariants, hygiene cadence, park steps, launch gate row | prose |

## Alternatives Considered

| Approach | Score | Why not |
|----------|-------|---------|
| **A′ Extend backlog-hygiene, plus a read-only check** | 8.6 | chosen |
| A. Reconciler inside `forge-sync` | — | Breaks the "single writer of `queue.json`, nothing written when a forge read fails" contract and duplicates the hygiene planners, giving two label authorities. Revised into A′ |
| C. Check only, prose hardened | 6.3 | Never writes a wrong label and is the smallest diff, but the turn-end gate is a checklist the model ticks, each drifted issue costs model turns, and it inverts the repo's own self-heal precedent (ADR-067, `recovery-protocol.md` §9) |
| B. Harness hooks write the labels | 4.5 | The only option that removes the model from the write path, but hooks exist on two of the four hosts, a hook has no issue number or phase, the shipped timeout is 5 s, coverage under `Workflow` fan-out is unproven, and it reopens ADR-065. Can be added later as an accelerator that calls the same planner |

Criteria and weights: enforcement strength 30, host portability 20, forge API cost 15, effort 20,
fit with existing patterns 15.

## Design Principles Validation

| Principle | Result | Note |
|-----------|--------|------|
| SRP | pass | Planning stays pure in `lib/`; I/O stays in the CLI; `forge-sync` stays a queue writer |
| OCP | pass | A fourth planner beside three, same `find*`/`execute*` shape |
| LSP, ISP | pass | Executors take `Pick<ForgeAdapter, ...>`; no adapter method is added |
| DIP | pass | Adapter injected, as in the existing executors |
| DRY | pass | Guards reused from `findStaleOwnClaims`; `phase-label` and `release-claims` logic is not copied |
| KISS | pass | No new script, hook or state file |
| YAGNI | warn | `park_kind` serves a current need (96 unlabelled blocked entries) but only pays off as entries are re-parked |
| Separation of concerns | pass | Queue is the source of intent, forge the projection, hygiene the projector |
| Fail fast | pass | Incomplete read or unreadable peers: plan nothing and say so |
| Design patterns | — | None forced; the existing plan-then-execute split is kept |

## Refactoring Impact

| Consumer | Impact | Change |
|----------|--------|--------|
| `forge-sync.md` § Backlog hygiene | DEPRECATION | cadence text: bootstrap only becomes every turn and stop |
| `phase-stop.md`, `orchestrator-runtime.md` turn-end gate | TRANSPARENT then stricter | new invariants; a turn with drift checkpoints with a `label drift` line |
| Park steps (`decision-parking.md`, `phase-handle.md`, `phase-plan.md`) | TRANSPARENT | also write `park_kind` |
| `release-claims.ts`, `phase-label.ts`, `claim-labels.ts` | TRANSPARENT | unchanged, still the fast path |
| Queue schema consumers (`campaign-status`, `queue-migrate`) | TRANSPARENT | optional field, no migration |
| Consumers with `claim_labels` unset | TRANSPARENT | claim repair is a no-op; the launch gate row tells them |

No breaking change. Order: planner and tests, `check`, cadence and stop invariants, `park_kind`,
checkpoint step last (it changes every turn end on every host).

The decision is delivered in slices
(`documentation/plans/plan-adr-082-state-label-repair.md`). The first ships the planner, its
capped executor and the `run` wiring; until the cadence slice lands, `run` still executes at
bootstrap only, and until the park-step slice lands nothing writes `park_kind`.

## Consequences

- Label drift is bounded to one turn on every host, and repair costs no model turns.
- Each turn spends forge reads the bootstrap pass used to spend once (four list calls) plus capped
  writes. The first run on a drifted consumer takes several turns to converge.
- The check never costs a checkpoint. It reports "unverifiable" and passes when the forge read
  itself fails, the same fail-open rule the label scripts follow, and drift it could read is
  recorded in the checkpoint as a blocking line, not by withholding the checkpoint.
- The shared consumer config sets lane `claude`, matching the `in-progress:claude` claim label;
  an extra account passes `--lane <name>` at launch (owner decision 2026-12-08).
- Existing blocked entries stay unlabelled until they are re-parked with a `park_kind`.
- A park label left on an issue that is no longer blocked stays until a person removes it.
- A wrong queue entry is projected onto the forge. The planner is limited to the labels listed
  above for that reason.

## Key Assumptions

| Marker | Assumption |
|--------|------------|
| ✓ Validated | `backlog-hygiene.ts` already holds guarded planners and executors, runs at bootstrap only, and reads open and closed issues and PRs (`runHygiene`) |
| ✓ Validated | `forge-sync` never writes labels; `issueList` returns labels embedded |
| ~ Contestable | The turn-end checkpoint is the right place to report drift. No script writes the checkpoint, so the step is prose in `checkpoint-protocol.md` § Write order |
| ~ Contestable | A per-run write cap of a few tens keeps the shared 5,000 requests per hour budget safe; the plan sets it to 30 forge requests and sizes it again from dry runs |
| ⚡ Oversimplified | "Own lane" when no lane is configured: with `catchup.lane` unset the claim repair must key on `claim_labels` alone, and two accounts sharing that label cannot be told apart. The consumer fix is a lane per account |
| ◐ Open | Whether past campaigns ran `phase-label` at all; no command log exists. The check answers it from the first turn it runs |
