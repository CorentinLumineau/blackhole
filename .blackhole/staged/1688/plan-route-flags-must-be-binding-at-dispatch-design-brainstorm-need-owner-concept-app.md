---
type: plan
summary: "Split plan for making route flags binding at dispatch: an unwaivable fail-closed gate with recorded owner concept approval, implementer and validator refusal, route record and claim, a canonical rolling-wave workflow, and a doctor lint with a status row; five slices, three owner questions parked"
status: current
review_trigger: "on issue-close #1688"
created: 2026-11-30
last_updated: 2026-11-30
---

# Plan - Issue #1688

## Objective

Make the route flags binding at dispatch, in five separately reviewable slices plus one short ADR, per the owner's concept approval of 2026-11-30 (PD-16) of `.blackhole/designs/issue-1688.md`: gate hardening first, then a canonical workflow.

Done when (issue): a campaign run with a hand-written or canonical script cannot implement a `needs_design` issue without the owner's concept approval, and a test dispatches one such issue and the implementer refuses.

Constraints carried from the issue and its latest owner comment (binding): a missing route is a refusal; the gate cannot be waived by a brief; the orchestrator records routes before dispatch; dispatch claims the issue (consumer claim label from its contract, else the campaign label) and a missing claim at merge is reported as one actionable line; waves are cut by dependencies only, no concurrency cap, a memory floor protects the host.

This issue is `needs_split`: it is not implemented as one PR. This plan is the split plan; the five children are proposed in the return's `new_issues_to_file` (not filed here).

## Reformulation

- **Understood**: "binding" means a mechanical refusal that no brief can switch off, with the happy path (a shipped workflow) also being the safe path. The refusal lives in one gate, enforced by three independent callers: the orchestrator before spawning, the implementer as its first step, and the worker-JSON validator at triage.
- **Assumed**: the owner questions Q1-Q3 below get their recommended answer unless he says otherwise; S2, S3 and S4 do not depend on any of them.
- **If wrong**: a different Q1 changes only how an approval is written and read (S1.5, S5.2); a different Q2 changes only the hash compared; a different Q3 adds a second approval step for `needs_brainstorm`. None changes the refusal rules for no route, park flags or missing investigator output.

## Owner Questions (parked, not inline markers)

Three questions, each with options and a recommendation; all three touch S1's approval record. Park shape: `campaign-record.ts park --gate design-approval --refs <S1 child>,<S5 child>` once the children exist. Until answered, only the approval-independent tasks of S1 are dispatchable (Slice Table).

**Q1. How is a concept approval recorded?**

| Option | Consequence |
|---|---|
| A. A `campaign-record.ts resolve` answer on a parked decision with `--gate concept-approval` (Recommended) | One tap in `/blackhole decide`; reuses the existing write path and guard (V-INT-02); needs an additive structured field (`concept_approval: {issue, body_hash}`) on the `owner-decisions.json` row, because today a resolved decision is free text plus refs |
| B. A distinct explicit `campaign-record.ts approve-concept --issue N` action | Cleaner audit trail, but a second owner-facing action and a second UI path, and the decide round would need a new card type |

Recommendation: A. Evidence: `campaign-record.ts` already has `resolve`, and the pending-decision record already carries `gate` and `blocks` (`scripts/lib/campaign-status/pending-decisions.ts:21-36`).

**Q2. What invalidates an approval?**

| Option | Consequence |
|---|---|
| A. The issue body hash only (Recommended) | Same key `route.body_hash` already uses (`scripts/lib/body-hash.ts`, `queue-dag.md` § `body_hash`); an edited issue needs approval again; the design note is the planner's own artifact and is covered by plan approval |
| B. Issue body hash and the design note hash | Strictest, but every wording fix to the note forces a second owner tap |
| C. Never invalidated | A rewritten issue keeps its approval: the gate would not be binding on the thing approved |

Recommendation: A.

**Q3. Does approving a brainstorm count as the design concept approval?**

| Option | Consequence |
|---|---|
| A. One concept approval per issue and body hash covers `needs_design` and `needs_brainstorm` alike (Recommended) | Matches the issue text ("write a design artifact, then park a concept decision"); the later plan-approval gate for `track: design` still fires unchanged |
| B. A second gate: brainstorm output approval, then design approval | Two taps for an issue with both flags; the brainstorm route has no `FLAG_TO_ROUTE` entry today, so it would also need a new staged-artifact kind |

