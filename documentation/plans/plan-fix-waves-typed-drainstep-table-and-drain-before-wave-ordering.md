---
type: plan
summary: "Plan for issue 1787: replace needsDrain with a typed drainStep table, drain-before-wave sort key, owner and foreign gate on ready entries, dependency hold at any wave, merge actions in mergeNextOrder order, actions and held reasons in the Roadmap row"
status: archived
outcome: implemented
review_trigger: "on issue-close #1787"
created: 2026-12-02
last_updated: 2026-12-02
related: []
---

# Plan - Issue #1787

## Objective

Slice S2 of the owner-approved wave-plan design (#1785, approved 2026-12-02, core first). Pareto: gain 9, effort 4, priority 63 (>= 30, plan proceeds).

Replace `needsDrain` in `scripts/lib/pareto-order.ts` with a typed, closed `drainStep(issue) -> {kind: worker|action|held, step|action|reason, weight}` table, and make drain-before-wave the sort key (drain -> wave -> pin -> priority -> effort -> number). Gate owner and foreign notes on `ready` entries too, hold a new issue behind an unmet dependency at any wave, order merge actions by the existing `mergeNextOrder`, and show actions and held reasons in the Roadmap row and the roadmap render.

Why it is a bug today (all on origin/main `4d414bffd`, each red-first):
- `x.wave - y.wave || x.drain - y.drain` (`scripts/lib/pareto-order.ts:87`) ranks a wave-0 new issue before a wave-1 drain PR, and `selectBatch` cuts to the lowest wave (`:99-105`), so the drain PR is dropped from the batch.
- `needsDrain` drops `delivered-at-LGTM` / `needs-chef` entries outright (`:13-27`): an LGTM PR that needs a `merge-gate` action, or a visible `held owner-merge` reason, is absent from the output.
- `isCandidate` accepts every `status: ready` entry (`:31`), so a `ready` + `awaiting-user` entry is selected.
- `selectBatch` selects a wave-1 issue whose dependency is still unmerged whenever wave 0 is empty.

Dependency: this slice builds on #1786 (S1), PR #1806, head `49ca9aed2`, LGTM, merging. S1 adds `QueueIssue.pr_facts {state, verdict, mergeable, read_at}`, `ac_count`, the `linked-pr-landed #P` / `pr-closed-unmerged #P` notes, and adds `linked-pr-landed` to `OWNER_GATE` in `pareto-order.ts`. S2 reads `pr_facts` and those notes, so branch from `origin/main` once #1806 has merged; if it has not, branch from `49ca9aed2` (same regions of `pareto-order.ts` and `types.ts` are touched, expect a rebase, not a redesign). Do not start from `4d414bffd` alone: `pr_facts` would not exist.

Out of scope (later slices): `planWave`, `wave-plan.ts`, `ROUTE_CHAINS`, the receipt and guard binding (S3-S5), deleting `scripts/pareto-order.ts` (S3). The CLI keeps printing `selectBatch`'s array.

## Touch-Paths
- `scripts/lib/pareto-order.ts`
- `scripts/lib/pareto-order.test.ts`
- `scripts/lib/wave-shape.ts` (new: `STEP_WEIGHT`, the one light/heavy definition; S3 adds `ROUTE_CHAINS` to it)
- `scripts/lib/wave-shape.test.ts` (new)
- `scripts/lib/campaign-status/types.ts` (add optional `QueueIssue.dispatch`)
- `scripts/lib/campaign-status/roadmap-row.ts`
- `scripts/lib/campaign-status/roadmap-row.test.ts`
- `scripts/lib/roadmap/render.ts`
- `scripts/lib/roadmap/render.test.ts`
- `src/references/queue-dag.md` (notes tokens, `dispatch` field row, Steps 4-5)
- `src/references/merge-gate.md` (which refusal writes which note token)
- `src/references/phase-loop.md` (line ~280, Next batch wording)
- `src/references/launch-gate.md` (line ~89, Roadmap row wording)
- `src/references/coordinator-dashboard.md` (line ~65, Roadmap row wording)

plus all generated dist trees per `scripts/lib/build/targets.ts` (run `bun run build`; `scripts/**` and `src/**` both compile into them).

Owner-gated paths: the repo has no `contributor-contract.json` (checked with `git ls-tree -r origin/main`), so none of the paths above is owner-gated.

## Documentation Impact
`src/references/queue-dag.md`, `merge-gate.md`, `phase-loop.md`, `launch-gate.md`, `coordinator-dashboard.md` (all in Touch-Paths; they describe the order and the note vocabulary this slice changes, so they ship in the same PR, `V-DOCSYNC-01`). `documentation/decisions/**`: None, the ADR for the wave-plan check and receipt belongs to S4 (design section 3). No new `documentation/` file is authored by hand; the durable plan body is staged and carried. Search-before-write considered: `doc-related.ts` returned no related doc and no duplicate plan.

## Critical Files
- `scripts/lib/pareto-order.ts`
- `scripts/lib/merge-next.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/lib/roadmap/render.ts`

## Codebase Conventions
- **Pure lib, thin CLI.** `scripts/lib/pareto-order.ts` is a pure function over the queue's `issues` (no I/O); `scripts/pareto-order.ts` only reads `queue.json` and prints `selectBatch`. Keep that split.
- **Reuse, never reimplement (`V-INT-02`).** Merge actions are ordered by `mergeNextOrder(issues, trunkFixIssues(issues))` (`scripts/lib/merge-next.ts:151`, `:46`), the same call `campaign-status/dashboard.ts:308` and `decide-round.ts:104` make. The verdict comes from `PrFacts.verdict` (S1, built with `reviewOf`, `campaign-status/pr-signals.ts:30`), never re-parsed from labels here.
- **Regexes for notes.** Existing shape: anchored regexes for foreign and delivered (`^(?:another lane|open PR|another session):`, `^(?:delivered-at-LGTM|needs-chef)`), substring tokens for owner gates (`awaiting-user|awaiting-plan|waiting-on-trunk-fix|linked-pr-landed`). Keep the anchoring semantics (existing test "foreign and delivered notes match only at the start; owner-gate tokens match as a substring").
- **Stored priority is never recomputed** (`pareto.priority`); pins are `queue.user_queue_order` positions, unpinned last.
- **Tests**: `bun:test`, `describe/test`, fixtures from small helpers (`ready()`, `p(gain, effort)`); one `describe` per exported function. A regression test may carry its issue number in its title only; no issue numbers or change history in source comments (`V-DOC-06`), one canonical rationale per concept (`V-DOC-05`).
- **Build outputs**: `scripts/**` and `src/**` compile into committed trees; regenerate with `bun run build`, never hand-edit them.
- **Note tokens are a closed vocabulary** documented once in `queue-dag.md`'s `notes` row; code cites it (no second list, `V-DRY-01`).

## Database/API Schema Changes

`queue.json` per-issue entry, one optional field added (type in `types.ts`, row in `queue-dag.md` Per-issue fields; absent on every legacy entry, so no migration and the write guard's enum checks are unaffected):

```ts
/** Live worker stamp, written through the state guard at spawn and cleared at triage (S4/S5 write it; this slice only reads it). */
dispatch?: { receipt_id: string; role: string; step: string; at: string };
```

Exported API of `scripts/lib/pareto-order.ts` (`V-API-01` baseline):

```ts
export type DrainWorkerStep = 'review' | 'fix-round' | 'ci-fix' | 'rebase' | 'promote-artifact';
export type DrainAction = 'merge-gate' | 'fix-metadata';
export type HeldReason = 'running' | 'owner-merge' | 'owner' | 'trunk-fix' | 'foreign' | 'pr-state-unknown';
export type DrainStep =
  | { kind: 'worker'; step: DrainWorkerStep; weight: 'light' | 'heavy' }
  | { kind: 'action'; action: DrainAction; weight: 'light' }
  | { kind: 'held'; reason: HeldReason; weight: null };
export function drainStep(issue: QueueIssue): DrainStep | null;   // null: no live PR and no stamp, not drain work
export function readyHold(issue: QueueIssue): 'owner' | 'foreign' | 'trunk-fix' | null;
export function heldOf(issues: Issues): Array<{ issue: number; reason: HeldReason }>;
// kept, same signatures: waveOf, orderIssues, orderReady, selectBatch, unscoredIn
// removed: needsDrain
```

`scripts/lib/wave-shape.ts`: `export const STEP_WEIGHT: Record<DrainWorkerStep | DrainAction, 'light' | 'heavy'>` (review, promote-artifact, merge-gate, fix-metadata light; fix-round, ci-fix, rebase heavy). The step types are declared in `wave-shape.ts` and re-exported by `pareto-order.ts` so the weight table and the step vocabulary share one definition.

`drainStep` evaluation order (first match wins; the design's closed table made total), for a non-done entry with a numeric `pr` or a `dispatch` stamp:

| # | Condition | Result |
|---|---|---|
| 1 | `dispatch` present | held `running` |
| 2 | notes start `another lane:` / `open PR:` / `another session:` | held `foreign` |
| 3 | notes contain `awaiting-user`, `awaiting-plan` or `linked-pr-landed` | held `owner` |
| 4 | notes contain `waiting-on-trunk-fix` | held `trunk-fix` |
| 5 | notes start `delivered-at-LGTM` or `needs-chef` | held `owner-merge` |
| 6 | `pr_facts` present and `pr_facts.state !== 'open'` | held `pr-state-unknown` |
| 7 | verdict (`pr_facts.verdict`) null or not LGTM / NEEDS_CHANGES / CRITICAL_ISSUES | worker `review` (light) |
| 8 | verdict NEEDS_CHANGES or CRITICAL_ISSUES | worker `fix-round` (heavy) |
| 9 | notes contain token `ci-red` | worker `ci-fix` (heavy) |
| 10 | `pr_facts.mergeable === false`, or notes contain `restack` or `merge-conflict-semantic` | worker `rebase` (heavy) |
| 11 | notes contain token `artifact-unpromoted` | worker `promote-artifact` (light) |
| 12 | notes contain token `label-missing` | action `fix-metadata` |
| 13 | otherwise (verdict LGTM, including `mergeable: null`, which never counts as clean) | action `merge-gate` |

Decisions recorded here (not open questions):
- **Absent `pr_facts`** (a legacy queue before the first S1 sync) reads as `open` with verdict null, so an unstamped in-flight PR at phase review resolves to `review`. Only an explicit non-`open` state holds.
- **Note tokens** `ci-red`, `restack`, `artifact-unpromoted`, `label-missing` are this slice's closed vocabulary: the design names the inputs but no spelling. `queue-dag.md` defines them once and `merge-gate.md` names the refusal that writes each. A token an old merge gate never wrote leaves the entry at `merge-gate`, which re-reads state, so nothing dispatches wrongly.
- **Verdict is the label, not the head.** `pr_facts` has no head SHA, so a verdict can lag one sync behind a push (design failure mode 3, at most one wave of latency); the `merge-gate` action re-reads the label with its head.
- **`blocked` entries with a PR** keep today's behaviour (the note decides): `merge-conflict-semantic:<files>` gives `rebase`, an owner or foreign token holds. No new status gate.
- **Dependency hold** applies to new `ready` issues at any wave, in `selectBatch` only: an unmet `depends_on` excludes the issue even when wave 0 is empty. A drain PR with an open dependency is not held (a stacked child still needs review and fix rounds; `mergeNextOrder` already puts it behind its parent). `orderReady` keeps listing later-wave ready issues so the run-order display is unchanged.
- **Wave applies to new issues only.** A drain entry sorts with wave key 0 and the roadmap shows it under `Now`.
- **Group order**: action (0), worker (1), everything else (2: new ready, held, other open). Actions order by their index in `mergeNextOrder(...).items`; an action on a cycle or absent from it follows by issue number. Groups 1 and 2 order by wave (drain 0), pin, priority desc, effort asc, number.
- **`selectBatch`** returns spawnable work only: workers, then new issues; actions and held entries take no slot. The lowest-wave cut is removed (with the dependency hold every spawnable new issue is wave 0, so the cut is dead code).

## Execution Strategy & Stop Conditions
- If #1806 (S1) has not merged and `49ca9aed2` no longer resolves, then stop and return `blocked` naming S1 as the unmet dependency; never re-implement `pr_facts` here.
- If `mergeNextOrder` cannot be imported from `pareto-order.ts` without a module cycle (`pareto-order.ts` is imported by `roadmap/render.ts` and `roadmap-row.ts`; `merge-next.ts` imports `forge-deps`, `stack-overlap`, `stack-parent`), then abort that import and halt for review rather than copying its ordering logic.
- If CI shows a `V-CONTENTGATE-01` ceiling breach on `queue-dag.md` or `phase-loop.md`, then trim the prose added by this slice; never raise a ceiling.
- If `bun run build` changes a file outside the generated trees and the Touch-Paths, then revert that change and stop.
- If CI fails on a test unrelated to `pareto-order`, `wave-shape`, `roadmap-row` or `roadmap/render`, then report it in `worker_json` and file a forge issue; do not widen the diff.

## Task Breakdown
- [ ] **T0 Baseline (CI only, no local test run)**: record the head SHA of the base and read its CI state via `gh pr checks`. — **AC**: the completion evidence quotes the base SHA and its CI status; no test command is run on the workstation.
- [ ] **T1 Types**: add `dispatch?: { receipt_id: string; role: string; step: string; at: string }` to `QueueIssue` with a one-line doc comment; add its row to `queue-dag.md` Per-issue fields. — **AC**: `grep -n "dispatch?" scripts/lib/campaign-status/types.ts` returns one line, the `queue-dag.md` field table has a `dispatch` row, and typecheck passes in CI.
- [ ] **T2 STEP_WEIGHT**: create `scripts/lib/wave-shape.ts` (step types and `STEP_WEIGHT`) and `wave-shape.test.ts`. — **AC**: the test asserts all 7 entries and that `Object.keys(STEP_WEIGHT)` equals exactly the union of the worker steps and actions; CI green.
- [ ] **T3 Red-first tests (written first, never run locally)**: in `pareto-order.test.ts`: (a) a wave-1 drain PR ranks before a wave-0 new issue in `orderReady` and `selectBatch(..., 2)` (replaces the "does not leapfrog a wave-0 ready issue" test, which encodes the old key); (b) a `delivered-at-LGTM` entry gives `{kind:'held', reason:'owner-merge'}` and is listed by `heldOf`; (c) a `ready` + `awaiting-user` entry is absent from `orderReady` and `selectBatch` and listed by `heldOf` as `owner`; (d) one `test.each` row per table row 1-13 asserting the exact `DrainStep`; (e) an LGTM fixture gives action `merge-gate`, and two LGTM PRs where the lower-numbered, higher-Pareto #A is stacked on #B order `[B, A]` in `orderReady` by `mergeNextOrder`; (f) a stamped entry is held `running`, an unstamped in-flight PR at phase `review` with no `pr_facts` gives `review`; (g) `selectBatch` excludes a ready issue with an unmet dependency when wave 0 is empty; (h) actions never appear in `selectBatch` output. — **AC**: each of (a)-(h) exists as a named test; (a), (b), (c) and (g) fail against `4d414bffd` (red-before-green, `V-TEST-11`, `V-UNFALSIFIABLE-01`), shown by the failing assertion lines CI printed for a test-only first commit (or quoted in the PR body `## Proof`); all pass after T4.
- [ ] **T4 Implement drain table and ordering** in `scripts/lib/pareto-order.ts`: add `drainStep`, `readyHold`, `heldOf` and the types; delete `needsDrain`, `isCandidate` and the blanket `DELIVERED` drop (keep `FOREIGN_HOLD` and `OWNER_GATE` as the regexes rows 2-5 use); `orderIssues` ranks `group -> wave (drain 0) -> pin -> priority -> effort -> number`, actions by `mergeNextOrder`; `orderReady` lists actions, workers and the `ready` entries `readyHold` does not hold; `selectBatch` as specified above; `unscoredIn` unchanged; header comment states the new key once. — **AC**: all T3 tests pass in CI; `grep -rn "needsDrain" scripts src` returns nothing; the pre-existing tests unrelated to drain (waveOf, pins, priority order, unscoredIn) pass unmodified; the unmodified `scripts/pareto-order.test.ts` stays green.
- [ ] **T5 Roadmap display**: `roadmap-row.ts` prints `#N <step|action>` for drain entries (`#12 merge-gate`, `#13 review`), `#N P56` / `#N unscored` for new issues, and a `held: #3 owner, #7 running` segment from `heldOf` (capped at `ROADMAP_TOP`, remainder `+N`) before the re-score count; its `consequence` names actions and held reasons and stays within `MAX_CONSEQUENCE_CHARS`. `roadmap/render.ts` prefixes `why` with `drain: <step>` / `action: <action>` / `held: <reason>`, treats drain entries as horizon `Now`, and its header text reads `drain (open PRs that still need work), dependency wave, owner pins, ...`. Both read `drainStep` / `heldOf` / `orderIssues`; no second selector. — **AC**: `roadmap-row.test.ts` and `render.test.ts` gain tests for an action row, a worker row, a held segment and the `Now` placement of a wave-1 drain PR; pre-existing expectations change only where the new text appears (snapshot header, `consequence`); CI green.
- [ ] **T6 Prose**: `queue-dag.md` notes row gains `ci-red`, `restack`, `artifact-unpromoted`, `label-missing` with one-line meanings, and Steps 4-5 cite `drainStep` (closed table) and the new key instead of restating the old drain rule; `merge-gate.md` names, at the refusal sites (red `ci-verdict`, section 5 review artifact, `pr-lint` label failure), the token each writes; `phase-loop.md`, `launch-gate.md`, `coordinator-dashboard.md` one-line wording matches. — **AC**: `grep -n "drain first\|drain-first" src/references/{queue-dag,phase-loop,launch-gate,coordinator-dashboard}.md` shows only the new wording; each of the four tokens is defined exactly once in `queue-dag.md`; the playbook, content-gate and gate-resolution checks pass in CI.
- [ ] **T7 Build and CI**: `bun run build` (src/scripts changed: generation, not testing), commit, push, read CI with `gh pr checks <pr> -R CorentinLumineau/blackhole`; on a failure read `gh run view <id> --log-failed -R CorentinLumineau/blackhole` and fix in one batched push. — **AC**: `git status` is clean after the build; every check on the PR head is green, job names and statuses quoted in `worker_json`; the PR body carries `Closes #1787`, `Part of #1785` and a `## Proof` section.
- [ ] **T8 Scout Check**: improve one thing inside the diff, or record "code already clean". — **AC**: an Improvement Record line in the PR body.

## Sprint Contract
Done means: the four issue ACs hold as passing CI tests (wave-1 drain before wave-0 new; LGTM -> `merge-gate` action in `mergeNextOrder` order; stamped -> held `running` and unstamped in-flight review PR -> `review`; `ready` + owner note not selected); the three red-first conditions are shown red on the base; `needsDrain` no longer exists; the Roadmap row and render show actions and held reasons; docs and generated trees ship in the same PR; CI is green on the pushed head. No test is run locally (owner rule); CI is the verifier. Estimated 300-400 changed lines including tests, one PR.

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
| `ac_facts_literal_bump` | PASS |
