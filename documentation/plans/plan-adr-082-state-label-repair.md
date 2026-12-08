---
type: plan
summary: "Implementation plan for ADR-082: planStateLabels planner, capped run on every turn and at stop, read-only check, park_kind queue field, checkpoint precondition last"
status: current
review_trigger: "on ADR-082 amendment, on a change to lib/backlog-hygiene.ts planners, or when the checkpoint precondition task (T10) is approved or dropped"
created: 2026-12-08
last_updated: 2026-12-08
plan_base_commit: 3790a4a
related:
  - documentation/decisions/ADR-082-backlog-hygiene-owns-issue-state-label-repair.md
  - documentation/decisions/ADR-067-backlog-hygiene-default-on-gated-close.md
  - documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md
  - documentation/decisions/ADR-057-peer-campaign-detection-registry.md
---

# Plan: ADR-082 — backlog hygiene owns issue state label repair

Track: Standard. Mode: single. Baseline: `main` at `3790a4a` (read from `.git/refs/heads/main`).

## Objective

Make `backlog-hygiene` the one repair authority for the three label families the campaign writes
on an issue (the configured `claim_labels`, the exclusive `phase:*` label, the park labels), so
that label drift is bounded to one turn and costs no model turns. Deliver, in this order: a pure
planner `planStateLabels`, its capped execution inside `run`, a read-only `check` subcommand, the
optional `park_kind` queue field, the playbook cadence (bootstrap, every turn start, last stop
step), the consumer config follow-up, and last the checkpoint step, which changes every turn end
on every host.

Out of scope: harness hooks (ADR-082 alternative B), a script-owned checkpoint writer, sharing the
forge lists between `forge-sync` and hygiene, phase labels on pull requests, and any change to the
existing stale-claim, close and category-label passes or to `forge-sync`'s lane hold.

## Preconditions

| Check | Result |
|-------|--------|
| V-ADA-01: `ARCHITECTURE.md` at the repo root | present |
| Owner-ruling ledger `documentation/reference/product-principles.md` | present; heading scan of the seven rulings (documentation-integration-floor, merge-mode-no-default, decision-gates-carry-an-executive-summary, campaign-implements-actionman-reviews, stacking-is-the-only-behavior, campaign-dashboard-at-a-glance, mercure-drift-is-announced-at-every-launch) finds none about labels, hygiene, claims or the checkpoint |
| `ARCHITECTURE.md:346` (triage hygiene goes through the `backlog` hunt kind) | no conflict: that line covers duplicate and stale-referent triage; label repair is the deterministic script ADR-067 and ADR-082 assign to `backlog-hygiene.ts` |
| Names free | `park_kind` and `planStateLabels` have 0 matches under `scripts/` and `src/` |

## Decisions settled at plan time

Each open item of ADR-082 § Key Assumptions is settled here with the evidence, or carried as a
marker in the Task Breakdown.

**D1. Checkpoint precondition site (open item a).** No script writes
`campaign-checkpoint.md`. Outside tests the file is named only by two scripts that read it
(`scripts/campaign-resume-signal.ts:297`, `scripts/lib/campaign-status/state.ts:34`) and by the
prose pin `scripts/checks/checkpoint.check.ts:43-53`. `scripts/campaign-record.ts` has no
checkpoint subcommand (`USAGE`, lines 73-77) and `runRecord` is synchronous. `validateStateWrite`
(`scripts/lib/state-write-guard.ts:314`) is synchronous, filesystem-only, and runs on every
`queue.json` install during the turn; a forge read there would run on the very writes that fix
drift. Neither file named by the ADR is therefore the site. Every gate in this plugin is an
exit-code command the orchestrator runs from a playbook step (ADR-065 forbids blocking hooks), and
`state-write-guard.ts` itself refuses that way. The site is a **new step in
`src/references/checkpoint-protocol.md` § Write order, after step 2 (ledger install) and before
step 3 (checkpoint)**, stated to run on every turn end. Step 3 writes the checkpoint only "when
in-flight work exists" (`checkpoint-protocol.md:19`), and the turns with no in-flight work are the
ones that follow a merge or a close, so the step must not be nested inside step 3. It is mirrored
as one checklist line in `src/agents/orchestrator.md` (after line 130) and `phase-loop.md` (after
line 13), and pinned by `V-CHECKPOINT-01`. The arrow chain
`queue.json → findings-ledger.json → campaign-checkpoint.md` in both files stays contiguous,
because `checkpoint.check.ts:43-50` matches it as one regex.

**D2. Write cap (open item b).** A constant, not a config key:
`STATE_LABEL_WRITE_CAP = 30` in `scripts/lib/config-defaults.ts`, beside `BACKLOG_HYGIENE`
(line 20). That file is the SSOT for behaviours with one value for every consumer, and a config
key would add a `config-template.md` row, a launch-summary claim and a registration test for a
number no consumer has asked to tune. Unit: one forge request, counted as the GitHub adapter spends them: `labelAdd` is one,
`labelRemove` is one per label, `setPhase` is three (read, ensure, add) plus one per phase label it replaces. An issue is repaired whole or deferred whole. The cap
applies to the new state-label pass only; the existing passes keep their ADR-067 behaviour. T6
sizes it from a dry run with a fixed rule, so `config-template.md` needs no change.

**D3. Own lane when `catchup.lane` is unset (open item c).** Three definitions exist today:
`ownLanes(null)` is the legacy pair `claude`, `blackhole` (`scripts/lib/lane.ts:5,19`);
`scripts/claim.ts:45` answers `SKIP` with no lane; `release-claims.ts` ignores lanes and keys on
`DISPATCHED_STATUSES` plus `claim_labels` (`scripts/lib/claim-release.ts:23,67`). The planner
uses one predicate: an issue is own-lane when it has a queue entry, or is closed and carries a
configured claim label, **and** it carries no `in-progress:*` / `agent:*` label naming a lane
outside `ownLanes(lane) ∪ { laneOfLabel(l) for l in claim_labels }`. The union matters: with
`claim_labels: ["in-progress:claude"]` and a lane other than `claude`, `ownLanes(lane)` alone
reads the campaign's own claim label as foreign. Claim repair reads `readClaimLabels` only, never
`claimLabelsOrCampaign`, so the campaign label is never added or stripped by repair and an unset
`claim_labels` makes claim repair a no-op. With the lane unset and two accounts sharing one claim
label, only the peer registry separates them: a peer-claimed issue is held and unreadable peers
plan nothing. This protects the planner only: `forge-sync.ts:319` keeps calling
`foreignLaneLabel(labels, lane)` unchanged (see T9 and R3).