Recommendation: A.

## Slice Table

Order: S1 first, S2/S3/S5 after it, S4 last. Each slice is one PR (`Closes #<child>`, `Part of #1688`).

| Slice | Child title | Depends on | Dispatchable now? |
|---|---|---|---|
| S1 | `route-artifacts`: fail-closed dispatch verdict with park rules and concept approval | none | S1.0-S1.4 and S1.6-S1.7: yes. S1.5 (approval writer) waits on Q1, Q2, Q3 |
| S2 | Implementer refuses a refused dispatch; validator re-runs the verdict | S1 | Yes once S1 merges: it consumes only the verdict function, not the approval input shape |
| S3 | Record routes before dispatch; claim at dispatch with campaign-label fallback; one-line claim report | S1 | Yes once S1 merges |
| S4 | Canonical rolling-wave workflow `workflows/campaign-chains.js` | S1, S2, S3 | Yes once all three merge |
| S5 | Doctor lint for waiver text and the status page "awaiting your concept approval" row | S1 | Lint half (S5.1): yes. Row half (S5.2) waits on Q1 and on the `ui_gate` approval |

## Touch-Paths

The whole issue (each child carries only its own subset and must not exceed it):

S1:
- `scripts/route-artifacts.ts`
- `scripts/lib/route-artifacts.ts`
- `scripts/route-artifacts.test.ts`
- `scripts/lib/route-artifacts.test.ts`
- `scripts/lib/concept-approval.ts` (new)
- `scripts/lib/concept-approval.test.ts` (new)
- `scripts/campaign-record.ts` (only if Q1 = A: `resolve --gate concept-approval` writes the structured field)
- `scripts/lib/campaign-status/record.ts` and `scripts/lib/campaign-status/types.ts` (only if Q1 = A: the additive field on the decision row)
- `src/references/phase-implement.md`
- `src/references/claude-code-native.md`
- `src/references/orchestrator-dispatch.md`
- `src/references/decision-parking.md` (gate name `concept-approval`, only if Q1 = A)
- `src/references/blackhole-vcodes.md` (V-AUTO-03 row text only; no new row)
- `documentation/decisions/ADR-<next free>-route-flags-are-binding-at-dispatch.md` (new, carried from staging; the number is derived at implement time, never copied from this plan)
- `documentation/decisions/INDEX.md` (one row)

S2:
- `src/agents/implementer.md`
- `scripts/validate-worker-json.ts`
- `scripts/lib/worker-json/validators/implementer.ts`
- `scripts/lib/worker-json/validate.ts`
- `scripts/lib/worker-json/constants.ts` (new escalation trigger value)
- `scripts/validate-worker-json.test.ts`
- `scripts/lib/worker-json/dispatch-reverify.test.ts` (new)
- `src/references/implementer-schemas.md`
- `src/references/orchestrator-runtime.md` (Triage passes `--campaign-dir` and `--issue`)

S3:
- `scripts/record-route.ts` (new)
- `scripts/record-route.test.ts` (new)
- `scripts/claim-labels.ts`
- `scripts/claim-labels.test.ts`
- `scripts/lib/claim-cli.ts`
- `scripts/lib/claim-release.ts`
- `scripts/lib/merge-gate/` (the one-line missing-claim report; location confirmed by S3.4)
- `src/references/orchestrator-dispatch.md`
- `src/references/phase-loop.md`
- `src/references/config-template.md` (only if a key is added; none planned)
- `scripts/checks/single-writer.check.ts` (marker list only if the Triage wording moves)

S4:
- `workflows/campaign-chains.js` (new)
- `workflows/campaign-chains.test.ts` (new)
- `scripts/lib/build/targets.ts` (declare `workflows/` as a build input compiled to every target)
- `src/references/multitask-mode.md`
- `src/references/claude-code-native.md`
- `src/agents/orchestrator.md`

