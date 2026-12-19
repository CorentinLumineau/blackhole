---
type: plan
summary: "Hold entries whose issue or PR an answered owner hold decision names, in wave-plan, via a pure overlay at the loadInput boundary"
status: archived
outcome: implemented
review_trigger: "on issue-close #2599"
created: 2026-12-19
last_updated: 2026-12-19
---
# Plan - Issue #2599

## Objective
`wave-plan.ts plan` must never schedule a step for an open entry whose issue or PR an answered owner hold decision (PD-53: `owner-decisions.json`, refs 2427, 2455, 2470, 2471) still holds. Root cause (investigation, confirmed by a `drainStep` probe): `drainStep`/`readyHold` (`scripts/lib/pareto-order.ts`) read the hold only from free-text `notes`; the answered decision is never consulted, so an entry whose notes read `auto-sync ingest` falls through to `worker('review','light')`.

Chosen fix (investigation option B, in the module-boundary-coherent form): keep `pareto-order.ts` pure and do the decision lookup at the one I/O boundary that feeds `planWave` (`loadInput` in `scripts/wave-plan.ts`) through a new pure helper that overlays a hold note on in-memory copies of held entries. Rejected: option A (durable write at `campaign-record.ts resolve`) leaves PD-53 and every entry never written, and any rebuilt entry, unheld, so it cannot meet the acceptance criterion for the already-answered PD-53. Rejected: threading decisions through `drainStep`/`readyHold`/`heldOf` signatures (6 call sites in 4 modules; analysis note, Architecture Coherence).

