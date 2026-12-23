---
type: plan
summary: "fix(merge-gate): cancelled gate runs, stale owner approvals and an outdated ADR-050 line"
status: archived
outcome: implemented
review_trigger: "on issue-close #2888"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2888"
track: standard
supersedes_adr: null
---

# Plan - Issue #2888

## Objective
A green pull request is not blocked by a cancelled duplicate of its own gate, and an owner approval that no longer covers the head is asked again instead of blocking in silence.

## Split
Two pull requests, each with its own child issue, because each fix can be reverted without the other:
1. #2893: how the gate run is read, and the outdated line of ADR-050.
2. #2894: which approvals the decide round asks again. It is stacked on the first, since both edit `pr-readiness.ts`.

## Design decisions
- **The gate follows the rule that already exists.** `withoutCancelledDuplicates` drops a cancelled check when its producer also succeeded on that head. It ran on the other checks only; it now runs before the gate is read, for check runs and for the workflow-run fallback. The runs are read when the gate holds a cancelled check, since the producer is known only from them. Unreadable runs excuse nothing.
- **The gate asks for more than the other checks.** A cancelled gate job is dropped only when a job of the same name and producer succeeded, so a cancelled run that was doing more still blocks. In the workflow-run fallback a run's success says nothing about its jobs, so the jobs are read: the successful run must have run every job of the cancelled one and skipped none.
- **Ruling on the first stop condition:** a run started by a label change can be cancelled after an earlier success on the same head. It is dropped only when each of its jobs already succeeded on that head, which is what the gate asks; the approval itself is dated separately.
- **A stale approval is what the merge train calls stale.** The judgment moves out of `evaluateReadiness` into one exported function, used by both. An approval whose time or whose head arrival cannot be read is stale for both, so what the train blocks is always asked.
- **An approval that cannot be dated is asked in other words.** A deleted fork, or a token that cannot read the head repository, is not cured by a new label, so the question says so and recommends Hold.
- **The answer is bound to the head the question named.** A head that moved in between is asked again, not labelled.
- **Only pull requests with both labels cost a read:** the pending label alone already asks, and one without it is not gated.

Alternative considered: let the decide round call `prReadiness` for each gated pull request. One function, but it reads checks and runs that the question does not need, for every open pull request, at every round.

## Touch-Paths
- `scripts/lib/merge-gate/pr-readiness.ts`
- `scripts/lib/merge-gate/pr-readiness.test.ts`
- `scripts/lib/campaign-status/owner-gate.ts`
- `scripts/lib/campaign-status/owner-gate.test.ts`
- `src/references/decision-parking.md`
- `src/references/config-template.md`
- `documentation/decisions/ADR-050-project-thread-pattern.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Scope Amendments
- 2026-12-23 — widen — `src/references/config-template.md` — its `decisions.owner_gate` row says that only the consumer's gate judges whether an approval is current
- 2026-12-23 — narrow — `scripts/lib/campaign-status/owner-gate.ts` — the reader reports `approval_gap` (`stale` or `undated`) and `head_sha` instead of one yes/no, since the two cases need different questions

## Documentation Impact
The line of ADR-050 about deploy previews; the decide round section of the decision parking playbook; the `decisions.owner_gate` row of the config template.

## Critical Files
- `scripts/lib/merge-gate/pr-readiness.ts`
- `scripts/lib/campaign-status/owner-gate.ts`

## Codebase Conventions
- Forge reads are injected; specs pass fixtures and never call a forge.
- A read that fails is a blocking reason or an unchecked line, never a throw and never "none waiting".

## Database/API Schema Changes
None.

## Threat Model
| Threat | Mitigation |
|---|---|
| Spoofing: another workflow with the same name succeeds and hides a cancelled gate | The match is by producer (workflow, event and branch), not by name; a spec covers another producer |
| Tampering: a failed gate is hidden by a success | Only a cancelled check is ever dropped; a spec covers a failure beside a success |
| Repudiation: nobody can tell why an approval was asked again | The question says that the head arrived after the approval |
| Information disclosure | None: no new text leaves the campaign |
| Denial of service: a read for each open pull request | Only pull requests that carry both labels are read |
| Elevation of privilege: a stale approval counts as current | An unreadable time is stale; the merge train still blocks by the same function |

## Execution Strategy & Stop Conditions
- If a cancelled gate can be the later, meaningful run of a producer that succeeded before a label changed, stop: the freshness check of the approval must cover that case, or the rule is wrong for gates.
- If the second pull request needs a new read in `github-rest.ts`, stop: the reads exist.

## Issue acceptance criteria, red tests and mutations
| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | A cancelled gate does not block beside a success of its producer | both orders, from checks and from runs: no blocking reason | read the gate from the unfiltered checks in either branch; do not read the runs for a cancelled gate |
| 1b | Everything else still blocks | cancelled twice, a failure beside a success, another producer, unreadable runs or jobs, a job the successful run skipped or never had, a workflow whose name only starts like the gate | match by name; drop failures too; drop the same-name rule; drop the skipped-job rule |
| 2 | A stale approval is asked again | both labels and a head that arrived later: one question that says so; a current approval: none; an undatable one: recommends Hold | keep the label-only test; treat an unreadable time as current |
| 3 | ADR-050 is right | read by the reviewer | none, prose |

## Task Breakdown
- [ ] **#2893**: failing specs, the gate reading, the ADR line. — **AC**: rows 1, 1b and 3 pass.
- [ ] **#2894**: failing specs, the shared judgment, the reader, the question and the playbook. — **AC**: row 2 passes and the decide round makes no extra read for a pull request without both labels.
- [ ] **Mutations**: apply each once and revert. — **AC**: each fails its named test.

## Sprint Contract
Done means the acceptance criteria of the three tasks above, and a security review covers both pull requests.