S5:
- `scripts/doctor.ts`
- `scripts/doctor.test.ts`
- `scripts/lib/dispatch-waiver-lint.ts` (new)
- `scripts/lib/dispatch-waiver-lint.test.ts` (new)
- `scripts/lib/campaign-status/pending-decisions.ts`
- `scripts/lib/campaign-status/report.ts`
- `templates/status-dashboard/index.html` (only if the existing "Your move" list cannot carry the row; then bump `bh-template-version` per `status-page.md`)
- `src/references/status-page.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts` for every `src/**` source above.

## Documentation Impact

- ADR (new, short, staged): "Route flags are binding at dispatch; the gate is unwaivable and concept approval is a recorded fact". Search-before-write considered: no existing ADR covers it. ADR-065 is read and cited, not amended: its "a future guard needs a new ADR" consequence concerns blocking PreToolUse hooks, and this gate is a script the implementer and triage run, not a hook (ADR-065 decision 2 names in-process and review-time gates as the pattern). The ADR records the fail-closed rule, the body-hash key, and the rejection of Option C (a dispatch token the implementer cannot start without) with its escalation trigger: reconsider only if S2 ships and a brief still talks an implementer past the gate.
- `documentation/decisions/INDEX.md`: one row, in the shape `doc-governance.md` § Repo Convention Precedence detects (`schema=blackhole`).
- `src/references/blackhole-vcodes.md`: V-AUTO-03 row text widened; no row added, so no counter moves.
- `src/references/status-page.md` (S5).

## Critical Files

- `scripts/route-artifacts.ts`
- `scripts/lib/route-artifacts.ts`
- `scripts/campaign-record.ts`
- `scripts/claim-labels.ts`
- `scripts/validate-worker-json.ts`
- `scripts/lib/worker-json/validators/implementer.ts`
- `src/agents/implementer.md`
- `scripts/doctor.ts`

## Codebase Conventions

- **Gate shape**: pure verdict in `scripts/lib/route-artifacts.ts`, thin CLI in `scripts/route-artifacts.ts`; exit 0 pass, 1 refusal, 2 usage; `--campaign-dir` absolute with `config.json` present (`scripts/route-artifacts.ts:30-41`). Keep `promisedRoutes`, `dispatchGaps`, `latestRoute`, `checkRouteArtifacts` signatures unchanged; add `dispatchVerdict` beside them.
- **Which route wins**: `latestRoute` (`scripts/lib/route-artifacts.ts:13-19`) prefers the highest-id ledger `routing_decisions` row over the queue entry's `route`. The S3 record step must append the ledger row and set the queue `route` together; writing only the queue is invisible to the gate whenever an older ledger row exists.
- **Argv and invocation**: `parseFlags`/`unknownFlagKeys` from `scripts/lib/argv-flags.ts` (V-ARGV-01); scripts are invoked as `bun run scripts/<name>.ts`, never through a package alias (V-INVOKE-01); a consumer caller pins `--cwd <plugin root>` (V-CWDPIN-01).
- **State writes**: orchestrator-only; snapshot, `.tmp`, `state-write-guard.ts`, `mv` (`blackhole-state.md` § Write protocol; helper `installStateFile`, `scripts/lib/state-write-guard.ts:109`). The V-WRITE-01 markers in `scripts/checks/single-writer.check.ts` must keep matching `orchestrator-runtime.md` and `router.md`.
- **Owner questions**: `askOrPark()`, `campaign-record.ts park/resolve`, `owner-decisions.json`, `pending-decisions.json` (`decision-parking.md`); never a direct `AskQuestion`.
- **Body hash**: `computeBodyHash` in `scripts/lib/body-hash.ts` is the only implementation.
- **Investigator notes** are written to `.blackhole/plans/issue-N-{research,investigation,analysis}.md` whatever the docs-governance setting (`src/agents/investigator.md:153-154`); that is the proof of "ran" when governance is off.
- **Doctor checks**: `DoctorCheck {id, severity, ok, detail}` pushed in `runDoctorChecks` (`scripts/doctor.ts:329-360`), id style `D-<AREA>-NN`.
- **Build**: `src/**` edits need `bun run build`, then a second run with no diff; never hand-edit generated trees. `workflows/` is a new build input and must be declared (V-INCLUDE-01) before it compiles anywhere.
- **Facts counters** (`VCODE_TABLE_ROW_COUNT`, `EXPECTED_CHECK_COUNT`-style, content-gate budgets): never set to a literal from this plan; re-derive from the live parser at implement time.
- **Comments**: one canonical rationale per concept, no issue numbers in source comments (V-DOC-05/06).
- **Tests**: scoped `bun test <file>` through `with-test-lock`, one at a time, after the memory and load gates; never the full suite; CI on the pushed head is the verification of record.