**D4. Tests pinning the bootstrap-only cadence (open item d).** None. `bootstrap|Phase 0|once|every
turn|cadence` has 0 matches in `scripts/backlog-hygiene.test.ts`,
`scripts/lib/backlog-hygiene.test.ts` and `scripts/lane-claim-docs.test.ts`. Outside the four
hygiene files the only script mentions are `scripts/lib/config-defaults.ts:19` (a comment,
"Bootstrap backlog hygiene always runs") and `scripts/lib/config-defaults.test.ts:62` (asserts the
constant, not the cadence). The doc pins that do constrain the edits are listed in
§ Codebase Conventions.

**D5. Phase vocabulary.** Queue phases are `handle | plan | implement | review | done`; label
phases are `handle | plan | implement | review | loop` (`scripts/lib/forge-adapter/phase.ts:4`),
and `phase-loop.md:472` sets `phase:loop` during merge and fix triage. For an `in-flight` entry the
expected label is `phase:<queue.phase>`; an entry in phase `review` carrying `phase:loop` is not
drift; phase `done` plans no phase change (matrix 3). Phase labels on non-in-flight issues stay with
`findStrayPhaseLabels`.

**D6. Park labels are add-only.** `status: blocked` with a valid `park_kind` expects that label
and the planner adds it when missing. The planner never removes a park label: the queue cannot
prove the campaign set it, and the review of PR-A showed that removing "the label `park_kind`
names" could strip a `needs-owner` the owner added by hand (invest carries 23). An entry with no
`park_kind` is never touched, and an invalid `park_kind` is held without stopping the claim and
phase repair of that issue. Known limit: a park label on an issue that is no longer blocked stays
until a person removes it.

**D7. Completeness.** The adapter gives no truncation signal for issue or PR lists (only
`prFiles` documents one, `forge-adapter/types.ts:216`). The rule is: an open issue list of
`ISSUE_LIMIT` (1000) rows or an open PR list of `MERGED_PR_LIMIT` rows is incomplete and the
planner plans nothing. Closed lists are capped at 100, so claim removal on closed issues uses one
targeted read per claim label (`issueList({ state: 'closed', labels: [label], limit: ISSUE_LIMIT })`).
Blind spot kept: a stray phase or park label on an issue closed more than 100 closures ago.

**D8. `detect` and `close` stay bootstrap-only.** They need the orchestrator's classifier, which
costs model turns. Only `run` without `--proposals-file` moves to every turn and to stop.

**D9. `check` counts stray phase labels, on purpose.** `check` is `planStateLabels` plus
`findStrayPhaseLabels`. Under the rule ADR-067 already ships, a `phase:*` label is legitimate only
on an `in-flight` entry or an issue with a live claim, so a `ready` entry that keeps `phase:plan`
between the planner's return and the implementer's dispatch is drift when a turn ends in that gap.
The consequence, once T10 is live: such a turn spends the one repair pass, which clears the label,
and the second `check` passes. The label comes back at dispatch (`phase-label.ts --set implement`).

## Task Breakdown

Every code task writes its failing test first (RED), then the code. Local verification per task is
one scoped test file, run as
`with-test-lock bun test <file> --timeout 60000` after the pre-flight gate
(`MemAvailable` ≥ 2500 MB, load below 2 × cores, no other test process running). The repo has no
typecheck or lint script (`package.json` scripts: `build`, `verify`, `test`; no `tsconfig.json`),
so `bun run verify` and the full `bun run test` run on CI only (`.github/workflows/verify.yml`).

Order of delivery: T1 to T8, then T9 when the owner approves it, then T10 last.

