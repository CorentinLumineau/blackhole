---
type: plan
summary: "Plan for issue #4143: wave-plan accepts an owner-instruction skip only when owner-decisions.json records the instruction, and the orchestrator is pointed to the holds that keep host-only work out of a wave"
status: archived
outcome: implemented
review_trigger: "on issue-close #4143"
created: 2026-12-31
last_updated: 2026-12-31
issue: "#4143"
track: standard
---

# Plan - Issue #4143

## Objective
Stop wave logs from recording owner instructions that nobody gave, and give an issue with no unattended work a true exit.

- **Criterion 1** (host-only work is not `ready` for unattended slots): met by holds that already exist (`decisions.owner_gate.hold_labels`, or a parked question). This change adds the pointer text and pins both exits with tests. No new skip reason, config key, proposal field or ADR.
- **Criterion 2** (#11710, #11752, #11623 and #10077 carry the right state): **not delivered here**. They are issues of the consumer repository. The consumer lists its label names in `hold_labels`, then labels or parks each of the four (monorepo#12282). The PR body says so and does not claim the box.
- **Criterion 3** (`owner-instruction` only with a reference): met by code. The reference is the last ruling on the issue or its PR in `owner-decisions.json`, when it is neither a hold, a card answer nor a `resolve: recommended` row. No record: `check` refuses with R3, exit 1. A gate answer recorded in plain form still passes (Known limits).

**Stacked on `origin/claude/issue-4136` (head 07f81b473, unmerged).** Branch from it, open the PR on it, and take every line number below for `scripts/wave-plan.ts`, `scripts/lib/wave-plan.ts` and `scripts/lib/wave-plan-rules.ts` from that branch. `plan_base_commit` is the `origin/main` baseline.

**Pareto**: the issue body and queue entry record gain 4, effort 4, priority 28. This plan scores gain 5, effort 4, priority 35: the observed harm is a falsified owner audit trail (about 70 rows in one round) plus free work a slot could not start, against a small single-concern change in seven source files. No anchored 1-10 scale exists for either term, and gain is the hinge: at gain 4 the score is 28, under the floor of 30. The owner may veto on that.

## Touch-Paths
- `scripts/lib/hold-rulings.ts`
- `scripts/lib/pareto-order.ts`
- `scripts/lib/wave-plan-rules.ts`
- `scripts/lib/wave-plan.ts`
- `scripts/lib/wave-receipt.ts`
- `scripts/lib/pace-log.ts`
- `scripts/wave-plan.ts`
- `src/references/orchestrator-runtime.md`
- `src/references/config-template.md`
- `src/references/blackhole-vcodes.md`
- `scripts/lib/hold-rulings.test.ts` (new)
- `scripts/lib/wave-plan-rules.test.ts`
- `scripts/lib/wave-plan.test.ts`
- `scripts/lib/wave-receipt.test.ts`
- `scripts/lib/pace-log.test.ts`
- `scripts/wave-plan.test.ts`

plus all generated dist trees per `scripts/lib/build/targets.ts` (run `bun run build`; never hand-edit them).

## Documentation Impact
- `src/references/orchestrator-runtime.md` (lines 36-37): when `owner-instruction` passes, what a row needs, and what to do with an issue that has no unattended work.
- `src/references/blackhole-vcodes.md` (line 158, V-WAVE-01): R3 reads "not a Pareto prefix of the plan without a closed skip reason, or with an `owner-instruction` skip that no recorded instruction backs". Severity and the other rules stay.
- Source comments that state the old rule: `scripts/lib/wave-plan.ts:27` (R3) and `:65` (`held` is no longer exactly the proposal: `ref` comes from `owner-decisions.json`), and `scripts/lib/wave-plan-rules.ts:125`.
- `src/references/config-template.md` (line 83, `decisions.owner_gate` row): one clause, `hold_labels` also serves an issue with only a host or attended step left, for example `blocked/host-step`; names match exactly.
- No change to `src/references/blackhole-state.md`: its `wave-receipt.json` row lists top-level fields only. No new document, no ADR.

## Critical Files
- `scripts/wave-plan.ts`
- `scripts/lib/wave-receipt.ts`
- `scripts/lib/hold-rulings.ts`

## Codebase Conventions
- Decision rows are read through `readDecisions`; `heldQueue` in `scripts/wave-plan.ts` already reads them strictly, so a corrupt file exits before the new read.
- Issue and PR binding of a ruling: `applyAnsweredHolds` (`scripts/lib/owner-hold.ts:30`) passes the issue number and, when numeric, the PR.
- Optional data is added to a hash only when present (`ghBudget` in `buildReceipt`), so existing ids do not change.
- Predicates on rulings live in `scripts/lib/hold-rulings.ts` beside `covers` and `saysHold`; reuse both.
- Shipped text stays generic (ruling R-008): no consumer names in `src/` or `scripts/`.

## Database/API Schema Changes
Public surface (what others depend on):

| Surface | Change |
|---|---|
| `WaveInput` (`scripts/lib/pareto-order.ts:306`) | new optional `ownerInstructions?: ReadonlyMap<string, string>`, unit id (`repo#issue`) to `"<date> <words>"`; absent backs no skip; top level, never inside `campaigns` |
| `check` behaviour | `owner-instruction` without a recorded instruction: one R3 violation, exit 1, no receipt, no pace-log row; the printed `expected` plan keeps that issue, so it can be proposed verbatim |
| `Receipt.held` (`wave-receipt.json`) | rows become `{ id: string; reason: string; ref?: string }`; `ref` is set by `buildReceipt` from the map, only for `owner-instruction`; a `ref` typed in the proposal is never copied |
| `receipt_id` | hashes `id:reason`, plus `:ref` only when present; a receipt without `ref` keeps its id |
| `pace-log.jsonl` `receipt.held` | `o/a#1: owner-instruction (2026-12-30 <words>)`; unchanged without a `ref` |

R3 message, verbatim: ``owner-instruction for <id>: owner-decisions.json records no instruction of the owner as the last ruling whose `refs` name it or its PR. An issue with no unattended work left is not a skip: give it a label of decisions.owner_gate.hold_labels, or park it as an owner-gated question``. It does not print the recording command, which would invite an invented row.

Internal change, new helper in `scripts/lib/hold-rulings.ts` after `stands`:

```ts
/**
 * The owner's instruction in force on one of `refs`: the last ruling on them, unless it answers a question. PR and BR card
 * answers and `resolve: recommended` rows carry the arrow; a gate answer recorded in plain form cannot be told apart.
 * A hold releases nothing, so it is passed over.
 */
export const instructionOn = (decisions: OwnerDecision[], refs: number[]): OwnerDecision | undefined => {
  const last = decisions.findLast((d) => covers(d, refs) && !saysHold(d));
  return last && last.answer === undefined && !last.text.includes(' → ') ? last : undefined;
};
```

The arrow test is required: PR and BR card answers, `(resolve: recommended)` rows and old `resolve` rows carry no `answer` field.

Second internal change: a skip R3 refuses must stay in the `expected` plan. Today `checkProposal` hands every declared skip to `planFor`, so the printed plan drops the refused issue and proposing that plan fails R3 again. One predicate in `scripts/lib/wave-plan-rules.ts`, used by both sites:

```ts
/** An `owner-instruction` skip no recorded instruction backs: R3 refuses it, and the expected plan keeps its issue. */
export const isUnbacked = (input: WaveInput, s: { id: string; reason: string }): boolean =>
  s.reason === 'owner-instruction' && !input.ownerInstructions?.get(s.id);
```

`checkProposal` calls `planFor` with `skips.filter((s) => !isUnbacked(input, s)).map((s) => s.id)`. `ctx.skips` still holds every declared skip, so R3 reports the refused one once and does not also report it as passed over. An unknown reason word keeps today's behaviour.

## Dependency Blast-Radius
| Consumer of `Receipt.held` / `WaveInput` | Classification | Note | Verification |
|---|---|---|---|
| `scripts/lib/wave-receipt.ts:39` `receiptId` | TRANSPARENT without `ref` | changed in this plan | reasoned: `:ref` appended only when present |
| `scripts/lib/wave-receipt.ts:44-61` `readReceiptFile` | TRANSPARENT | shape check only requires `held` to be an array | reasoned: read the check |
| `scripts/lib/wave-receipt.ts:65-69` `unitKeys` | TRANSPARENT | reads `id` only | reasoned: read the function |
| `scripts/pace-log.ts:31-39,87` re-record from `wave-receipt.json` (replaces the row `check` wrote) | TRANSPARENT | passes `held` through; no code change | new test beside `scripts/wave-plan.test.ts:913` |
| `scripts/lib/pace-log.ts:30,75,95` `ReceiptInput`, `buildPaceRecord`, `isReceipt` | TRANSPARENT without `ref` | first two changed; `isReceipt` unchanged | reasoned: read the three sites |
| older installed plugin reading a receipt with `ref` | BREAKING (fails closed) | computes another id and refuses; a new `check` with one version clears it | reasoned: hash input differs |

## Execution Strategy & Stop Conditions
- If `origin/claude/issue-4136` has moved, merged or been closed, then halt and re-read its head (after a merge, branch from `origin/main`) before editing; never rebase or force-push it.
- If an existing test other than `scripts/lib/wave-plan-rules.test.ts:168` needs its expectation changed, then halt and report it: the change is meant to be additive.
- If the pinned `receipt_id` of a receipt without `ref` differs from the value the unchanged code computes, then revert the `receiptId` edit and redo it.
- If `bun run build` changes a file that does not mirror a Touch-Path, then halt and report the file instead of committing it.
- If a content gate rejects the added text for a line or size budget, then halt and shorten the text; never raise the budget.

Known limits, accepted by the design (report in the PR, do not widen the change):
- The record is not proof that the owner spoke (`campaign-record.ts decision` checks shape, not author), and wording is not judged.
- A gate answer recorded in plain form (`clarify-gates.md` records every gate answer as `decision --text` with no arrow, as `phase-catchup.md` does an adoption) also backs a skip, for example "Split approved" with `--refs`.
- `--refs` is optional when recording, so an existing row without `refs`, or one naming only the issue to do first, backs no skip.
- An instruction given as an answer, or with ` → ` in its text, does not count. A later answer on the same issue ends an instruction. Recording identical words again the same day is deduplicated.
- `instructionOn` takes the last row in file order, while `holdInForce` compares dates: after a state merge that appends an older row last, the two can read the order differently (not stated in the design).
- `clarify-pending` and `peer-claim` stay unverified: file a follow-up issue.
- A hold label stays until a person removes it, and does not hold an issue that already has a PR or a live worker.

## Design claims checked
The design claims this plan relies on were read in the code. Corrections:
- **A plain row is not always an instruction.** The design (and its docstring) reads an answer recorded with `decision` as arrow text. Gate answers are recorded in plain form (`clarify-gates.md:163-165`). Kept the helper, corrected the text, added a Known limit.
- **The park exit needs "owner-gated".** Under `decisions.resolve: recommended`, `askOrPark()` answers any other question itself. The design's R3 message gains those words and the `refs` clause.
- **The park test proved nothing.** Every `blocked` entry without a PR or dispatch is left out of the plan (`isCandidate`), parked or not. Dropped from the design's test list; `scripts/lib/forge-sync.test.ts:2010` already shows that a pending decision keeps a parked entry `blocked`, which is what makes that exit hold.
- **The design did not cover the `expected` plan** after a refusal; see the second internal change.
- Only the unknown-reason R3 refusal (`wave-plan-rules.ts:130`) lists the three reasons; the passed-over refusal lists none.
- The forge-sync release lines it cites are in `scripts/lib/forge-sync.ts`, not the `scripts/forge-sync.ts` CLI.
- Confirmed: `isProposal` does not check a skip row's `id`, so a numeric id reaches R3.
- Not checked (used only for rejected options): `initiative-design.ts:58`, `questionOf`.

Critique points: all eight hold and are applied. One offered alternative is rejected: requiring `<question> → <answer>` for gate answers in `clarify-gates.md`. It changes how every gate answer is recorded, which the design did not ask for, and does nothing for existing rows; the Known limit states the gap instead.

## Task Breakdown
- [ ] **TDD Baseline Verification**: on the branch cut from `origin/claude/issue-4136`, run the specs in Touch-Paths that exist, one at a time through `with-test-lock`. — **AC**: pass/fail counts per spec quoted before any edit.
- [ ] **Write Failing Tests, `instructionOn`** (`scripts/lib/hold-rulings.test.ts`): returns a plain row naming the issue, or only its PR; returns none for a row with `answer`, a `Merge PR #9? → Approve` row, a `(resolve: recommended)` row, a row without `refs`, a row naming another issue, and an instruction followed by a later answer; an instruction followed by a card Hold is still returned; of two instructions the later one; a gate answer recorded in plain form is returned (pins the known limit). — **AC**: each case is a test and fails before the helper exists.
- [ ] **Failing tests, R3** (`scripts/lib/wave-plan-rules.test.ts`): line 168 passes `ownerInstructions`; one R3 violation naming the id and `hold_labels` when the map is absent or lacks the id; a numeric skip id is refused without a throw; an instruction on `a#1` does not back a skip of `b#1`; `clarify-pending` and `peer-claim` need nothing new. — **AC**: the refusal cases fail before implementation; the map key is the unit id `${repo}#${key}` built from the `repo` of `scripts/wave-plan.ts:247`.
- [ ] **Failing tests, expected plan** (`scripts/wave-plan.test.ts`): two ready issues and one slot; propose the second and skip the first as `owner-instruction` with no record. Then propose the printed plan verbatim. — **AC**: R3 names the first id, `expected.units` contains it, the second `check` exits 0; fails before implementation.
- [ ] **Failing tests, receipt and pace log** (`scripts/lib/wave-plan.test.ts`, `scripts/lib/wave-receipt.test.ts`, `scripts/lib/pace-log.test.ts`): `held[].ref` stored when the map has the id; a typed `ref` not copied; `peer-claim` never gets one; `ownerInstructions` leaves `inputs_digest` unchanged; an entry for an issue not skipped leaves `receipt_id` unchanged; a receipt without `ref` has a pinned literal id; an edited or removed `ref` is refused; the pace-log row prints it in brackets. — **AC**: the `ref` cases fail before implementation and the existing assertions at `wave-plan.test.ts:262` and `pace-log.test.ts:276` pass unchanged.
- [ ] **Failing tests, CLI** (`scripts/wave-plan.test.ts`): `owner-instruction` with no `owner-decisions.json` gives exit 1, R3 on stderr, empty stdout, no `wave-receipt.json`, no `pace-log.jsonl`; a plain row gives exit 0 and both files quote date and words; a card answer or a `resolve` approval gives exit 1; with two dirs sharing a repo name, a row in one does not back a skip in the other. Criterion 1 pin: a top-ranked issue under `blocked/host-step` listed in `hold_labels` lets `check` accept the next issue with no `skips` row (the hold itself is already covered at `scripts/wave-plan.test.ts:34-38`). A new test re-records an accepted owner-instruction wave with `pace-log.ts --receipt`, and the one row still quotes the instruction. — **AC**: the refusal and quoting cases fail before implementation; the label pin passes on the unchanged code.
- [ ] **Implement the check**: add `instructionOn`; add `WaveInput.ownerInstructions`; in `loadInput` read `readDecisions(dir)` once per dir for both `answeredPrHolds` and the map, set `${repo}#${key}` (`repo` of `scripts/wave-plan.ts:247`) to `${d.date} ${d.text}` from `instructionOn(decisions, [Number(key), ...pr])`, with no network call; add `isUnbacked`, refuse on it in `checkR3ParetoOrder`, and filter on it in `checkProposal` before `planFor`; update the three comments listed under Documentation Impact. — **AC**: the `hold-rulings`, rules, expected-plan and CLI exit-code specs pass.
- [ ] **Implement the receipt and log**: `ref` on `Receipt.held` in `buildReceipt` (`scripts/lib/wave-plan.ts:94`), in `receiptId`, in `ReceiptInput` and `buildPaceRecord`. — **AC**: the receipt, pace-log and CLI specs pass.
- [ ] **Text and mirrors**: edit the three references. `orchestrator-runtime.md` states: the reason is `clarify-pending`, `peer-claim` or `owner-instruction`; the last passes only when the last ruling recorded on the issue is neither a hold, a card answer nor a `resolve: recommended` row, and the receipt quotes it; the row must name the skipped issue or its PR in `refs`; use it only for the owner's instruction to leave that issue; for "do #N first", pin #N in `user_queue_order` (`clarify-gates.md` queue reorder) instead of skipping the others; an issue with no work for an unattended worker (only a host or attended step left, or a cause searched for and not found) is not a skip, so label it from `decisions.owner_gate.hold_labels` and sync, or park it as an owner-gated question (`campaign-record.ts ask --owner-gated`, then `park`, then the queue status step of `decision-parking.md`), then plan again. "Owner-gated" matters: under `decisions.resolve: recommended` any other question is answered by the agent and nothing is parked (`pending-decisions.ts:85-86`). Do not say that only an instruction passes, and do not recommend a plain `lifecycle.ts move --to blocked`: forge sync can set it back to `ready`. `blackhole-vcodes.md` V-WAVE-01 gets the R3 wording of Documentation Impact. Then run `bun run build`. — **AC**: the three references carry the text and the generated trees are committed with no drift.
- [ ] **Verify Integrity**: run the changed specs and `bun run typecheck` through `with-test-lock`, then push and read CI (no local full suite). — **AC**: spec and typecheck results quoted, CI green on the pushed head.

## Sprint Contract
Done when `check` refuses `owner-instruction` without a recorded instruction, quotes the instruction in the receipt and pace log when there is one, leaves every receipt without such a skip with the same id, the printed `expected` plan is accepted when proposed, the references name the true exits, and CI is green. The PR body carries `Closes #4143`, names criterion 2 as handed to monorepo#12282 and not delivered here, and carries `Changelog: none` as the issue does.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `plan_over_budget` | ADVISORY: plan exceeds max_files (17 files counted, mostly tests) |

## Amendments after review
- **Expected plan**: a refusal now prints the plan with the skips R3 accepts and without their units and merges (`expectedProposal`, `scripts/lib/wave-plan.ts`). Before, the accepted skips were lost, so proposing the printed plan could start an issue the owner had reserved. A skip with an unknown reason word is treated as a refused one, like an unrecorded instruction (`acceptedSkips`, `scripts/lib/wave-plan-rules.ts`, which replaces `isUnbacked`).
- **V-WAVE-01 row not reworded**: `src/references/blackhole-vcodes.md` is an input of five recorded eval fixtures, and one clause there would mark all five as not re-recorded. The wording waits for the next recording.
- **Hold label**: the refusal text and `orchestrator-runtime.md` say that it works only while the issue has no PR.
- **More known limits**: a card answer about another PR also ends an instruction when its `refs` name the issue, for example as a dependent; an instruction on one issue of a shared PR does not back a skip of the other; an `owner-instruction` row for an issue that is already held is refused, and is not needed.