## Database/API Schema Changes

No database. Contract baselines (V-API-01), additive unless flagged:

1. `scripts/route-artifacts.ts` CLI: flags unchanged (`--issue --campaign-dir --phase --diff-file`); exit 1 gains distinct reason lines, each prefixed `route-artifacts: issue #N (V-AUTO-03):`: `no route recorded`; `needs_clarification: park`; `needs_split: park`; `<flag>: investigator output missing`; `needs_design|needs_brainstorm: no owner concept approval for this issue and body hash`. **Behaviour change (flagged)**: with docs governance off the route-flag refusals still run (today the whole script exits 0 "skipped", `scripts/route-artifacts.ts:38-42`); only the staged-manifest comparison stays governed.
2. `scripts/lib/route-artifacts.ts`: new export `dispatchVerdict(input): {ok: boolean, reasons: string[]}`, `input = {route, manifest, docsGovernance, investigatorNotes, approvals, currentBodyHash}`. Existing exports unchanged.
3. Concept approval record (Q1 = A): `owner-decisions.json` row gains optional `concept_approval: {issue: number, body_hash: string}`; rows without it parse as before. `pending-decisions.json` gains the `gate` value `concept-approval` (a free string today). Reader: `scripts/lib/concept-approval.ts` `conceptApprovalsFor(campaignDir, issue)`; if Q1 = B only this module's reader and the writer command change.
4. `validate-worker-json.ts`: optional `--campaign-dir <abs>` and `--issue <N>`; absent flags keep today's behaviour exactly. With both and `--role implementer`, a return with `status: complete` or a `pr_number` fails when `dispatchVerdict` refuses. `ESCALATION_TRIGGERS` gains `dispatch_refused`.
5. `scripts/record-route.ts` (new): `--campaign-dir <abs> --issue <N> --route-file <path>`; exit 0 recorded or already identical, 1 refused (router validator or write guard), 2 usage.
6. `scripts/claim-labels.ts`: with `claim_labels` unset, falls back to `issue_labels.campaign` instead of writing nothing. **Contract change (flagged)**: exit 1 for a forge failure keeps "never blocks dispatch"; neither key set prints one line and exits 0.
7. `workflows/campaign-chains.js` (new): per-issue outcome enum `park | investigate | design-concept | implement`, returned as JSON to a script that records it; the workflow never writes state.

## Dependency Blast-Radius

Interface changed: `scripts/lib/route-artifacts.ts` (additive `dispatchVerdict`) and the `scripts/route-artifacts.ts` refusal set.

| Consumer | Classification | Note | verification |
|---|---|---|---|
| `scripts/campaign-status.ts:14,190` (`latestRoute`, `promisedRoutes`) | TRANSPARENT | signatures unchanged | reasoned: no signature change, pinned by `scripts/lib/route-artifacts.test.ts` |
| `scripts/lib/campaign-status/run-state.ts:2,41,53` (`collectDocCarry`, `dispatchGaps`) | TRANSPARENT | unchanged | reasoned: same |
| `scripts/audit-context.ts:6` (`latestRoute`) | TRANSPARENT | unchanged | reasoned: same |
| `src/references/phase-implement.md:8` | BREAKING (text) | gate line states unwaivable and the new reasons | executed at implement: `bun test scripts/route-artifacts.test.ts`, then `bun run build` twice |
| `src/references/claude-code-native.md:83` | BREAKING (text) | same sentence | executed at implement: same commands |
| `src/references/audit-modules/25-staged-artifact-carry-audit.md:61` | DEPRECATION | reviewer runs the same CLI, now with more refusal reasons | reasoned: the reviewer reads exit status only |
| `src/references/blackhole-vcodes.md:127`, `src/references/phase-review.md:62` | TRANSPARENT | V-AUTO-03 wording only | reasoned: no row added |

The plan-time baseline run is deferred to implement: no test was run while planning.

## UI Interpretation Gate