| # | Task | Depends on | Acceptance criterion (measurable) |
|---|------|-----------|-----------------------------------|
| T1 | **`park_kind` field and grammar.** Add `park_kind?: string` to `QueueIssue` with its one-line doc; add pure `parkLabelOf(value: unknown): string \| null` to `lib/backlog-hygiene.ts` (`needs-owner`, `awaiting-decision`, or `blocked/<reason>` with reason `[a-z0-9][a-z0-9-]{0,39}`); add the `park_kind` row to `queue-dag.md` § Field rules; regenerate; regenerate `documentation/INDEX.md` with `bun run scripts/generate-doc-index.ts --write` (the root index is generated from frontmatter). | — | RED then GREEN in `scripts/lib/backlog-hygiene.test.ts`, 10 cases: the three valid forms return themselves; absent, non-string, `blocked/`, an uppercase reason, a reason with a space, a 41-character reason and `phase:plan` return `null`. |
| T2 | **Pure planner `planStateLabels`** beside `findStaleOwnClaims`, per D3, D5, D6, D7. Input: issues (open, plus closed-with-claim-label), open PRs, queue, `claimLabels`, lane, lease, `now`, `peerClaims`, `peersUnreadable`, list limits. Output: `{ changes: Array<{ issue, add, remove }>, held: Array<{ issue, reason }>, abortedReason? }`, ordered `in-flight`, `blocked`, the rest, then by issue number. Reuses `prLinksIssue`, `isClaimStale`, `latestClosingPrActivity`, `ownLanes`, `laneOfLabel`, `isPhaseLabel`, `phaseLabelFor`. | T1 | The 19 cases of § Planner test matrix pass in `scripts/lib/backlog-hygiene.test.ts`, and `scripts/lib/backlog-hygiene.ts` still imports neither `fs` nor `process` (0 matches for `from 'fs'`). |
| T3 | **Executor `executeStateLabelPlan`** taking `Pick<ForgeAdapter, 'setPhase' \| 'labelAdd' \| 'labelRemove'>`, `{ dryRun, cap }`. A phase label in `add` goes through `adapter.setPhase` (exclusive swap and label creation are reused, not copied); other labels through one `labelAdd` and one `labelRemove`. Stops before the first issue whose requests (D2) would pass the cap. A `PARTIAL` phase swap lands in `failed`. Returns `{ applied, deferred, failed }` and continues past a per-issue failure. Posts no comment. Add `STATE_LABEL_WRITE_CAP = 30` to `config-defaults.ts` and correct its line-19 comment. | T2 | In `scripts/lib/backlog-hygiene.test.ts`, 6 cases: with cap 6 and three issues costing 4, 2 and 4 requests, 2 are applied and 1 deferred, with exactly 4 recorded adapter calls; a phase swap leaves the phase labels it replaces to `setPhase` and counts them; a `PARTIAL` swap lands in `failed`; `dryRun` records 0 writes; a throwing `labelAdd` on the first issue lands in `failed` and the second issue is still applied; no `issueComment` call is recorded. |
| T4 | **`run` executes the plan.** `loadContext` reads `readClaimLabels(config)`; `runHygiene` makes the targeted closed read per claim label in the initial read batch (a failed read stops the run before any write), runs the planner after the stray-phase pass on the unfiltered lists with the open issues an earlier pass wrote passed as `skip` (D7 counts them, the plan ignores them), executes it with the cap, appends `repaired`/`would repair`/`deferred`/`failed`/`held` action lines, adds the failures to `failedCount`, and appends notes to the report line: `state labels N`, `deferred N (cap C)`, `state held N`, `state labels held: <reason>`, and `claim_labels unset: N open issues carry in-progress:*` (ADR decision 7, from the open list already read). | T3 | In `scripts/backlog-hygiene.test.ts`, 9 cases, among them: a closed issue with a stray phase and a claim is clean after one run; an open list at its limit plans nothing even when an earlier pass wrote one of its issues; a held issue is reported; a failing closed read writes nothing; a fixture with one `in-flight` entry lacking claim and phase yields 2 recorded writes and a report line containing `state labels 1`; `--dry-run` yields 0 writes; with `claim_labels` absent and two open issues labelled `in-progress:claude` the line contains `claim_labels unset: 2`; every existing `formatReportLine` assertion still passes unchanged. |
| T5 | **`check` subcommand.** `runCheck` builds the same plan (`planStateLabels` plus `findStrayPhaseLabels`, D9), writes nothing, returns `{ verdict: 'clean' \| 'drift' \| 'unverifiable', drift, held, reason? }`. Exit 0 for `clean` and `unverifiable`, 1 for `drift`, 2 for bad usage. A thrown forge read, an incomplete list or unreadable peers give `unverifiable` with the reason on one line. `held` never counts as drift. `--json` prints the object. Extend `USAGE` and the command list in `main`. | T4 | In `scripts/backlog-hygiene.test.ts`, 5 cases: drift fixture returns `drift` with the issue listed and 0 recorded writes; clean fixture returns `clean`; an adapter whose `issueList` throws returns `unverifiable`; a peer-claimed drifted issue returns `clean` with `held` length 1; `main` maps the three verdicts to exits 1, 0, 0 and an unknown flag to exit 2. |
| T6 | **Dry-run sizing (evidence, no code unless the rule fires).** After checking the GitHub API budget, run `backlog-hygiene.ts run --dry-run` and `check --json` against (i) blackhole's own campaign, which sets `claim_labels`, and (ii) a copy of the invest `config.json` and `queue.json` in the session scratchpad with `claim_labels: ["in-progress:claude"]` added. Read `gh api rate_limit` before and after. Exit 1 from `check` is the expected result on a drifted sample and is recorded, not fixed here. | T5 | The PR body quotes, for both samples, the report line, the planned change count N, `ceil(N / 30)`, the `check` verdict and the requests spent. If `ceil(N / 30)` > 5 on either sample, `STATE_LABEL_WRITE_CAP` is raised in this PR to `ceil(N / 5)` rounded up to the next ten, at most 60, and T3's cap test still passes. |
| T7 | **Playbooks: cadence and stop.** In `src/` only, then `bun run scripts/build.ts`. `forge-sync.md` § Backlog hygiene: cadence becomes bootstrap, every turn start and the last stop step for `run`; `detect`/`close` stay bootstrap-only; step 5 (State labels, added with T4) gains the cadence and names `check`; net growth of the file at most 10 lines. `SKILL.md:92` and `orchestrator-runtime.md` § Session resume: one turn-start step after the forge sync. `phase-stop.md`: the drain step 3 and the abandon step 2 name `phase-label.ts --clear`; a last step in each tier runs `backlog-hygiene.ts run`; Exit Invariants gain "no stopped or released issue carries a `phase:*` label" and "`backlog-hygiene.ts run` ran last and its report line is in the report"; the trailing § Phase label paragraph points at the invariant. `launch-gate.md:93`: the restated line carries the `claim_labels unset` note and what to do about it. ADR-067: one pointer line to ADR-082 where it states the bootstrap cadence. | T4, T5 | New `scripts/state-label-docs.test.ts` (RED first, modelled on `lane-claim-docs.test.ts`) passes: `forge-sync.md` § Backlog hygiene contains `every turn`, `stop`, `planStateLabels` and `backlog-hygiene.ts check`; `phase-stop.md` § Exit Invariants contains `phase:*` and `backlog-hygiene.ts run`; the drain and abandon sections each contain `phase-label.ts --clear`; `launch-gate.md` contains `claim_labels unset`. `src/references/forge-sync.md` is at most 600 lines. CI `verify` is green, including `verify.stop-mode.test.ts`. |
| T8 | **Playbooks: park steps write `park_kind`.** `decision-parking.md:53`: the blocked item also gets `park_kind: "awaiting-decision"`. `phase-handle.md` (lines 19, 26, 81) and `phase-plan.md` (line 19): an owner gate sets `park_kind: "needs-owner"` in the same atomic queue write. `blocked/<reason>` is documented in `queue-dag.md` as accepted, with no step writing it yet. Regenerate. | T1, T7 | `scripts/state-label-docs.test.ts` gains and passes: `decision-parking.md` contains `park_kind` and `awaiting-decision`; `phase-handle.md` and `phase-plan.md` each contain `park_kind` and `needs-owner`; `queue-dag.md` § Field rules contains a `park_kind` row. |
| T9 | **Consumer follow-up (invest monorepo, separate PR, owner-gated).** In `.blackhole/config.json` set `claim_labels: ["in-progress:claude"]` and the lane. PR trailers `Story: none`; branch `claude/*`; never merged without the owner's decision card. In the session that applies the config, run `backlog-hygiene.ts run` until its report line shows no `deferred` note. Owner decision 2026-12-08: the shared `.blackhole/config.json` sets lane `claude` (matching the `in-progress:claude` claim label); each extra account passes `--lane <name>` at launch. No untracked override. | T1-T8 released in a blackhole version the monorepo vendors | On a scratchpad copy of the campaign directory with the edit applied, a `forge-sync` pass leaves 0 queue entries whose `notes` is the another-lane hold naming `in-progress:claude`; after the live edit, the launch summary no longer prints `claim_labels unset` and `backlog-hygiene.ts check` prints `clean`. |
| T10 | **Checkpoint precondition (own PR, last).** `checkpoint-protocol.md` § Write order: new step between the ledger install and the checkpoint, on every turn end: run `backlog-hygiene.ts check`; on exit 1 run `backlog-hygiene.ts run` once and `check` again. Mirror one checklist line in `agents/orchestrator.md` and `phase-loop.md`; one sentence in `orchestrator-runtime.md` § Turn-end gate; the Exit Invariant "`backlog-hygiene.ts check` exits 0 or prints `unverifiable`" in `phase-stop.md`. Extend `evaluateCheckpointAlignment` so `V-CHECKPOINT-01` fails when § Write order lacks `backlog-hygiene.ts check` before its `campaign-checkpoint.md` step. Regenerate. Owner decision 2026-12-08: the checkpoint is always written. When `check` still exits 1 after the one repair pass, the checkpoint carries a `label drift: #N…` line under `## Blocking the run`; the turn is never left without a checkpoint (ADR-082 decision 4). | T5, T7, T8; T9 merged, or deferred by the owner in writing | `scripts/verify.checkpoint.test.ts` (RED first) passes: a protocol text without the step returns `ok: false` naming `backlog-hygiene.ts check`; the real files return `ok: true`; the arrow-chain assertions still pass. The PR body quotes `backlog-hygiene.ts check` printing `clean` at a turn end of blackhole's own campaign and of the invest campaign, each on a plugin version that contains T7. |

