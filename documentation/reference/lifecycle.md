---
type: reference
summary: "Every state machine of the campaign with its states, moves, guards and diagrams, generated from scripts/lib/lifecycle.ts"
status: current
review_trigger: "on a change to scripts/lib/lifecycle.ts"
created: 2026-12-23
last_updated: 2026-12-23
related:
  - documentation/decisions/ADR-139-one-declared-lifecycle.md
---

# Lifecycle reference

Generated from `scripts/lib/lifecycle.ts` by `bun run scripts/lifecycle.ts docs --write`. Do not edit it by hand: `bun run verify` fails when it differs from the code. The decision behind it is ADR-139.

A stored state is a field of `queue.json`, and the state write guard refuses a move that is not listed here. A derived state is worked out each time it is needed and is never saved.

## Issue

Stored: `queue.json` `issues.<n>.status`.

```mermaid
stateDiagram-v2
    state "in-flight" as in_flight
    [*] --> blocked
    [*] --> ready
    blocked --> ready: blocker cleared
    blocked --> merged: pull request merged outside the flow
    blocked --> closed: issue closed on the forge
    ready --> blocked: owner gate, dependency or foreign claim
    ready --> in_flight: worker dispatched
    ready --> merged: pull request merged outside the flow
    ready --> closed: issue closed on the forge
    in_flight --> ready: worker or claim lost, or pull request closed unmerged
    in_flight --> blocked: owner gate, a linked pull request landed with the issue open, or the claim lost to another holder
    in_flight --> merged: pull request merged
    in_flight --> closed: issue closed on the forge
    merged --> [*]
    closed --> [*]
```

| State | Meaning |
|-------|---------|
| `blocked` | waits for a person, a dependency or another holder |
| `ready` | can be dispatched |
| `in-flight` | a worker, a review or an open pull request holds it |
| `merged` | its pull request landed (final) |
| `closed` | ended without a merge (final) |

| From | To | When | Only if | Who |
|------|----|------|---------|-----|
| `blocked` | `ready` | blocker cleared | no open dependency, owner question or foreign claim | orchestrator, forge-sync |
| `blocked` | `merged` | pull request merged outside the flow | the forge reports the merge | forge-sync |
| `blocked` | `closed` | issue closed on the forge | the forge reports it closed | forge-sync |
| `ready` | `blocked` | owner gate, dependency or foreign claim | the reason is in `notes` | orchestrator, forge-sync |
| `ready` | `in-flight` | worker dispatched | the claim is won and the wave receipt holds the unit | orchestrator |
| `ready` | `merged` | pull request merged outside the flow | the forge reports the merge | forge-sync |
| `ready` | `closed` | issue closed on the forge | the forge reports it closed | forge-sync |
| `in-flight` | `ready` | worker or claim lost, or pull request closed unmerged | no live worker; branch and pull request are kept when they exist | orchestrator, forge-sync |
| `in-flight` | `blocked` | owner gate, a linked pull request landed with the issue open, or the claim lost to another holder | the reason is in `notes` | orchestrator, forge-sync |
| `in-flight` | `merged` | pull request merged | the forge reports the merge | orchestrator, forge-sync |
| `in-flight` | `closed` | issue closed on the forge | the forge reports it closed | forge-sync |

## Issue phase

Stored: `queue.json` `issues.<n>.phase`.

```mermaid
stateDiagram-v2
    [*] --> handle
    [*] --> review
    handle --> plan: routed
    handle --> implement: routed without a plan
    handle --> review: open pull request found
    handle --> done: issue finished or split
    plan --> handle: routed again
    plan --> implement: plan ready
    plan --> review: open pull request found
    plan --> done: issue finished
    implement --> handle: routed again, or pull request closed unmerged
    implement --> plan: plan no longer fits
    implement --> review: pull request open
    implement --> done: issue finished
    review --> handle: routed again, or pull request closed unmerged
    review --> plan: plan no longer fits
    review --> implement: changes requested or checks failing
    review --> done: issue finished
    done --> [*]
```

| State | Meaning |
|-------|---------|
| `handle` | triage, routing and clarification |
| `plan` | the plan is being written or waits for approval |
| `implement` | code is being written, a fix round included |
| `review` | a pull request is open and under review |
| `done` | no work left; also a split parent that only tracks its children (final) |

