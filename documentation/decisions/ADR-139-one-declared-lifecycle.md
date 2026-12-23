---
type: adr
summary: "Every entity the campaign drives (initiative, milestone, issue, pull request, claim, session) has one declared state machine in scripts/lib/lifecycle.ts; the state guard refuses an undeclared edge, forge sync repairs orphans, and a claim is a git ref so exactly one holder wins; labels alone, comment ordering and a stored state per entity are rejected"
status: accepted
review_trigger: "on a new state or edge in scripts/lib/lifecycle.ts, a change to the claim lease or grace, or a forge that refuses refs/blackhole/*"
created: 2026-12-22
last_updated: 2026-12-23
related:
  - documentation/decisions/ADR-051-stacking-only-overlap-strategy.md
  - documentation/decisions/ADR-053-behaviour-e2e-suite.md
  - documentation/decisions/ADR-057-peer-campaign-detection-registry.md
  - documentation/decisions/ADR-085-initiatives-in-queue-state.md
  - documentation/decisions/ADR-140-computed-parallelism.md
---

# ADR-139: One declared lifecycle for every campaign entity

## Status

accepted. Decided under `autonomy.mode: full`. The changes land in several pull requests; the generated reference `documentation/reference/lifecycle.md` always describes the code on its own commit, this record describes the decision.

## Context

The states a unit of work moves through are spread over the code and the playbooks. An audit of the code on 2026-12-22 found that the enums exist but the edges are not enforced:

| Finding | Evidence |
|---------|----------|
| `QUEUE_TRANSITIONS` lists 11 edges, but only the e2e suite reads it. A write that moves `merged` back to `ready` passes the guard | `scripts/lib/campaign-status/queue.ts`, `scripts/lib/state-write-guard.ts` |
| Nothing moves an entry out of `in-flight` when its worker dies. The `dispatch` stamp never expires, so the entry counts as running and holds a slot | `scripts/lib/pareto-order.ts` `drainStep` |
| Milestone `merged` and initiative `done` are declared and never written by code | `scripts/lib/initiative-claim.ts`, `scripts/lib/forge-sync.ts` |
| A perpetual initiative is prose only; no field marks it | `src/references/phase-handle.md` |
| Two different lanes, or two hosts of one lane, can both read `CLAIMED`: a label has no order and no holder | `scripts/lib/forge-adapter/claim.ts` |
| At least eight places derive "what is this pull request waiting for", with different answers | `drainStep`, `open-pr-cap.ts`, `report.ts` and others |
| A pull request a human closed goes back to `ready` with its old stamp, so the entry reads as running | `scripts/lib/forge-sync.ts` |

These were read from the code. The pull requests that fix them carry the failing test for each.

## Decision

### 1. One declaration, in code

`scripts/lib/lifecycle.ts` declares, per machine: the states, the terminal states, and every edge with its trigger, its guard and who may fire it. The existing exports (`QUEUE_STATUSES`, `QUEUE_TRANSITIONS`, `INITIATIVE_STATUSES`, `MILESTONE_STATUSES`) are derived from it, so there is no second list to keep equal.

Four machines are **stored** in `queue.json`: issue status, issue phase, milestone status, initiative status. Three are **derived** and never stored: pull request, claim, session. Their truth lives on the forge, in the claim ref and in the peer registry; a stored copy would be a second source that goes stale.

### 2. The machines

Issue status. `merged` and `closed` are terminal.

```mermaid
stateDiagram-v2
    [*] --> blocked: ingested, not triaged
    [*] --> ready: ingested, runnable
    blocked --> ready: blocker cleared
    ready --> blocked: gate, dependency or peer claim
    ready --> in_flight: claim won, worker dispatched
    in_flight --> ready: worker lost, lease lost, PR closed unmerged
    in_flight --> blocked: owner gate, linked PR landed
    in_flight --> merged: PR merged
    ready --> merged: PR merged outside the flow
    blocked --> merged: PR merged outside the flow
    in_flight --> closed: issue closed
    ready --> closed: issue closed
    blocked --> closed: issue closed
    merged --> [*]
    closed --> [*]
```

Issue phase. A fix round is `review` to `implement`; there is no `fix` phase.

```mermaid
stateDiagram-v2
    [*] --> handle
    [*] --> review: ingested with an open PR
    handle --> plan
    handle --> implement: route needs no plan
    handle --> review: open PR found
    plan --> implement
    plan --> handle: re-route
    plan --> review: open PR found
    implement --> review: PR open
    implement --> plan: plan no longer fits
    implement --> handle: re-route
    review --> implement: changes requested
    review --> plan: plan no longer fits
    review --> handle: PR closed unmerged
    handle --> done
    plan --> done
    implement --> done
    review --> done
    done --> [*]
```

Milestone.

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> in_flight: milestone claim won
    in_flight --> pending: released, lease expired or orphaned
    in_flight --> merged: every issue done, at least one merged
    in_flight --> closed: every issue closed, none merged
    pending --> merged: every issue done outside the flow
    pending --> closed: milestone dropped
    merged --> [*]
    closed --> [*]