### Planner test matrix (T2)

| # | Fixture | Expected |
|---|---------|----------|
| 1 | `in-flight`, phase `implement`, no labels, `claim_labels` set | add claim label and `phase:implement` |
| 2 | `in-flight` with claim and `phase:implement` | no change |
| 3 | `in-flight`, phase `review`, carries `phase:loop`; then also `phase:review`; then phase `done` carrying `phase:loop` | no phase change; then remove `phase:review`; then no change |
| 4 | `in-flight`, phase `implement`, carries `phase:plan` | add `phase:implement`, remove `phase:plan` |
| 5 | `in-flight`, `claim_labels` empty | phase change only |
| 6 | forge issue `CLOSED` carrying the claim label | remove the claim label |
| 7 | queue `merged`, issue still open, open PR links it | held `open-pr` |
| 8 | queue `merged`, issue still open, no PR: fresh, then stale `updatedAt` | held `live`; then remove |
| 9 | peer-claimed, for an add and for a remove | held `peer-claimed` both times |
| 10 | carries `in-progress:cursor`; then lane `claude-a` with claim label `in-progress:claude` | held `another-lane`; then not held |
| 11 | `blocked`, `park_kind: needs-owner`, label absent; then present | add; then no change |
| 12 | `blocked`, no `park_kind`, carries `needs-owner` | no change |
| 13 | `ready`, `park_kind: awaiting-decision`, carries it and `needs-owner` | no change (D6) |
| 14 | `blocked`, `park_kind: "Blocked/Bad Reason"`; then `in-flight` with a non-string `park_kind` | no change, held `invalid park_kind`; then claim and phase added, still held |
| 15 | open list length equals the limit, with and without a `skip` set | empty plan, `abortedReason: open issue list incomplete`; skipped issues are never planned |
| 16 | `peersUnreadable` with pending changes | empty plan, `abortedReason: peers unreadable`, changes listed in `held` |
| 17 | `queue: null` | only the closed-claim class is planned |
| 18 | five issues with unrelated labels, one per change class | every planned label is a configured claim label, one of `PHASE_LABELS`, or a `parkLabelOf` value |
| 19 | mixed statuses | order is `in-flight`, `blocked`, the rest, then issue number |

## Critical Files

| File | Change | Task |
|------|--------|------|
| `scripts/lib/backlog-hygiene.ts` | Modify: `parkLabelOf`, `planStateLabels`, `executeStateLabelPlan`, their types | T1-T3 |
| `scripts/lib/backlog-hygiene.test.ts` | Modify: grammar, planner matrix, executor cases | T1-T3 |
| `scripts/lib/campaign-status/types.ts` | Modify: `park_kind?: string` on `QueueIssue` | T1 |
| `scripts/lib/config-defaults.ts` | Modify: `STATE_LABEL_WRITE_CAP`, line-19 comment | T3 |
| `scripts/backlog-hygiene.ts` | Modify: claim labels in `loadContext`, state-label pass in `runHygiene`, `runCheck`, `check` in `main` and `USAGE`, report notes | T4, T5 |
| `scripts/backlog-hygiene.test.ts` | Modify: run and check cases on the in-memory `makeFakeForge` | T4, T5 |
| `scripts/state-label-docs.test.ts` | New file: doc pins for T7 and T8 | T7, T8 |
| `scripts/checks/checkpoint.check.ts` | Modify: `V-CHECKPOINT-01` requires the check step | T10 |
| `scripts/verify.checkpoint.test.ts` | Modify: cases for the new rule | T10 |
| `src/references/queue-dag.md` | Modify: `park_kind` row in § Field rules | T1, T8 |
| `src/references/forge-sync.md` | Modify: § Backlog hygiene cadence and step 5 (591 lines after T4) | T7 |
| `src/references/phase-stop.md` | Modify: drain and abandon sequences, Exit Invariants, § Phase label | T7, T10 |
| `src/references/orchestrator-runtime.md` | Modify: turn-start step, turn-end sentence | T7, T10 |
| `src/SKILL.md` | Modify: step 5 cadence (line 92) | T7 |
| `src/references/launch-gate.md` | Modify: line 93 note | T7 |
| `src/references/decision-parking.md` | Modify: line 53 | T8 |
| `src/references/phase-handle.md` | Modify: lines 19, 26, 81 | T8 |
| `src/references/phase-plan.md` | Modify: line 19 | T8 |
| `src/references/checkpoint-protocol.md` | Modify: § Write order new step | T10 |
| `src/agents/orchestrator.md` | Modify: turn-end checklist line after line 130 | T10 |
| `src/references/phase-loop.md` | Modify: checklist line after line 13 | T10 |
| `documentation/decisions/ADR-067-backlog-hygiene-default-on-gated-close.md` | Modify: pointer to ADR-082 | T7 |
| `documentation/INDEX.md` | Regenerated by `scripts/generate-doc-index.ts --write` | T1 |
| `references/`, `skills/`, `plugins/` | Regenerated by `scripts/build.ts`, never hand-edited | T1, T7, T8, T10 |
| `<monorepo>/.blackhole/config.json` | Modify, other repository, owner-gated | T9 |