| From | To | When | Only if | Who |
|------|----|------|---------|-----|
| `handle` | `plan` | routed | the route is recorded | orchestrator |
| `handle` | `implement` | routed without a plan | the route skips the plan | orchestrator |
| `handle` | `review` | open pull request found | the pull request links the issue | forge-sync |
| `handle` | `done` | issue finished or split | the status is terminal, or `blocked` for a split parent | orchestrator, forge-sync |
| `plan` | `handle` | routed again | the plan showed another route | orchestrator |
| `plan` | `implement` | plan ready | the plan passes its checks | orchestrator |
| `plan` | `review` | open pull request found | the pull request links the issue | forge-sync |
| `plan` | `done` | issue finished | the status is terminal | orchestrator, forge-sync |
| `implement` | `handle` | routed again, or pull request closed unmerged | no open pull request | orchestrator, forge-sync |
| `implement` | `plan` | plan no longer fits | the plan drifted from the target branch | orchestrator |
| `implement` | `review` | pull request open | the pull request links the issue | orchestrator, forge-sync |
| `implement` | `done` | issue finished | the status is terminal | orchestrator, forge-sync |
| `review` | `handle` | routed again, or pull request closed unmerged | no open pull request | orchestrator, forge-sync |
| `review` | `plan` | plan no longer fits | the plan drifted from the target branch | orchestrator |
| `review` | `implement` | changes requested or checks failing | the verdict or the failing check is recorded | orchestrator |
| `review` | `done` | issue finished | the status is terminal | orchestrator, forge-sync |

## Milestone

Stored: `queue.json` `initiatives.<id>.milestones[].status`.

```mermaid
stateDiagram-v2
    state "in-flight" as in_flight
    [*] --> pending
    pending --> in_flight: milestone claimed
    pending --> merged: last issue finished outside the flow
    pending --> closed: last issue closed or dropped
    in_flight --> pending: released, or its claim expired
    in_flight --> merged: last issue finished
    in_flight --> closed: last issue closed or dropped
    merged --> [*]
    closed --> [*]
```

| State | Meaning |
|-------|---------|
| `pending` | planned, nobody works on it |
| `in-flight` | claimed; its issues are being worked |
| `merged` | every issue is finished and at least one merged (final) |
| `closed` | every issue ended without a merge, or was dropped (final) |

| From | To | When | Only if | Who |
|------|----|------|---------|-----|
| `pending` | `in-flight` | milestone claimed | every `depends_on` milestone is terminal and the initiative is active | claim |
| `pending` | `merged` | last issue finished outside the flow | every issue is terminal, one merged | orchestrator, forge-sync |
| `pending` | `closed` | last issue closed or dropped | no issue is left and none merged | orchestrator, forge-sync |
| `in-flight` | `pending` | released, or its claim expired | no issue of it is in flight, has an open pull request or carries a claim | claim, forge-sync |
| `in-flight` | `merged` | last issue finished | every issue is terminal, one merged | claim, orchestrator, forge-sync |
| `in-flight` | `closed` | last issue closed or dropped | no issue is left and none merged | claim, orchestrator, forge-sync |

## Initiative

Stored: `queue.json` `initiatives.<id>.status`.

```mermaid
stateDiagram-v2
    [*] --> proposed
    [*] --> active
    proposed --> active: approved
    proposed --> done: rejected
    active --> paused: owner request or stop rule
    paused --> active: resumed
    active --> active: planned again
    active --> done: last milestone finished
    paused --> done: ended by the owner
    done --> [*]
```

| State | Meaning |
|-------|---------|
| `proposed` | designed, not approved |
| `active` | its milestones can be claimed |
| `paused` | nothing new starts; running work finishes |
| `done` | finished (final) |

| From | To | When | Only if | Who |
|------|----|------|---------|-----|
| `proposed` | `active` | approved | the owner signed off, or the autonomy setting allows it | owner, orchestrator |
| `proposed` | `done` | rejected | none | owner |
| `active` | `paused` | owner request or stop rule | `pause_reason` is set | owner, forge-sync |
| `paused` | `active` | resumed | `resumed_at` is set | owner |
| `active` | `active` | planned again | it is perpetual and every milestone is terminal | orchestrator |
| `active` | `done` | last milestone finished | every milestone is terminal, it is not perpetual and no improvement loop of it runs | forge-sync |
| `paused` | `done` | ended by the owner | none | owner |

## Pull request