```

Initiative.

```mermaid
stateDiagram-v2
    [*] --> proposed
    [*] --> active
    proposed --> active: owner or rule approves
    proposed --> done: rejected
    active --> paused: owner pauses
    paused --> active: owner resumes
    active --> done: every milestone terminal, not perpetual
    paused --> done: owner ends it
    active --> active: perpetual, re-planned
    done --> [*]
```

Pull request (derived).

```mermaid
stateDiagram-v2
    [*] --> open
    open --> checks_failing
    checks_failing --> open: fix pushed
    open --> in_review
    in_review --> changes_requested
    changes_requested --> in_review: fix pushed
    in_review --> mergeable
    mergeable --> merged
    mergeable --> open: head moved
    open --> held: waits on a person
    held --> open
    open --> stale: no activity past the age limit
    stale --> open: adopted
    open --> superseded: another PR delivered the issue
    stale --> closed: its issue is no longer queued
    superseded --> closed
    open --> closed: closed by a person
    merged --> [*]
    closed --> [*]
```

Claim (derived from the claim ref) and session (derived from the peer registry).

```mermaid
stateDiagram-v2
    state "claim: free" as free
    state "claim: held" as held
    state "claim: expired" as expired
    [*] --> free
    free --> held: create-only push accepted
    held --> held: renewed
    held --> free: released
    held --> expired: no renewal within the lease
    expired --> held: holder renews, or another holder takes over after the grace
```

```mermaid
stateDiagram-v2
    state "session: live" as live
    state "session: orphaned" as orphaned
    state "session: ended" as ended
    [*] --> live
    live --> ended: clean stop
    live --> orphaned: heartbeat older than its lease
    orphaned --> live: a session resumes its entries