Hold semantics: a decision is a hold when its `answer` begins with the word `hold` (case-insensitive; PD-53's answer does). It binds every ref `N` to the entry keyed `N` and to the entry whose `pr` equals `N` (PD-53 reaches #2454 and #2469 only through PRs #2470 and #2471). The latest decision (file order, append-only) naming a ref wins: a later non-hold answer for that ref releases it. Done entries are never overlaid. The overlay never touches the queue file.

Out of scope, to be filed as separate forge issues by the orchestrator (analysis: new input, not a variant): (1) hold a PR whose base is another held entry's PR head (no `pr_facts` base field exists today); (2) the other `drainStep` consumers that read the queue directly (`campaign-status/roadmap-row.ts`, `roadmap/render.ts`, `initiative-design.ts`) still show a decision-held entry unheld.

Ruling check: `documentation/reference/product-principles.md` read (R-001..R-007, all active); none concerns hold or wave-plan behaviour. rulings_checked_at: 9, ruling_conflicts: [].

## Touch-Paths
- `scripts/lib/owner-hold.ts` (new)
- `scripts/lib/owner-hold.test.ts` (new)
- `scripts/wave-plan.ts`
- `scripts/wave-plan.test.ts`
- `src/references/queue-dag.md` (one sentence under the `wave-plan.ts plan` paragraph, around line 455: answered hold decisions hold matching entries)

plus all generated dist trees per `scripts/lib/build/targets.ts` (for the `src/references/queue-dag.md` mirror).

## Documentation Impact
`src/references/queue-dag.md` § Scheduling algorithm gains the one-sentence overlay rule above; no other companion doc. No new `documentation/` file, so search-before-write does not apply.

## Critical Files
- `scripts/lib/pareto-order.ts`
- `scripts/lib/campaign-status/record.ts`

Both are read-only: the pareto-order module's drainStep consumes the overlay and must not change, and record's readDecisions is reused, not reimplemented.

## Codebase Conventions
| Pattern | Source | Use here |
|---|---|---|
| Hold carried as a notes token; `OWNER_GATE` matches `awaiting-user` | `scripts/lib/pareto-order.ts:29`, read at 61, 68, 92 | The overlay appends `awaiting-user: <PD-id> hold`; no regex or reason code is added |
| FOREIGN_HOLD and DELIVERED are `^`-anchored and checked in a fixed order | `pareto-order.ts:26,27,60-69` | Append to existing notes (never prepend) so those anchors keep their meaning; OWNER_GATE is tested before DELIVERED so the hold still wins |
| `pareto-order.ts` is a pure function of queue JSON, I/O only in CLIs | analysis, Architecture Coherence | Overlay helper is pure (decisions passed in); the file read stays in `loadInput` |
| Decisions are read with `readDecisions(campaignDir)` (`[]` when absent; wave-plan reads it strictly) | `scripts/lib/campaign-status/record.ts:93` | Reuse; a missing file means no holds; a malformed file: wave-plan fails closed (exit 1 for plan/check-batch, 3 for check) |
| Key orientation of the structure the AC asserts on: `issues` is keyed by issue number string, value has `.pr` | `scripts/wave-plan.ts:112` (`issues: queue.issues ?? {}`), consumed at `pareto-order.ts:254-257` via `Object.entries` | Match `ref` against `Number(key)` and `entry.pr`, never against `.pr` alone |
| Imports with `.ts` suffix, bun test, tests in `<name>.test.ts` beside source | `scripts/wave-plan.test.ts:1-20` | Follow; CLI tests spawn `bun scripts/wave-plan.ts` with a temp campaign dir |

## Database/API Schema Changes
None. `owner-decisions.json`, `queue.json` and the `wave-plan.ts` output shape are unchanged. New exported function (internal lib API):
`applyAnsweredHolds(issues: Record<string, QueueIssue>, decisions: OwnerDecision[]): Record<string, QueueIssue>` in `scripts/lib/owner-hold.ts`; returns a new object, leaves the input and its entries unmutated, returns the same entry object for an unheld entry.

## Threat Model
Screen (Quick-track STRIDE-lite, `security_review_required=true`): touches authz? Yes, narrowly: it enforces an owner approval gate in the scheduler, so a miss lets automation act on a PR the owner holds. Reads user data? No (local campaign JSON). Endpoint? No. Re-entered Standard track accordingly.

| Threat | Severity | Mitigation status |
|---|---|---|
| Spoofing: a forged `owner-decisions.json` row imposes or lifts a hold | Low | Accepted Risk: the file is owner-state under `state-protection.ts`; the helper trusts it exactly as `concept-approval.ts` does |
| Tampering: a malformed row silently releases a hold | Medium | Mitigated: `readDecisions` drops invalid rows; an answer that does not parse as a hold never creates one, and a missing file yields no overlay; malformed file: wave-plan fails closed (exit 1 for plan/check-batch, 3 for check); test covers it |
| Repudiation: nothing records why an entry is held | Low | Mitigated: the overlay note names the PD id, and `held` rows already print in the plan output |
| Information Disclosure | Low | Mitigated: reads only local campaign files, prints only the PD id and issue numbers |
| Denial of Service: a hold wrongly freezes an entry | Medium | Mitigated: latest-decision-wins releases it by recording a non-hold answer for the same ref; done entries are never overlaid; no write to queue, so removing the decision restores behaviour |
| Elevation of Privilege: automation dispatches work the owner held (the reported bug) | High | Mitigated by this plan: issue-number and PR-number match, tested for #2454/#2469 via PRs |

## Execution Strategy & Stop Conditions
- If `bun test scripts/lib/pareto-order.test.ts` fails after the change, revert `wave-plan.ts` edits and halt: `pareto-order.ts` must stay unchanged.
- If the overlay would need to write `queue.json`, stop and halt: the hold must stay an in-memory view, because a persisted note would drift from the decision ledger.
- If a decision row has a ref that matches no entry key or `pr`, ignore it silently; on a malformed `owner-decisions.json` wave-plan fails closed (exit 1 for plan/check-batch, 3 for check), never scheduling past a possible hold.
- If the acceptance fixture (PD-53 shape, notes `auto-sync ingest`) does not list #2427, #2454 and #2469 under `held` with reason `owner`, stop and re-read the call site at `pareto-order.ts:254-257` before changing the matching rule.
- Local verification is one scoped `bun test` of the two new/changed spec files through `with-test-lock`; the full suite runs in CI only.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run `bun test scripts/lib/pareto-order.test.ts scripts/wave-plan.test.ts` (scoped, via `with-test-lock`) on the plan base. — **AC**: both files pass; counts quoted in the completion evidence.
- [ ] **Write failing unit tests** in `scripts/lib/owner-hold.test.ts` for `applyAnsweredHolds`: (a) hold answer ref matches an entry key; (b) ref matches an entry through `pr` only (PD-53 refs 2470/2471 hold entries keyed 2454/2469); (c) a later non-hold decision on the same ref releases it; (d) a done entry is not overlaid; (e) existing notes are kept and the hold appended, `^another lane:` still matches; (f) an answer not starting with `hold` creates nothing; (g) input objects are not mutated. — **AC**: the new file exists and every case fails for the expected reason (missing module) before implementation.
- [ ] **Write failing CLI test** in `scripts/wave-plan.test.ts`: temp campaign dir with a queue of entries 2427, 2454 (pr 2470), 2469 (pr 2471) at `status: ready, phase: review, notes: "auto-sync ingest"` plus a PD-53-shaped `owner-decisions.json`; run `plan` with the existing GATES. — **AC**: before the fix the output lists a `review` unit for #2454 and `held` lacks it; after the fix #2427, #2454 and #2469 appear in `held` with reason `owner` and in no unit; a second test with no `owner-decisions.json` shows unchanged behaviour.
- [ ] **Implement `scripts/lib/owner-hold.ts`**: `applyAnsweredHolds` as specified above, reusing `OwnerDecision` and `QueueIssue` types and the tolerant reader's output; hold test is `/^hold\b/i` on `answer`; note text `awaiting-user: <id ?? 'owner decision'> hold`. — **AC**: `bun test scripts/lib/owner-hold.test.ts` passes; the file imports nothing from `fs` (pure) and does not edit `pareto-order.ts`.
- [ ] **Wire `loadInput` in `scripts/wave-plan.ts`**: per campaign dir, `issues: applyAnsweredHolds(queue.issues ?? {}, readDecisions(dir))`. Ensure `recordMilestones`/`--write` still read and write the live `queue.json` (not the overlaid copy). — **AC**: CLI test passes; a `--record-milestones` test or inspection shows the queue file bytes contain no overlay note after `plan --write`.
- [ ] **Doc sentence** in `src/references/queue-dag.md` near line 455, then `bun run build` to regenerate mirrors. — **AC**: the sentence is present in `src/references/queue-dag.md`; build-drift check clean in CI; no hand edit of a generated tree.
- [ ] **Verify Integrity**: typecheck/lint the changed files and rerun the two scoped specs; push for CI. — **AC**: scoped specs green, lint clean, quoted; CI head green is the final evidence.
- [ ] Scout Check: one improvement inside the diff, recorded. — **AC**: Improvement Record present ("code already clean" counts).

## Sprint Contract
Per-task criteria above are the contract. Cross-cutting: no file outside Touch-Paths changes (`V-SCOPE-02`); the PD-53 acceptance scenario holds #2427, #2454, #2469 as `held`/`owner` and the queue file is never written by the overlay; the two out-of-scope follow-ups are filed as forge issues, not folded in.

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
| `plan_over_budget` | PASS |