Not modified, with the reason: `scripts/campaign-record.ts` and `scripts/lib/state-write-guard.ts`
(D1), `src/references/config-template.md` (D2), `scripts/phase-label.ts`, `scripts/claim-labels.ts`,
`scripts/release-claims.ts` (ADR: the fast path is unchanged), `scripts/queue-migrate.ts` and
`scripts/lib/forge-sync.ts` (the field is optional and both rewrite entries by spread).

## Codebase Conventions

| Touchpoint | Convention | Source | Required by |
|------------|------------|--------|-------------|
| Planner and executor | Pure `find*` / `plan*` function returning candidates plus `held`; separate `execute*` taking `Pick<ForgeAdapter, ...>` with `{ dryRun }`, continuing on a per-item failure. No adapter method is added | `scripts/lib/backlog-hygiene.ts:135,180,608,654` | V-INT-01..03 |
| Library purity | `lib/backlog-hygiene.ts` has no filesystem or process access; the CLI does config and queue I/O | `scripts/lib/backlog-hygiene.ts:11-12`, `scripts/backlog-hygiene.ts:60` | V-INT-01 |
| Guards | Reuse `prLinksIssue`, `isClaimStale`, `latestClosingPrActivity`, `ownLanes`, `laneOfLabel`; peers unreadable fails closed with `abortedReason` | `scripts/lib/backlog-hygiene.ts:150-173`, `scripts/lib/lane.ts:16-49` | V-INT-02 |
| Foreign-lane test | Same rule as `foreignLaneLabel`, with the claim-label lanes added to the own set (D3); do not write a third lane predicate | `scripts/lib/campaign-status/blocked-classes.ts:29` | V-INT-02 |
| Claim labels | `readClaimLabels` for release and repair; `claimLabelsOrCampaign` only at dispatch | `scripts/lib/claim-release.ts:67,81` | V-INT-02 |
| Phase labels | `adapter.setPhase` / `clearPhase` own the exclusive swap and label creation; `isPhaseLabel`, `phaseLabelFor`, `PHASE_LABELS` are the vocabulary; `phase:*` is never read as a claim | `scripts/lib/forge-adapter/phase.ts:4-43`, `forge-adapter/types.ts:247-250` | V-INT-02 |
| Fixed behaviours | One-value settings are constants in `config-defaults.ts`, not config keys | `scripts/lib/config-defaults.ts:1-20` | V-INT-01 |
| Tests | `bun:test`, in-memory fixtures (`makeIssue`, `makePr`, `makeFakeForge` recording `writes`), injected `now`, `adapter` and `peers`; the CLI-level stub is `scripts/lib/e2e/fake-forge.ts` (`ForgeState`, `handle`) when a test must go through `gh` | `scripts/backlog-hygiene.test.ts:13-90`, `scripts/lib/e2e/fake-forge.ts:14,106` | V-INT-01 |
| CLI flags | `parseFlags` and `unknownFlagKeys` from `lib/argv-flags.ts`; bad usage prints `USAGE` and exits 2. `backlog-hygiene.ts` does this inline in `main`; sibling CLIs throw `UsageError` through `runClaimCli`. The new subcommand extends the existing `main` and keeps exit 2 | `scripts/backlog-hygiene.ts:307-321`, `scripts/lib/argv-flags.ts:15,47`, `scripts/lib/claim-cli.ts:11` | V-INT-01 |
| Exit codes | 0 success, 1 failure or refusal with one stderr line, 2 usage | `scripts/release-claims.ts:14`, `scripts/lib/state-write-guard.ts:403-407` | V-INT-01 |
| Campaign comments | Any comment the campaign posts carries a `<!-- blackhole:<purpose> -->` marker and a row in `forge-sync.md` § Campaign Comment Identity Marker. State-label repair posts none | `scripts/lib/backlog-hygiene.ts:14-15`, `src/references/forge-sync.md:533-575` | V-INT-01 |
| Playbook source | Edit `src/` only; `references/`, `skills/` and `plugins/` end with the footer `GENERATED by scripts/build.ts` and are rebuilt; CI fails on uncommitted changes after `bun run build` | `references/forge-sync.md:578`, `.github/workflows/verify.yml:85-94` | V-INT-01 |
| Content budget | `src/references/*.md` at most 606 lines per file and 267 per section; `src/agents/*.md` 323; `scripts/checks/*.check.ts` 218 | `scripts/lib/build/content-gate-facts.ts:36-39` | V-INT-01 |
| Doc pins | `verify.stop-mode.test.ts` scans `phase-stop.md` § Usage stop for `blocked`, `failed`, `abandon`, `kill`, `abort` outside its one "Never on a usage stop:" list and anchors on `\n## Exit Invariants`; `lane-claim-docs.test.ts` needs `Lane claim` and `release-claims.ts` in `phase-stop.md`; `checkpoint.check.ts` needs the contiguous arrow chain | `scripts/verify.stop-mode.test.ts:158-193,260`, `scripts/lane-claim-docs.test.ts:16-47`, `scripts/checks/checkpoint.check.ts:43-53` | V-INT-01 |
| Queue field docs | A `QueueIssue` field is documented in `queue-dag.md` § Field rules | `scripts/lib/campaign-status/types.ts:27-28` | V-INT-01 |

## Dependencies

- T1 → T2 → T3 → T4 → T5 → T6: each reads symbols the previous one adds.
- T7 needs T4 (the report notes it documents) and T5 (the `check` command its pin names); T8 needs
  T1 and edits files T7 also touches, so it follows T7.
