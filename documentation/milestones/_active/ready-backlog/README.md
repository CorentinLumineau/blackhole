---
type: plan
summary: "ready-backlog, the perpetual initiative of this repo: open pull requests first, then the ready issues in Pareto order; its goals, not-goals, stop rule and drain exit condition"
status: current
review_trigger: "when the goals, the stop rule or the drain rule of the initiative change"
created: 2026-12-22
last_updated: 2026-12-22
related:
  - documentation/decisions/ADR-085-initiatives-in-queue-state.md
---

# Initiative: ready-backlog

The campaign of this repo always has one active initiative, `ready-backlog`. It finishes the open pull requests, then works the ready issues in Pareto order, and it never becomes `done`: new issues join it as new milestones.

The live state is `initiatives["ready-backlog"]` in the campaign's `.blackhole/queue.json`, which is not tracked by git. This page holds what does not change from turn to turn. Print the live state with `bun run scripts/campaign-status.ts --json` (`initiatives`).

## Brief

Every planner, implementer and reviewer of its milestones gets this text (`initiative-claim.ts --brief --initiative ready-backlog`).

**Problem**: campaigns run issue by issue, while finished work waits in open pull requests.

| Goals | Not-goals |
|---|---|
| Open agent pull requests come first: none stays without activity for more than 24 h unless it waits on the owner | Tag, publish or delete a release |
| Ready issues are worked in Pareto order, dependencies first | Merge the release gate while the coverage baseline still lists a unit |
| `e2e/coverage-baseline.json` reaches zero uncovered units, so the held release gate can merge | Weaken a test, a guard or a check to make a change pass |
| | Fix something noticed outside the planned touch paths in the same pull request; file an issue instead |
| | Put content of a private repository into code, docs, issues or pull requests |

**Success KPI**: no agent pull request idle for more than 24 h, and no uncovered unit in `e2e/coverage-baseline.json`.

## Stop rule

`max_consecutive_failures: 3`. Three pull requests of its issues closed unmerged in a row pause the initiative and park one owner decision. There is no `min_kpi_delta`: that rule reads an improvement loop, and no loop belongs to this initiative.

## Drain first

The `D` milestones finish open pull requests. Every `M` milestone depends on each `D` milestone that was open when it was designed.

**Exit condition of a drain**: every pull request it lists is merged, closed or waiting on the owner, and, where it sets `stale_hours: 24`, no open agent pull request has been without activity for more than 24 h with no worker on it. The forge sync checks it every turn (`phase-handle.md` § Drain milestones).

The release-gate stack (#2455, #2470, #2471) waits on the owner by decision PD-53: once merged, it refuses every release until the coverage baseline is empty. It therefore never blocks the drain, and it merges last, after the coverage burn-down (#2465, #2596).

## Keeping it going

| When | Command |
|---|---|
| A forge sync added ready issues | `bun run scripts/initiative-design.ts --apply --activate --initiative ready-backlog` |
| Open pull requests pile up again | the same, with `--drain <json file>` and the next free `D` number |
| It paused and the owner resumes it | `bun run scripts/initiative-design.ts --resume --initiative ready-backlog` |

An issue that another lane holds, that waits on the owner or that already has a pull request joins no `M` milestone. Run the command without `--apply --activate` to see why: `excluded` lists each such issue whose status is `ready`, with the reason. A `blocked` or `in-flight` one is not listed; its `notes` in the queue say what it waits for.