Scope: S5's status-page row only (the one UI-touching slice). `route.ui` resolved `true` by the router's cautious default (confidence 60 against threshold 70) and the size is unset, so the gate applies; S1-S4 touch no UI. The plan returns `ready` for the split because each child is planned and gated on its own, and the S5 child body carries `ui_gate: pending`. The owner's concept approval (PD-16) covers the five slices; the row wording below is the interpretation he confirms on S5.

### Owner said

> "Status page: show "awaiting your concept approval: N", with the design cards one tap away."

### I interpreted

```
 Your move                                   (existing panel, existing styling)
 +--------------------------------------------------------------+
 | awaiting your concept approval: 2                            |
 |   #1688  route flags binding at dispatch      [design card]  |
 |   #NNNN  <other issue>                        [design card]  |
 +--------------------------------------------------------------+
```

A text line with a number, one list row per parked concept decision, each row a link to its design artifact. R-006 (`documentation/reference/product-principles.md`, active): no pill, no uppercase label, no coloured border, no new panel; the number carries the existing "your move" colour only. Count source: pending decisions with `gate: concept-approval` (Q1 = A), so no new store. Shown only when N is above zero.

### Open ambiguities

- Does the row also appear in the decide-round card text, or on the status page only? Assumed: page only, the card already is the question.
- Where do the links resolve to when the design note lives only under `.blackhole/designs/` (gitignored)? Assumed: the pending decision's `evidence` line carries the staged ADR path or the PR link once the design is carried.

## Execution Strategy & Stop Conditions

- Each slice is one PR touching only its own Touch-Paths; if a task needs a path of another slice, stop and file a follow-up child instead of widening.
- S1 lands first because S2 and S4 call the gate. If the S1.1 red tests do not fail on current `main` for their stated reason, stop and re-read `scripts/route-artifacts.ts` before writing production code.
- Before S2 closes, the `needs_design` dispatch test must fail with the approval clause disabled; if it passes with the clause disabled, revert the test and rewrite it (V-UNFALSIFIABLE-01).
- If S3.4's search finds no place in this repo that emits the generic lane/approval refusal (the `merge-pr.sh` message is a consumer script), stop S3.4, keep the claim pre-check inside this repo's merge step only, and file the consumer-side change as a follow-up for the monorepo owner.
- If `bun run build` leaves a diff on its second run, halt and fix the source, never a generated tree.
- Host protection: if `MemAvailable` is below 2500 MB or the 1-minute load per core is above 2.0 before a test, build or verify run, wait 60 s and re-check; if still below the floor after 30 minutes, return blocked naming the floor.
- If an owner answer to Q1-Q3 differs from the recommendation, amend only S1.5 and S5.2 and re-run the S1 approval tests; abort any task that already encoded the old shape.

## Task Breakdown

### S1 - fail-closed dispatch verdict (no dependency)