- T9 needs a released blackhole version containing T1-T8 that the monorepo vendors, and the
  owner's answer to its marker.
- T10 needs T5, T7 and T8, the owner's answer to its marker, and T9 merged or deferred by the
  owner in writing. T9 goes first so the claim backlog it switches on (25 of the last 60 closed
  invest issues carried `in-progress:*` on 2026-12-08) converges under the non-blocking cadence.
- External: `gh` authenticated for T6 and T9; `with-test-lock` on the workstation.
- Single-slot resources: none (no ADR number, no migration). The INDEX row is inserted at its path-sorted position.

## Dependency Blast-Radius

| Changed File | Downstream Consumers | Blast Radius |
|--------------|----------------------|--------------|
| `scripts/lib/backlog-hygiene.ts` | `scripts/backlog-hygiene.ts`, its two test files | LOW (additive exports) |
| `scripts/backlog-hygiene.ts` | Every consumer campaign through `forge-sync.md` § Backlog hygiene, `SKILL.md` step 5, the launch summary line | MEDIUM (new forge writes, new cadence) |
| `scripts/lib/campaign-status/types.ts` | `campaign-status` readers, `forge-sync`, `queue-migrate`, `peer-campaigns`, `campaign-record` | LOW (one optional field) |
| `src/references/checkpoint-protocol.md` and mirrors | Every orchestrator turn end on every host | HIGH (T10 only) |
| `src/references/phase-stop.md` | Every stop tier, `verify.stop-mode.test.ts`, `lane-claim-docs.test.ts` | MEDIUM |
| `<monorepo>/.blackhole/config.json` | The live invest campaign, `forge-sync.ts:319` lane hold | HIGH (T9 only) |

**Overall blast radius**: MEDIUM for T1-T8, HIGH for T9 and T10, which is why each ships alone.

## Blast Radius

| Surface | Outside the diff | Why it matters |
|---------|------------------|----------------|
| Callers | The orchestrator, through generated playbooks in every consumer install; `bun run backlog-hygiene` in `package.json` | A consumer on an older plugin cache keeps the bootstrap-only cadence until it updates; nothing breaks, repair just runs less often |
| Consumers | Five campaign configs on this workstation: invest monorepo, mercure, workflows, ssl-management, blackhole itself | Four have `claim_labels` unset, so claim repair plans nothing there; phase repair applies to all; park repair applies to none until an entry carries `park_kind` |
| Config | `claim_labels`, `catchup.lane`, `catchup.claim_lease_hours` are read, none is added; `.blackhole/config.json` in the monorepo is tracked and shared across accounts | T9's lane value changes what `forge-sync.ts:319` holds as another lane |
| Data | `queue.json` gains an optional field. `queue-migrate.ts` and `forge-sync.ts` rewrite entries by spread, `state-write-guard.ts` validates `status` and `phase` only, `campaign-status` ignores unknown fields | No migration; an old plugin reading a new queue ignores `park_kind` |
| CI | `verify.yml` runs `bun run test`, `bun run build`, `bun run verify` and fails on uncommitted changes after the build: `verify.stop-mode.test.ts`, `lane-claim-docs.test.ts`, `verify.checkpoint.test.ts`, the content gates (`forge-sync.md` at 590 of 606 lines) | These pin the playbook text the plan edits |
| API budget | Per turn: one `run` at turn start and one `check` at turn end, each 4 list reads plus one per claim label, plus at most 30 writes; one more `run` at stop. `forge-sync` reads the same lists separately | Shared 5,000 requests per hour; estimate at 6 turns per hour is about 70 reads plus at most 180 writes on a drifted consumer, near 0 writes once converged; T6 measures it |

**Safety fact**: on the day the planner ships, claim repair can write on exactly one of the five
consumer campaigns on this workstation, and no existing code reads the new names. Proven by two
read-only searches run for this plan (ripgrep through the Grep tool):

- `rg -c 'claim_labels|"catchup"|"lane"' <campaign>/.blackhole/config.json` for the five
  campaigns returned: monorepo `0`, mercure `0`, workflows `0`, ssl-management `1`
  (`153: "catchup": {`, no `claim_labels`, no `"lane"`), blackhole `1`
  (`139: "claim_labels": [` / `140: "in-progress:claude"`).
- `rg -c 'park_kind|planStateLabels' scripts src` in blackhole returned
  `No matches found — 0 total occurrences across 0 files`.

Because the planner reads `readClaimLabels` only (D3), four campaigns get zero claim writes until
their owner sets the key, and the fifth is this repository's own campaign, which T6 dry-runs first.

## Threat Model / STRIDE

No authentication, secret or network-exposure surface is added. The section is kept because the
plan adds forge writes made with the campaign's token and one path where queue text becomes a
label name (`park_kind`).

| Threat | Category | Severity | Mitigation | Status |
|--------|----------|----------|------------|--------|
| A label on an issue claims another lane's work as the campaign's | Spoofing | LOW | Lane labels are only compared; a foreign-lane or peer-claimed issue is held (matrix 9, 10) | Mitigated |
| A wrong or edited queue entry is projected onto forge labels | Tampering | MEDIUM | Writes limited to configured claim labels, `PHASE_LABELS` and `parkLabelOf` values (matrix 18); `park_kind` grammar rejects anything else (T1) | Mitigated |
| A label changes with no trace of who changed it | Repudiation | LOW | Every change is an action line in the `run` output and the report line; the forge timeline records the token's account | Mitigated |
| Issue bodies or labels leak into logs | Information Disclosure | LOW | The planner reads label names, numbers and timestamps only and prints issue numbers and label names | Mitigated |
| Per-turn reads and writes exhaust the shared API budget | Denial of Service | MEDIUM | `STATE_LABEL_WRITE_CAP`, `unverifiable` on a failed read, T6 measurement | Mitigated |
| Queue text creates an arbitrary label on the repository | Elevation of Privilege | LOW | `parkLabelOf` allows two fixed names and `blocked/` plus 1-40 characters of `[a-z0-9-]` | Mitigated |

## Edge Cases & Boundary Conditions

