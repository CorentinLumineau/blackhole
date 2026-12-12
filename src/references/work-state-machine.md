---
description: Canonical map of every work state, its transition owner and the forge label that carries each claim
globs:
  - .blackhole/queue.json
alwaysApply: false
---

# Work State Machine

One place that lists the states a unit of work moves through, who moves it and which forge label
records the claim. It names the sources of truth and links the schema; it does not restate them.
`scripts/lane-claim-docs.test.ts` fails when a state or verdict defined in code is missing here.

## Sources of truth

| Concern | Symbol | File |
|---------|--------|------|
| Queue `status` values | `QUEUE_STATUSES` | `scripts/lib/campaign-status/queue.ts` |
| Queue `phase` values | `QUEUE_PHASES` | `scripts/lib/campaign-status/queue.ts` |
| Statuses a campaign worked (release scope) | `DISPATCHED_STATUSES` | `scripts/lib/claim-release.ts` |
| Contract claim labels at dispatch | `claimLabelsOrCampaign` | `scripts/lib/claim-release.ts` |
| Contract claim labels at release | `readClaimLabels` | `scripts/lib/claim-release.ts` |
| Lane claim and release verdicts | `ClaimResult`, `ReleaseResult` | `scripts/lib/forge-adapter/types.ts`, `scripts/claim.ts` |

Field schema and scheduling: `queue-dag.md`. Claim steps at dispatch: `orchestrator-dispatch.md`
§ Lane claim and release and § Contract claim labels.

## Queue status

| State | Meaning | Entered by | Owner | Forge label |
|-------|---------|------------|-------|-------------|
| `blocked` | held by an owner gate, a dependency or a peer claim | orchestrator triage, `forge-sync` | orchestrator | none; a peer's `in-progress:<lane>` explains an `another lane:` note |
| `ready` | eligible to dispatch | orchestrator triage, dependency satisfied | orchestrator | none |
| `in-flight` | a worker or review owns it | dispatch after the claim | orchestrator | claim label |
| `merged` | the PR landed | merge protocol (`phase-loop.md`) | orchestrator | none; claim label released |
| `closed` | closed without a merge | forge sync, abandon | orchestrator | none; claim label released |

`in-flight`, `merged` and `closed` are the `DISPATCHED_STATUSES`: the only entries a release pass
touches, since a `ready` or `blocked` entry may be claimed by another owner.

## Queue phase

| State | Meaning | Owner |
|-------|---------|-------|
| `handle` | triage and clarification | orchestrator |
| `plan` | planner writes the plan | planner worker |
| `implement` | implementer worker opens the PR | implementer worker |
| `review` | reviewer verdict and fix rounds | reviewer, orchestrator |
| `done` | merged or closed | orchestrator |

Phase also shows as a mutually exclusive `phase:*` label on the issue and PR
(`forge-sync.md` § Phase labels, `scripts/phase-label.ts`). It is never a claim.

## Transitions

1. `ready` to `in-flight`: lane claim (`scripts/claim.ts --claim`), then contract claim
   (`scripts/claim-labels.ts`), then dispatch.
2. `in-flight` to `merged`: merge protocol; releases the lane claim (`scripts/claim.ts --release`).
3. `in-flight` to `ready` or `blocked`: worker failure, `stop --abandon`, owner gate or a peer claim; releases the lane claim.
4. Any status to `closed`: the issue closes on the forge.
5. Stop and campaign end: `scripts/release-claims.ts` removes contract claim labels, except where an open PR links the issue.

## Claim labels

| Label | Applied by | Released by | Config |
|-------|------------|-------------|--------|
| `in-progress:<lane>` | `scripts/claim.ts --claim` | `scripts/claim.ts --release`, or lease expiry | `catchup.lane` |
| entries of `claim_labels` | `scripts/claim-labels.ts` | `scripts/release-claims.ts` | `claim_labels` |
| campaign label | `scripts/claim-labels.ts`, only when `claim_labels` is empty | never | `issue_labels.campaign` |
| `ai-review:LGTM`, `ai-review:NEEDS_CHANGES` | the review pipeline | the review pipeline | none; read by `merge-gate.md` |

### Lane claim verdicts (ADR-054)

| Verdict | Dispatch action |
|---------|-----------------|
| `CLAIMED` | dispatch |
| `ALREADY-OWN` | dispatch |
| `RECLAIMED` | dispatch; a stale claim was taken over |
| `SKIP` | dispatch; no lane configured |
| `CLEAR` | nothing holds the issue (probe-only) |
| `HELD` | do not dispatch; `blocked` with an `another lane:` or `open PR:` note |
| `CLOSED` | do not dispatch; the issue is closed |
| `RELEASED` | release removed the claim |
| `NOT-HELD` | release touched nothing |