```

### 3. Invariants

| # | Invariant | Enforced by |
|---|-----------|-------------|
| I1 | A changed entry follows a declared edge | refused at write |
| I2 | A finished entry stays in phase `done`; an entry that is `ready` or `in-flight` never enters it. A `blocked` one may: a split parent only tracks its children | refused at write |
| I3 | An `in-flight` entry has a live worker, a pull request, or a stamp younger than its lease | repaired by forge sync; an entry nothing dates is reported |
| I4 | One holder per issue and per milestone | the claim ref |
| I5 | An entry with a pull request number names a pull request that links the issue | reported |
| I6 | A milestone is terminal exactly when all its issues are | written by forge sync |

I3 is a repair, not a refusal. A worker dies between two writes, so refusing the next write would block the write that repairs it.

### 4. Enforcement

- **At write.** `validateStateWrite` compares live and candidate and refuses an undeclared edge, naming the allowed ones. Entries that did not change, first writes and legacy values migration maps are exempt, the same rule the guard already uses for shape errors.
- **As a command.** `scripts/lifecycle.ts move` moves one entry through the guard and sets the fields that follow from the move. Playbooks call it instead of writing status with `jq`. Every refusal is appended to `decisions.jsonl`.
- **On a merge of two copies.** A state-branch merge can cross several edges at once, so it skips the edge check. In exchange a terminal status wins over a non-terminal one, so a merge can never bring finished work back.
- **In `verify`.** V-LIFECYCLE-01 fails when a playbook states an undeclared move, when a script writes an undeclared state into a queue entry, or when a generated file is stale. V-LIFECYCLE-02 fails on an invalid state in a live `queue.json`. A text scan cannot follow a computed value; the write guard covers that at run time.
- **For other tools.** `schemas/lifecycle.json` holds the machines as data, with a version.

### 5. The claim is a git ref

A claim is one ref, `refs/blackhole/claims/issue-<N>`. Acquiring it is a push that must create the ref; the server accepts one of two concurrent creates. Renewing, taking over and releasing are pushes of a child commit, which the server refuses when the ref moved. No force push is used anywhere.

The commit message holds the lane, the holders whose claim was taken over, a hash of host, campaign directory and a random id kept in the clone's git directory, a hash of host, home directory, account and repository, and the time. The hashes keep host names out of a public repository. The id is needed because cloud containers can share both a host name and a path; without it two of them would read one claim as their own. The `in-progress:<lane>` label stays as the signal people read.

The lease is 2 hours after the last renewal, and another holder may take over after 4 more hours. The sum is above five hours on purpose: a campaign waiting for a five-hour usage window does not lose its work. A holder checks its claim before a push and before a merge, and stops when it lost it.

Two campaigns that share one state branch are one line of work: a new cloud container continues what the last one left. It is another holder, since nothing tells a dead container from one still running, so it waits for the lease. Such a successor takes an expired claim over at once, without the grace: at the next dispatch, or at the check before a merge, since a PR that only waits for its merge is not dispatched again. A session that was itself replaced gets the claim back from a new dispatch only, since its work is the older one. So does a session of the same lane and account on the same machine, for the same repository. The price: the session before it may only be silent, waiting for its usage window, and then loses a claim that it would have kept for 4 more hours. While the new session holds the claim, the claim check stops the old one before a push or merge. Once the claim is released again, the check no longer tells it, and the work can be done twice. Parallel sessions on one machine avoid it with a lane each.

An issue that had a claim before keeps its history: whoever holds it next continues the branch of the last holder. An issue branch with no claim behind it still blocks, since it may belong to a tool that knows no claim ref.

Checked: on a local bare repository and on GitHub, concurrent creates and concurrent updates of one ref each had exactly one winner. Gitea and GitLab were not tried. When a forge refuses the ref, the claim falls back to labels and says so, because the label rule is what exists today.

## Best-option checks

Each new behaviour was compared with doing nothing and at least one other way. Criteria: correct, no double work, simple, cheap.

| Behaviour | Do nothing | Other option | Chosen, and why |
|-----------|------------|--------------|-----------------|
| Perpetual initiative re-plans | A finished one stays `active` with nothing to do, and an agent must remember the prose | A scheduled job creates a new initiative each time: new ids, lost history | **A `perpetual` field.** When every milestone is terminal, forge sync asks for a re-plan; the initiative never becomes `done` |
| Milestone `in-flight` to `pending` | A released milestone stays taken forever | Delete the entry and re-create it: loses its issues and design link | **Edge back to `pending`,** written by release and by orphan repair |
| Issue `in-flight` to `ready` on a lost worker | The entry holds a slot forever | Mark it `blocked` for a person: safe, but every crash needs a person | **Edge to `ready`, keeping branch, PR and phase,** so the next worker continues |
| Orphan signal | None | A timer per worker: a second heartbeat to keep alive. The session's heartbeat: it stays fresh when only the worker died | **Latest of the stamp, the issue's worktree and its pull request,** quiet for 2 hours. Ten minutes are enough when the session's process is gone, since a subagent does not outlive it. All of it exists already |
| Stale pull request adopted | Hygiene closes it, and the work is redone | Leave it open: it fills the open-PR cap | **Adopt when its issue is still queued** and nobody holds the claim any more, or, without a claim ref, after 72 hours of silence, so a weekend passes first; close only when it is not queued, and never when it waits on a person |
| Superseded pull request closed | It stays open and is reviewed again | Close at once from sync: a wrong match closes live work | **Report first, close through the hygiene pass** that already has the guards, and only after a day without activity: a pull request someone still pushes to carries something the merged one did not |
| Claim expiry with a grace | 24 hours from last activity, with no owner: a crash blocks the issue for a day | Expire at once: a paused campaign loses its work | **Lease, then grace** |
| Claim order | Labels: both lanes can win | Lowest comment id wins: correct, but adds a comment and several API calls to every claim | **Create-only git ref:** one push, ordered by the server |
| Crashed session resumed | A new session starts phases again | Replay the transcript: large and host-bound | **Resume from the entry's phase, branch and PR,** which are durable |
| Transition command | Agents write `jq` by hand | Refuse all direct writes: breaks every installed playbook at once | **Command plus guard.** The guard covers a write that skips the command |

Dropped from the first draft:

- **Queue status `pending` and `deferred`.** `blocked` with a note already means both, and the ledger already holds deferrals.
- **A stored state for pull request, claim and session.** See § Decision 1.
- **A paused initiative that finishes by itself.** Its milestones close, but it stays paused: the owner was asked whether to resume it, and may want other work in it.
- **An edge from `merged` or `closed` back to `ready`.** A reopened issue is reported instead. A silent restart would redo finished work, and the reason for a reopen is usually in a comment a person wrote.

## Decisions this record changes

| Earlier decision | Now |
|------------------|-----|
| ADR-053 kept `QUEUE_TRANSITIONS` as documentation of the e2e suite | It is derived from the lifecycle and enforced at write |
| ADR-057 accepted that two clones on two hosts can take the same work | The claim ref closes it, on a forge that accepts the ref |
| ADR-085 left milestones without a lane owner | A milestone claim wins the refs of every issue nobody else holds in one write; an issue held elsewhere is dropped from the milestone and named |
| `forge-sync` ignored a reopened issue | It stays terminal and is reported |

## Alternatives Considered

- **A state-machine library.** Rejected. The need is a table and a lookup, and the plugin ships no runtime dependency.
- **A database or a lock service.** Rejected. Hosts share only the forge, and a service would have to be run by every user.
- **Refuse every write that breaks an invariant, liveness included.** Rejected, see § Invariants.

## Consequences

- An agent that skips a step, for example `blocked` straight to `in-flight`, is now refused and told to write `ready` first.
- An initiative without `perpetual` now becomes `done` with its last milestone. One that relied on the earlier prose needs the field, set with `initiative-design.ts --apply --activate --perpetual`.
- A crash costs at most the lease, not a day and not a person.
- Claims need push rights on `refs/blackhole/*`. A token without them runs with labels only, as before.
- Every claim adds one small ref to the remote. Release leaves a "free" commit rather than deleting the ref, so a late renewal from the old holder is still refused.