| Boundary Type | Scenario | Acceptance Criterion |
|---------------|----------|----------------------|
| Empty input | No queue file | Only closed issues carrying a claim label are planned (matrix 17) |
| Limit reached | Open issue list returns 1000 rows | Empty plan with `abortedReason` (matrix 15) |
| Invalid value | `park_kind` outside the grammar | No label, issue in `held` (matrix 14) |
| State transition | Entry leaves `blocked` and keeps `park_kind` | No park label is removed and the entry plans nothing (matrix 13, D6) |
| Vocabulary mismatch | Queue phase `review` with label `phase:loop` | No change (matrix 3) |
| Between phases | `ready` entry keeps `phase:plan` at a turn end | Counted as drift by `check`, cleared by the one repair pass (D9) |
| Partial failure | One label write throws | Later issues are still repaired; `failedCount` > 0 (T3) |
| Forge outage | List read throws during `check` | `unverifiable`, exit 0 (T5) |
| Cap boundary | Remaining budget smaller than the next issue's calls | That issue is deferred whole (T3) |

## Risk Assessment

| # | Risk | Severity | Mitigation |
|---|------|----------|------------|
| R1 | Drift that one repair pass cannot clear shows as a `label drift` blocking line on every turn (the checkpoint is always written, owner decision 2026-12-08) | MEDIUM | T10 ships alone and last; `check` returns `unverifiable` on any read it cannot trust; live entries are repaired first under the cap; T9 goes first so the claim backlog converges before the step can block; the T10 PR quotes `check` printing `clean` on the two live campaigns; the marker in T10 is answered before coding; reverting T10 is a prose and check revert with no data change |
| R2 | A wrong queue entry is projected onto forge labels | HIGH | Label families are closed (matrix 18); peer, lane, open-PR and lease holds; `--dry-run` output is quoted in the PR for both samples before the first live run |
| R3 | T9 with a lane other than `claude` makes `forge-sync.ts:319` hold the campaign's own claimed issues. D3 covers the planner only; `forge-sync` is unchanged by this plan | HIGH | T9's acceptance runs a `forge-sync` pass on a scratchpad copy and requires 0 another-lane holds naming `in-progress:claude`; the marker in T9 is answered before the edit; if the answer needs a `forge-sync` change, that is a separate plan (§ Stop Conditions 1) |
| R4 | `forge-sync.md` passes its 606-line budget (590 today) | MEDIUM | Rewrite § Backlog hygiene in place with net growth of at most 10 lines; the docs test asserts at most 600 lines; if the text does not fit, stop per § Stop Conditions rather than raising the budget |
| R5 | `verify.stop-mode.test.ts` fails on new `phase-stop.md` text | MEDIUM | Do not edit § Usage stop (it cites the drain tier by reference); keep the `## Exit Invariants` heading prefix; CI runs the test on the T7 push |
| R6 | Per-turn forge cost | MEDIUM | Cap constant; `detect` and `close` stay bootstrap-only (D8); T6 records requests spent; the ADR review trigger covers a later change |
| R7 | Two accounts share one claim label with no lane | MEDIUM | Peer-claimed issues are held, unreadable peers plan nothing; the launch line prints `claim_labels unset` or the consumer sets a lane (T9) |
| R8 | A park label does not exist on the forge | LOW | The GitHub and GitLab adapters create a missing label on add and the Gitea adapter creates it first (`orchestrator-dispatch.md:400`); a refused write lands in `failed` and the pass continues |
| R9 | Closed-issue window hides old stray labels | LOW | Targeted closed read per claim label (D7); the remaining blind spot is stated in `forge-sync.md` |
| R10 | The Gitea and GitLab adapters ignore `IssueListFilter.labels`, so the closed read per claim label is unfiltered there, up to each adapter's own list limit (the result is filtered again in `runHygiene`, so what it returns is used correctly, but a claim on a closed issue beyond that limit is missed) | MEDIUM | Before the every-turn cadence ships (T7), pass the label filter in `gitea.ts` and `gitlab.ts`; both files are outside § Critical Files, so that edit is an owner-gated deviation under Stop Condition 1. GitHub already filters server-side (`github-rest.ts:182`) |

## Stop Conditions

> On any condition below, halt and report (AskUserQuestion in an interactive session, a structured
> "halted" status otherwise) rather than improvising.

1. **Scope drift**: if a task needs a file outside § Critical Files, in particular
   `scripts/campaign-record.ts`, `scripts/lib/state-write-guard.ts`, `scripts/lib/forge-sync.ts` or
   a forge adapter, halt: D1 and the ADR's "no adapter method is added" rule say it should not.
2. **Budget or pin collision**: if `forge-sync.md` cannot take the cadence text within 600 lines,
   or a doc-pin test can only pass by weakening the pin, halt; do not raise a content budget or
   edit a pin's expectations to fit.
3. **Blocking step**: do not start T9 or T10 while their marker is unanswered, and do not open the
   T10 PR while `check` prints `drift` at a turn end of either live campaign.
4. **Test regression**: if a test outside the task's one file turns red on CI and the cause is not
   the task's diff, halt and report; test failures go to `x-tester`.
5. **Local load**: if a check would need more than one test file, a build other than
   `scripts/build.ts`, or `bun run verify`, push and read CI instead.

## Agent-Asset Ripple

| Asset file | Type of update | Why |
|------------|----------------|-----|
| `src/agents/orchestrator.md` | checklist line | The turn-end checklist gains the label check (T10) |
| `src/SKILL.md` step 5 | cadence text | Hygiene `run` moves to every turn (T7) |
| `documentation/decisions/ADR-067-…md` | pointer to ADR-082 | Its bootstrap-only cadence is amended (T7) |
| `ARCHITECTURE.md`, `AGENTS.md` | none | Neither states the hygiene cadence or lists its subcommands (`ARCHITECTURE.md:346` is about triage) |

## Execution Strategy

**Pattern**: Sequential. One implementation track at a time; at most one test process on the
workstation; a review may overlap the next task.