Derived: the forge: state, checks, reviews and labels.

```mermaid
stateDiagram-v2
    state "checks-failing" as checks_failing
    state "in-review" as in_review
    state "changes-requested" as changes_requested
    [*] --> open
    open --> checks_failing: check failed
    checks_failing --> open: fix pushed
    open --> in_review: reviewer dispatched
    in_review --> changes_requested: verdict NEEDS_CHANGES
    changes_requested --> in_review: fix pushed
    in_review --> mergeable: verdict LGTM
    mergeable --> open: head moved
    mergeable --> merged: merge
    open --> held: owner gate
    held --> open: answered
    open --> stale: age limit passed
    stale --> open: adopted
    stale --> closed: hygiene pass
    open --> superseded: issue finished by another pull request
    superseded --> closed: hygiene pass
    open --> closed: closed by a person
    merged --> [*]
    closed --> [*]
```

| State | Meaning |
|-------|---------|
| `open` | waits for checks or for a reviewer |
| `checks-failing` | a check failed or the branch conflicts |
| `in-review` | a review is running |
| `changes-requested` | the verdict asks for a fix |
| `mergeable` | approved with green checks |
| `held` | waits for a person |
| `stale` | no activity past the age limit |
| `superseded` | another pull request finished its issue |
| `merged` | landed (final) |
| `closed` | closed without a merge (final) |

| From | To | When | Only if | Who |
|------|----|------|---------|-----|
| `open` | `checks-failing` | check failed | the result is for the current head | forge |
| `checks-failing` | `open` | fix pushed | the claim is still held | orchestrator |
| `open` | `in-review` | reviewer dispatched | checks are green | orchestrator |
| `in-review` | `changes-requested` | verdict NEEDS_CHANGES | the verdict is for the current head | orchestrator |
| `changes-requested` | `in-review` | fix pushed | the claim is still held | orchestrator |
| `in-review` | `mergeable` | verdict LGTM | the verdict is for the current head and checks are green | orchestrator |
| `mergeable` | `open` | head moved | a new commit makes the verdict stale | forge |
| `mergeable` | `merged` | merge | the claim is still held and the merge gate passes | orchestrator, owner |
| `open` | `held` | owner gate | a hold label or note is set | orchestrator, owner |
| `held` | `open` | answered | the hold is removed | owner |
| `open` | `stale` | age limit passed | not held, own lane | forge-sync |
| `stale` | `open` | adopted | its issue is still queued | orchestrator |
| `stale` | `closed` | hygiene pass | its issue is no longer queued | forge-sync |
| `open` | `superseded` | issue finished by another pull request | the issue is terminal | forge-sync |
| `superseded` | `closed` | hygiene pass | own lane, not held | forge-sync |
| `open` | `closed` | closed by a person | none | owner |

## Claim

Derived: the claim ref on the forge.

```mermaid
stateDiagram-v2
    [*] --> free
    free --> held: acquired
    held --> held: renewed
    held --> free: released
    held --> expired: lease passed
    expired --> held: renewed by its holder, or taken over
```

| State | Meaning |
|-------|---------|
| `free` | nobody holds it |
| `held` | one holder, renewed within the lease |
| `expired` | not renewed within the lease |

| From | To | When | Only if | Who |
|------|----|------|---------|-----|
| `free` | `held` | acquired | the forge accepted the create-only push | claim |
| `held` | `held` | renewed | the ref did not move since the holder read it | claim |
| `held` | `free` | released | the caller is the holder | claim |
| `held` | `expired` | lease passed | no renewal | session |
| `expired` | `held` | renewed by its holder, or taken over | another holder waits for the grace period | claim |

## Session

Derived: the peer registry heartbeat.

```mermaid
stateDiagram-v2
    [*] --> live
    live --> orphaned: crashed or lost
    live --> ended: stopped
    orphaned --> live: resumed
    ended --> [*]
```

| State | Meaning |
|-------|---------|
| `live` | its heartbeat is younger than the lease |
| `orphaned` | its heartbeat is older than the lease |
| `ended` | stopped cleanly (final) |

| From | To | When | Only if | Who |
|------|----|------|---------|-----|
| `live` | `orphaned` | crashed or lost | the lease passed without a heartbeat | session |
| `live` | `ended` | stopped | no worker is left running | session |
| `orphaned` | `live` | resumed | a session continues from the phase, branch and pull request of each entry | session |
