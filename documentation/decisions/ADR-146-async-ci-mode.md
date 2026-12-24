---
type: adr
summary: "pipeline.ci_mode async records the remote CI of each own open pull request per commit in queue.json and reads it once per turn, so the next issue starts without waiting; the wave planner turns red into a ci-fix ahead of new issues and green into the unchanged merge gate, and blocking stays the default"
status: accepted
review_trigger: "on a change to pipeline.ci_mode, ci_watch, ci-drain.ts, or the CI steps of the merge protocol"
created: 2026-12-24
last_updated: 2026-12-24
related:
  - documentation/decisions/ADR-050-project-thread-pattern.md
  - documentation/decisions/ADR-140-computed-parallelism.md
  - documentation/decisions/ADR-143-agent-wait-is-ci-time-read-from-the-forge.md
  - documentation/decisions/ADR-145-orchestrator-session-granularity.md
---

# ADR-146: A campaign can run without waiting for remote CI

## Status

accepted. Decided under `autonomy.mode: full` for issue #3152.

## Context

A thread that opened a pull request waited 30 to 45 minutes for remote CI before it took the next issue. The
wave planner did not know that a pull request was waiting: an approved one was always a `merge-gate` action, whose
second step is the CI wait. A campaign with only such pull requests left had no way to say "come back later" either:
the planner knew `wait-foreign`, `parked` and `empty`.

## Decision

1. **Switch.** `pipeline.ci_mode`: `blocking` (default, unchanged) or `async`. Doctor: `D-PIPELINE-01`.
2. **State.** `ci_watch` on the queue entry: pull request, commit, `awaiting-ci`, `ready`, `needs-fix` or `merged`. It
   is bound to the commit, so a push starts a new wait. `scripts/ci-drain.ts` is its only writer; the forge sync removes one
   whose commit is no longer the head.
3. **One read per plan.** `ci-drain.ts` runs before each `wave-plan.ts plan`, reads each own open pull request once and never waits.
4. **The planner decides.** `drainStep` holds a waiting pull request's merge without a worker slot, plans a red one as
   `ci-fix` ahead of new issues, and leaves a green one to the merge gate. With only waiting ones left, `planWave` prints `rest: wait-ci`.
5. **No gate moves.** `ci_watch` says when to look again. The merge protocol still reads the checks of the exact head it merges.

Playbook: `ci-pipeline.md`.

## Alternatives Considered

| Option | Why not |
|---|---|
| A separate ledger of waiting pull requests | A second record of the same pull requests, with its own writer and its own drift; the queue entry already holds `pr`, `pr_facts` and the review |
| A `notes` token (`awaiting-ci`) | Notes carry no commit, so a verdict would outlive the head it was read on; `ci-red` already has that weakness |
| Read CI in the forge sync | The sync runs for every campaign and command; this read costs two or three calls per pull request and only this mode needs it |
| Forge auto-merge | It merges on green alone. The campaign's own gates (review independence, owner gate, merge risk) run at merge time and would be skipped |
| A background poller per pull request | The wait `async` is there to remove: one process and one wake per pull request, lost with the session |

## Consequences

- An issue starts while earlier pull requests wait, up to `wave_scheduling.max_open_agent_prs`. More open pull requests at
  once means more base merges after each landing.
- A repo with slow CI finishes its last pull requests in 10-minute wakes. A head that waits two hours is reported `stuck`.
- `started_meanwhile` in the drain report comes from `pace-log.jsonl`, which keeps the newest 200 waves.