- [ ] **S1.0 Baseline**: scoped baseline for the files S1 touches. — **AC**: `bun test scripts/route-artifacts.test.ts scripts/lib/route-artifacts.test.ts` pass/fail counts quoted before any edit, run through `with-test-lock` after the memory and load gates.
- [ ] **S1.1 Red tests for the verdict (no approval yet)**: add cases to `scripts/lib/route-artifacts.test.ts` for no route, `needs_clarification`, `needs_split`, a missing investigator note for each of `needs_research`/`needs_investigation`/`needs_analysis`, and a plain issue. — **AC**: each new case fails on `main` for its stated reason before S1.2 and passes after; the test file names all five refusal kinds.
- [ ] **S1.2 `dispatchVerdict` and distinct reasons**: implement it in `scripts/lib/route-artifacts.ts`; the CLI prints one reason line per refusal and exits 1. — **AC**: the S1.1 cases pass; each refusal kind prints a distinct reason string asserted by exact match in `scripts/route-artifacts.test.ts`.
- [ ] **S1.3 Close the fail-open path**: run the route-flag refusals before the docs-governance check, keeping only the manifest comparison behind it; with governance off, the investigator flags require a non-empty `.blackhole/plans/issue-N-{research,investigation,analysis}.md` instead of a manifest entry. — **AC**: a test with `docs_governance.enabled: false`, `needs_design: true` and no approval exits 1 (was 0); the same config with a plain issue exits 0.
- [ ] **S1.4 Approval reader**: `scripts/lib/concept-approval.ts` `conceptApprovalsFor(campaignDir, issue)`; `dispatchVerdict` refuses `needs_design`/`needs_brainstorm` unless an approval matches the issue number and the current `route.body_hash`. — **AC**: tests: no approval exits 1; approval with a different hash exits 1; matching approval exits 0; a malformed approval row is a refusal, never a pass; deleting the hash clause turns the different-hash test red.
- [ ] **S1.5 Approval writer (waits on Q1, Q2, Q3)**: with Q1 = A, `campaign-record.ts resolve --id PD-N --answer ...` on a `concept-approval` decision also writes `concept_approval: {issue, body_hash}` through the write guard; Q2 = A is body hash only; Q3 = A is one approval for both flags. — **AC**: a test resolves a parked `concept-approval` decision and the next `route-artifacts.ts --phase dispatch` for that issue exits 0; changing the issue body (new hash) makes it exit 1; `owner-decisions.json` passes `state-write-guard.ts` after the write.
- [ ] **S1.6 Prose and ADR**: update `phase-implement.md`, `claude-code-native.md`, `orchestrator-dispatch.md` (the gate is unwaivable; a brief cannot override it; exit 1 means park or stage, never continue); widen the V-AUTO-03 row text; carry the staged ADR and its INDEX row. — **AC**: `grep -n "waive" src/references/phase-implement.md` shows the unwaivable sentence; the ADR number is the next free `ADR-NNN` from `ls documentation/decisions` at implement time and `V-ADR-05` reports no duplicate; `bun run build` twice, second run leaves no diff.
- [ ] **S1.7 Verify**: scoped tests and `bun run verify` green. — **AC**: command output quoted in the PR body `## Proof`; no fact counter edited to a literal (re-derived live where one moved).

### S2 - implementer refusal and validator re-run (depends on S1)

- [ ] **S2.1 Independent source for the refusal**: the validator does not trust a worker-reported exit (circular, V-UNFALSIFIABLE-01); at triage the orchestrator passes `--campaign-dir` and `--issue` and `validate-worker-json.ts` re-evaluates `dispatchVerdict` itself. — **AC**: new `scripts/lib/worker-json/dispatch-reverify.test.ts`: an implementer return `{status: "complete", pr_number: 5, ...}` for a `needs_design` issue with no approval exits 1 naming V-AUTO-03; the same return with a matching approval exits 0; a `status: blocked` return exits 0 either way; with the two flags absent behaviour equals today's.
- [ ] **S2.2 Implementer definition**: `src/agents/implementer.md` says the gate runs first and no brief, plan note or orchestrator message overrides a non-zero exit; a refusal returns `status: blocked` with `escalation_trigger: dispatch_refused`. — **AC**: the sentence is present in `src/agents/implementer.md`; the validator accepts `dispatch_refused` and rejects an unknown trigger; `implementer-schemas.md` lists the value.
- [ ] **S2.3 The issue's Done-when test**: a test dispatches one `needs_design` issue and asserts the refusal path (gate exit 1 yields the blocked return; a complete return is rejected by S2.1). — **AC**: the test name contains `needs_design`; it fails when `dispatchVerdict`'s approval clause is removed (shown once in the PR body).
- [ ] **S2.4 Triage wiring**: `orchestrator-runtime.md` Triage passes the two flags; the V-WRITE-01 markers in `single-writer.check.ts` still match. — **AC**: `bun run verify` shows V-WRITE-01 ok; `bun run build` second run leaves no diff.

### S3 - record routes and claim at dispatch (depends on S1)

