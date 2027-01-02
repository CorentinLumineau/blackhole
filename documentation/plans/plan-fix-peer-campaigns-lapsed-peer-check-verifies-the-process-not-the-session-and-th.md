---
type: plan
summary: "Read a failed peer process scan as unknown, and stop pid-verifying a record whose session was replaced on its host process"
status: archived
outcome: implemented
review_trigger: "on issue-close #4154"
created: 2027-01-02
last_updated: 2027-01-02
issue: "#4154"
track: standard
task_type: bugfix
---

# Plan - Issue #4154

## Objective
`detect` never answers `solo` because a process scan failed, and a record whose session was replaced on its host process does not stay live for as long as that process.

Root causes:
- The `ps` calls in `scripts/peer-campaigns.ts` set no output limit, and a failed, timed-out or cut scan returned the same empty set as "no such process".
- `isHostProcessVerified` matches pid, start time and command. These name a process, and one process can run several sessions in turn.

## Touch-Paths
- `scripts/peer-campaigns.ts`, `scripts/lib/peer-campaigns.ts`
- `scripts/forge-sync.ts`, `scripts/backlog-hygiene.ts`, `scripts/merged-branch-cleanup.ts` (consumers of an unknown verdict)
- `scripts/lib/campaign-status/launch-summary.ts`
- `scripts/peer-campaigns-scan.test.ts`, `scripts/lib/peer-campaigns.test.ts`, `scripts/lib/campaign-status/launch-summary.test.ts`
- `src/references/multitask-mode.md`, `src/references/launch-gate.md`, `src/references/coordinator-dashboard.md` and the generated mirrors
- `documentation/decisions/ADR-057-peer-campaign-detection-registry.md`

## Documentation Impact
The three references above and an amendment to ADR-057.

## Task Breakdown
1. Unknown scan. One `runPs` helper with `PS_MAX_BUFFER`; unknown is its own value through `sessionAlive` and `processInfo`.
   **AC**: with an unknown scan, `heartbeat` deletes no record, and a lapsed same-host record gives `unknown` with its session in `unverified_sessions`.
   **AC**: an output larger than 1 MiB is returned whole.
   **AC**: a host with no process scan (Windows, no `ps`, or a `ps` that refuses the options) keeps lease-only behaviour, never a permanent unknown.
2. Replaced session. `refresh --hook` writes `replaced_by` into the other records of this host on its pid.
   **AC**: only that field changes, the marked record lapses on its lease, and the next heartbeat or refresh of its session removes the field.
   **AC**: the next session of the same worktree still supersedes it and takes its claims.

## Follow-up (not work now)
None.