| Agent | Task(s) | Model | Delegation Contract |
|-------|---------|-------|---------------------|
| `/x-implement` session | T1-T5 | session model | **Objective**: implement one task at a time, test first. **Output format**: the diff plus the quoted output of the one scoped test file. **Scope**: the task's rows in § Critical Files only. **Tool guidance**: `with-test-lock bun test <one file> --timeout 60000` after the memory and load gate; never `bun test` bare, `bun run verify`, coverage or a build other than `scripts/build.ts`; no TODO comments; no AI attribution in commits or PRs. **Stop condition**: the task's acceptance criterion is met, or a § Stop Conditions rule fires. |
| `/x-implement` session | T6 | session model | **Objective**: size the cap from two dry runs. **Output format**: the numbers in the PR body. **Scope**: read-only forge calls, a scratchpad copy of the invest config and queue; `config-defaults.ts` only if the rule fires. **Tool guidance**: check the GitHub API budget first; `--dry-run` and `check` only, never a live `run` on invest. **Stop condition**: both samples quoted, or the budget check says stop. |
| `/x-implement` session | T7, T8 | session model | **Objective**: edit the playbooks in `src/`, regenerate, and pin the text. **Output format**: the diff and the docs test output. **Scope**: the `src/` rows of § Critical Files, ADR-067's pointer line, `scripts/state-label-docs.test.ts`; generated trees only through `bun run scripts/build.ts`. **Tool guidance**: the same one-file test rule; respect the doc pins in § Codebase Conventions; plain sentences, no restated rationale. **Stop condition**: `scripts/state-label-docs.test.ts` passes and `forge-sync.md` is at most 600 lines. |
| `/x-implement` session | T9 | session model | **Objective**: apply the consumer config in the monorepo once the owner has answered the marker. **Output format**: the one-file diff, the scratchpad `forge-sync` evidence, the PR with `Story: none`. **Scope**: `<monorepo>/.blackhole/config.json` only. **Tool guidance**: check the GitHub API budget first; the scratchpad copy for the sync pass; owner decision card before merge. **Stop condition**: criterion met, or the marker is unanswered. |
| `/x-implement` session | T10 | session model | **Objective**: add the precondition step and its pin. **Output format**: the diff and `verify.checkpoint.test.ts` output. **Scope**: T10's rows only. **Tool guidance**: as T1-T5. **Stop condition**: criterion met; not started before the T10 marker is answered. |
| `x-reviewer` | each PR | sonnet | **Objective**: read-only review against this plan and § Codebase Conventions. **Output format**: findings with V-code and severity. **Scope**: the PR diff. **Tool guidance**: no test runs; CI is the evidence. **Stop condition**: findings returned. |
| `x-tester` | any red CI job | sonnet | **Objective**: own the failure. **Output format**: cause and fix. **Scope**: the failing test and the task's diff. **Tool guidance**: reproduce only the one failing file, through `with-test-lock`. **Stop condition**: CI green on the pushed head. |

**Parallelization**: none. PR slicing, one push per review round: PR-A (T1-T4), PR-B (T5, T6),
PR-C (T7, T8), PR-D in the monorepo (T9, alone, owner-gated), PR-E (T10, alone, last).

## Verification Policy

CI is the verification authority. Locally: one scoped test file per task through
`with-test-lock`, and `bun run scripts/build.ts` to regenerate the trees. Never locally: the full
`bun run test`, `bun run verify`, coverage, `bun run e2e`. Before any local run:
`MemAvailable` ≥ 2500 MB, 1-minute load below 2 × cores, no other test process. A CI failure is
diagnosed from the job log and reproduced with that one file only. The evidence quoted in each PR
is the CI job name and status on the pushed head plus the one local file's output.

## Success Criteria

1. `scripts/lib/backlog-hygiene.test.ts` and `scripts/backlog-hygiene.test.ts` pass on CI with the
   new cases (10 grammar, 25 planner, 6 executor, 9 run, 5 check).
2. `backlog-hygiene.ts run --dry-run` on a fixture with an `in-flight` entry lacking labels prints
   `would repair #N` and a report line containing `state labels 1`, with 0 forge writes.
3. `backlog-hygiene.ts check` exits 1 on that fixture, 0 after `run`, 0 with `unverifiable` when
   the forge read throws, and 2 on an unknown flag.
4. `scripts/state-label-docs.test.ts` and `scripts/verify.checkpoint.test.ts` pass on CI; CI
   `verify` is green on every PR, including the content gates and the uncommitted-build check.
5. The PR-B body quotes N, the cap, `ceil(N / cap)` and the `check` verdict for both dry-run samples.
6. No file outside § Critical Files is changed, and `rg -n TODO` over the changed files returns
   no added line.

## Sprint Contract

### Machine-verifiable
- [ ] `with-test-lock bun test scripts/lib/backlog-hygiene.test.ts --timeout 60000` → 0 fail (T1-T3)
- [ ] `with-test-lock bun test scripts/backlog-hygiene.test.ts --timeout 60000` → 0 fail (T4, T5)
- [ ] `with-test-lock bun test scripts/state-label-docs.test.ts --timeout 60000` → 0 fail (T7, T8)
- [ ] `with-test-lock bun test scripts/verify.checkpoint.test.ts --timeout 60000` → 0 fail (T10)
- [ ] `bun run scripts/build.ts` → exits 0 and leaves no diff on a second run (T1, T7, T8, T10)
- [ ] CI job `verify` green on the pushed head of each PR
- [ ] `rg -c "from 'fs'" scripts/lib/backlog-hygiene.ts` → no match

### Human-verifiable
- [ ] Owner answers the T9 marker (lane value in a shared tracked config) and approves PR-D by decision card
- [x] Owner answered the T10 marker on 2026-12-08: checkpoint with a drift line
- [ ] Owner reads the two dry-run samples in PR-B before the first live `run` on invest

## Story Impact

None. Campaign tooling only; no user story is added, edited or retired. The monorepo PR for T9
carries `Story: none`.

## Plan Quality Gate

- [x] Task acceptance criteria: 10/10 tasks carry a measurable criterion
- [x] Critical file existence: every `Modify` path exists at `3790a4a`; `scripts/state-label-docs.test.ts` is the one new file
- [x] Dependencies: explicit per task and in § Dependencies
- [x] Risk concreteness: 9/9 mitigations are concrete actions
- [x] Success criteria: 6/6 measurable
- [x] Boundary conditions: 9 listed for the parser, planner and executor (advisory)
- [x] Stop conditions: 3 HIGH risks and a `## Stop Conditions` section with 5 rules (advisory)
- [x] Codebase conventions: 15 rows cover the planner, CLI, test, config, playbook and doc-pin touchpoints
- [x] Blast radius: `## Blast Radius` present with a safety fact backed by two executed searches
