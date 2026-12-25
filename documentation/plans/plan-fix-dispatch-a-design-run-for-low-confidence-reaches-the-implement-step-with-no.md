---
type: plan
summary: "A design run for low confidence waits for the recorded owner approval"
status: archived
outcome: implemented
review_trigger: "on issue-close #3203"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3203"
track: standard
supersedes_adr: null
---

# Plan - Issue #3203

## Objective
A route whose design confidence is below 70 goes to the design track, and the implement step waits for the same recorded approval as a route with `needs_design: true`.

Constraints: the threshold stays the fixed `ROUTER_CONFIDENCE_THRESHOLD`. A route at or above it, or with no design confidence, is judged as before. `needs_brainstorm` keeps its raw reading, because that dispatch is always off (`orchestrator-dispatch.md` § Brainstorm dispatch precedence).

## Touch-Paths
- `scripts/lib/route-flags.ts` (new)
- `scripts/lib/route-flags.test.ts` (new)
- `scripts/lib/route-artifacts.ts`
- `scripts/lib/route-artifacts.test.ts`
- `scripts/lib/design-approval.ts`
- `scripts/lib/design-approval.test.ts` (new)
- `scripts/lib/wave-shape.ts`
- `scripts/lib/wave-shape.test.ts`
- `scripts/campaign-record.ts`
- `scripts/campaign-record.test.ts`
- `scripts/lib/record-adoption.ts`
- `scripts/lib/record-adoption.test.ts`
- `workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`
- `src/references/orchestrator-delegation.md`
- `src/references/queue-dag.md`
- `src/references/decision-parking.md`
- `src/references/orchestrator-dispatch.md`
- `src/references/claude-code-native.md`
- `src/references/phase-catchup.md`
- `src/references/phase-review.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Not touched: `scripts/lib/campaign-status/queue.ts` (the route line of the text dashboard, display only; open pull request 3196 holds it, finding F-02191 keeps it), `documentation/reference/decision-log.md` (same pull request).

## Scope Amendments
- 2026-12-25 — narrow — `src/references/blackhole-vcodes.md` — a new wording of the V-AUTO-03 row makes five recorded evaluations stale; the row names the flag and `queue-dag.md` says how it is read.

## Documentation Impact
`orchestrator-delegation.md` names the function that is the rule. `queue-dag.md`, row `needs_design`, says what a low confidence does. `decision-parking.md` says for which issues an approval is recorded and asked. `phase-catchup.md` and `phase-review.md` park an adopted or recovered pull request on the resolved flag, and say how it goes on after the owner's answer. `orchestrator-dispatch.md` and `claude-code-native.md` tie `design_approved` to the approved design, not to the stored flag.

## Critical Files
- `scripts/lib/route-artifacts.ts` (the dispatch gate, V-AUTO-03)
- `scripts/campaign-record.ts` (writes the owner's approvals)

## Codebase Conventions
- A flag with one meaning for several readers is a small pure function in `scripts/lib/`, with a table spec beside it.
- A fixed value comes from `scripts/lib/config-defaults.ts`, never a second literal.
- Specs go through the exported verdict or the command, not through an inner function.

## Database/API Schema Changes
None. The stored route keeps the router's own flag and confidence; only the reading changes.

## Threat Model
| Threat | Description | Severity | Status |
|---|---|---|---|
| Spoofing | An approval of another issue or an older body passes for this one | High | Mitigated: the match on issue and `body_hash` is unchanged and covered by a spec for this case |
| Tampering | A malformed confidence turns the gate off | Medium | Accepted Risk: a confidence that is no number reads as none, as today; the router validator refuses such a return |
| Repudiation | A design run leaves no trace of who approved it | High | Mitigated: this change; the answer is now recorded as `concept_approval` |
| Information Disclosure | The refusal text shows a confidence value | Low | Accepted Risk: a number the queue already shows |
| Denial of Service | An issue is refused with no way out | Medium | Mitigated: the approval card is parked and recorded for exactly the issues the dispatch gate refuses; an adopted pull request leaves its park by a new route that has the owner's answer as evidence, as with a set flag; both the step chain and the `decide` workflow start at the design |
| Elevation of Privilege | A worker implements a design nobody approved | High | Mitigated: this change |

## Dependency Blast-Radius
| Consumer | Class | Note | Verification |
|---|---|---|---|
| `scripts/route-artifacts.ts:42`, `scripts/validate-worker-json.ts:204`, `scripts/wave-plan.ts:301` (`evaluateCampaignDispatch`) | BREAKING for a low design confidence with no approval | the refusal the issue asks for | executed: a probe of the verdict at 55, 69 and 70 before and after |
| `scripts/lib/pareto-order.ts:392` (`chainFor`) | BREAKING for the same routes | the chain starts at `design` | reasoned: one row of `ROUTE_CHAINS`; its spec has both sides of the threshold |
| `scripts/lib/campaign-status/collect.ts:199` (`promisedRoutes`) | TRANSPARENT | the status page counts the design as promised | reasoned: counts only |
| `scripts/lib/route-artifacts.ts:176` (`promisedRoutes` inside the verdict) | BREAKING for the same routes | with docs governance on, the staged design is asked for as well, as for a set flag | reasoned: its spec has the verdict with and without the staged design |
| `workflows/campaign-chains.js:191` (`flagged`, read by `classify` and `dispatchOne`) | BREAKING for the same routes | `decide` runs the design draft; a refused dispatch is named `design-concept` | reasoned: the route table of its spec has both sides of the threshold |
| `scripts/lib/record-adoption.ts:73` (`planAdvance`) | BREAKING for the same routes | an adopted pull request is refused at `carry` and parked for the owner, not later at `--phase pr` | reasoned: its spec has both sides |
| an own open pull request with such a route (`scripts/route-artifacts.ts --phase pr`) | BREAKING, wanted | it is held until the owner approves, as with a set flag | reasoned: no open issue of this campaign has such a route |
| `scripts/campaign-record.ts:237, 274, 423` (`designTargets`) | TRANSPARENT | park, resolve and decide cover the same issues as the gate | reasoned: one function |

## Root cause
The delegation text resolves the flag by confidence before it is read. Every script reads the stored flag, so the gate and the approval card know nothing of the design run that the text starts.

- **Chosen**: one function, `needsDesign`, read by the gate, the approval card, the check for a finished design, the step chain and the adoption check. The workflow script cannot import, so `flagged` reads the confidence for `needs_design` only; every other flag stays raw. The script keeps one threshold constant, the renamed `SECURITY_CONFIDENCE_THRESHOLD`, which the existing parity spec pins. Changing the gate alone would park an issue whose chain never starts the design.
- **Rejected**: let the router store `needs_design: true` when its confidence is low. The stored route would no longer say what the router judged, and rows already stored would keep the gap.
- **Rejected**: the same rule for `needs_brainstorm`. Its dispatch is always off, so an approval would be asked for a concept that nobody writes.

## Task Breakdown
- [ ] **Specs**: the threshold table, the verdict, the approval card on `resolve` and on `decide`, the chain, the finished design, the adoption check, the workflow's route table. — **AC**: the cases at 55 fail before the change; those at 70 and with no confidence pass before and after.
- [ ] **Change**: `route-flags.ts`, its five readers and the workflow. — **AC**: `dispatchVerdict` refuses `needs_design: false` with confidence 55 until an approval for the issue and body hash is recorded (with docs governance on, the design is staged as well); the `Approve` answer on the card is that approval; typecheck passes.
- [ ] **Texts**: the seven references. — **AC**: each names the threshold and matches the function; the build leaves no drift.

## Execution Strategy & Stop Conditions
- If a spec for a route at or above the threshold changes its result, stop: AC 3 is broken.
- If `git merge-tree` against a pull request that is open at that time reports a conflict in a hand-written file, stop and stack on that pull request instead.

## Sprint Contract
- The verdict refuses a low design confidence until the approval is recorded, and names the confidence.
- The approval card records that approval.
- Routes at or above the threshold, or with no design confidence, are judged as before.

## Plan Critic Results

- Audit 1: completed, 4 findings
- Audit 2: completed, 5 findings

| Audit | Lens | Severity | Section | Finding | Evidence | Disposition |
|---|---|---|---|---|---|---|
| 1 | implementation-readiness | major | Threat Model and Touch-Paths | The gate refuses an issue for which no design was written; the plan names no follow-up, ordering or interim route | workflows/campaign-chains.js:29, :216 and :682 read the raw flags, so decide plans a low-confidence route and never drafts its design | resolved: the plan was revised for it, and audit 2 read the new version |
| 1 | implementation-readiness | major | Dependency Blast-Radius | An adopted pull request passes the adoption checks and is refused later; the plan does not say which is meant | scripts/lib/record-adoption.ts:21 and :73, phase-catchup.md and phase-review.md step 4 read the raw flag; route-artifacts.ts:42 runs the same verdict for --phase pr | resolved: the plan was revised for it, and audit 2 read the new version |
| 1 | implementation-readiness | nit | Dependency Blast-Radius, row promisedRoutes | With docs governance on, the staged design is needed as well as the approval | scripts/lib/route-artifacts.ts:176 calls promisedRoutes inside dispatchVerdict | not-worth: nit: never holds a plan |
| 1 | implementation-readiness | nit | Documentation Impact | Add the wording or say why these texts stay | orchestrator-dispatch.md:280, claude-code-native.md:139 and blackhole-vcodes.md:130 describe the case by the stored flag | not-worth: nit: never holds a plan |
| 2 | implementation-readiness | major | Dependency Blast-Radius (planAdvance row); Threat Model, Denial of Service; Touch-Paths scripts/lib/record-adoption.ts | The approval card does not cover an adopted pull request, so the plan must say how such an entry leaves its park and what the refusal says | scripts/lib/record-adoption.ts planAdvance refuses carry on the resolved flag and never reads a concept approval; phase-catchup.md:102 parks such a pull request and spawns no planner; parkWaitingDesigns parks a card only for awaiting-design-approval notes | intentional: accepted trade-off: still reported after the one revision |
| 2 | implementation-readiness | nit | Root cause, Chosen | Name the exact condition: only needs_design gets the confidence reading | workflows/campaign-chains.js:191 flagged is generic and also serves the park and investigate flags | not-worth: nit: never holds a plan |
| 2 | reuse | nit | Root cause, Chosen (threshold in the workflow script) | Say that the script keeps one constant, renamed for both uses | workflows/campaign-chains.js:610-611 already repeats the threshold as SECURITY_CONFIDENCE_THRESHOLD and campaign-chains.test.ts:1335 pins it | not-worth: nit: never holds a plan |
| 2 | implementation-readiness | nit | Task Breakdown, Specs | Add both to the task | The Specs task names neither the adoption nor the workflow specs that Touch-Paths promise | not-worth: nit: never holds a plan |
| 2 | comprehension | nit | Execution Strategy & Stop Conditions, second bullet | Read the open pull requests at implement time | gh pr view reports 3155 and 3163 as CLOSED | not-worth: nit: never holds a plan |