- [ ] **S3.1 Route record script**: `scripts/record-route.ts` takes the route JSON a workflow returned, validates it with the router validator, sets the queue entry `route` and appends one `routing_decisions` row (id from `next_routing_id`) through the write protocol. — **AC**: tests: both stores written and a following `route-artifacts.ts` run sees the new route; running twice with identical input changes nothing; an invalid route exits 1 leaving both files byte-identical; a pre-existing lower-id ledger row for the issue is superseded (the `latestRoute` call site, `scripts/lib/route-artifacts.ts:13-19`).
- [ ] **S3.2 Claim fallback**: `claim-labels.ts` uses `issue_labels.campaign` when `claim_labels` is unset. — **AC**: tests for contract present (adds `claim_labels`), contract absent with a campaign label (adds it), both unset (prints one line, exits 0); the existing release-claims tests stay green unmodified.
- [ ] **S3.3 Claim is part of dispatch, not a checklist line**: record, gate, claim, spawn is one documented sequence that the workflow (S4) calls; `orchestrator-dispatch.md` § Contract claim labels updated. — **AC**: `grep -n "record-route.ts" src/references/orchestrator-dispatch.md` returns the sequence line; build second run no diff.
- [ ] **S3.4 One-line missing-claim report**: the merge step in this repo prints exactly one line naming a missing claim label ahead of the generic lane/approval message. — **AC**: a unit test feeds a PR whose issue lacks the claim label and asserts one line matching `#N is missing <label>` and no generic message; if no merge code here emits that message, the task becomes the follow-up named in Execution Strategy.
- [ ] **S3.5 Verify**: scoped tests and `bun run verify`. — **AC**: outputs quoted in `## Proof`.

### S4 - canonical rolling-wave workflow (depends on S1, S2, S3)

- [ ] **S4.1 Declare `workflows/` as a build input** compiled to every target. — **AC**: `bun run build` places the workflow in each tree `scripts/lib/build/targets.ts` lists; a second build leaves no diff; V-INCLUDE-01 ok.
- [ ] **S4.2 Per-issue branching as the issue lists it**: `needs_clarification`/`needs_split` park; `needs_research`/`needs_investigation`/`needs_analysis` run the investigator, then the planner; `needs_design`/`needs_brainstorm` write a design artifact then park a concept decision; otherwise plan, record route, gate, claim, implement, review. — **AC**: `workflows/campaign-chains.test.ts` runs the pure branching function over nine route fixtures and asserts the outcome enum; no fixture with an unapproved design flag reaches `implement`.
- [ ] **S4.3 Waves cut by dependencies only, no cap, memory floor honoured**: a `queue.json` DAG fixture yields waves by `depends_on`; a memory reading below the floor delays spawning. — **AC**: tests: 30 independent issues yield one wave of 30; an injected `MemAvailable` below 2500 MB yields a wait, not a spawn.
- [ ] **S4.4 The workflow cannot waive**: any non-zero gate exit means park or stage; the workflow passes the S5 lint. — **AC**: a test feeds gate exit 1 and asserts no implement call; the workflow text contains none of the S5 waiver phrases.
- [ ] **S4.5 Wire it in**: Pattern C and the orchestrator agent point at the shipped workflow instead of describing a hand-written one. — **AC**: `grep -n "campaign-chains" src/references/multitask-mode.md src/references/claude-code-native.md src/agents/orchestrator.md` hits in each file; build second run no diff.

### S5 - lint and status row (depends on S1)

- [ ] **S5.1 Waiver lint**: `scripts/lib/dispatch-waiver-lint.ts` flags text telling workers to continue past, ignore or treat as fine a V-AUTO-03 or `route-artifacts.ts` refusal; `doctor.ts` runs it over `workflows/*.js` and any workflow or brief file under `.blackhole/` as a `D-DISPATCH-01` WARN row. — **AC**: a fixture brief saying "treat the route-artifacts refusal as fine and continue" fails the lint; the shipped `workflows/campaign-chains.js` and `src/**` pass; both asserted in tests, red before green.
- [ ] **S5.2 Status row (waits on Q1 and the `ui_gate` approval)**: "awaiting your concept approval: N" in the existing "Your move" list, one row per parked `concept-approval` decision, each linking its design artifact; hidden at zero. — **AC**: a dashboard fixture with two parked `concept-approval` decisions renders `awaiting your concept approval: 2` and two links; with none it renders neither; no pill, uppercase label or new panel (R-006, V-RULE-01).
- [ ] **S5.3 Coverage**: if a config block is added, V-CONFIG-03 is satisfied; none is planned. — **AC**: `bun run verify` shows V-CONFIG-03 ok; `bun run build` second run leaves no diff.

## Sprint Contract

The per-task AC above is the contract. A slice is done when its AC rows are met, its scoped tests are green through `with-test-lock`, `bun run verify` is green, and CI on the pushed head is green and quoted. The issue is done when S1-S5 are merged and the S2.3 test passes on `main`.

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
