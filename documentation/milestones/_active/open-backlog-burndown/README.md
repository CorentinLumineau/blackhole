---
type: plan
summary: "Open-backlog-burndown initiative: 13 topic milestones, one PR each, closing 17 open issues; the owner's native long-lived initiatives (#2172, #2173, #2174) are the headline topic"
status: current
review_trigger: "on milestone completion"
created: 2026-12-11
last_updated: 2026-12-11
related:
  - documentation/milestones/_active/open-backlog-burndown/discovery.md
  - documentation/decisions/ADR-004-adaptive-phase-routing.md
  - documentation/audits/mercure-parity-matrix.md
---

# Initiative: open backlog burn-down

Ship the open, unclaimed backlog as 13 topic milestones, one PR each, each closing one or more
issues. The headline topic is the owner's direction of 2026-12-11: blackhole runs long-lived
initiatives natively (#2172 data model, #2173 design step, #2174 budgets and pilot). Source: the
open issues of CorentinLumineau/blackhole on 2026-12-11, filtered by claim.

## Scope rule

In scope: open, unclaimed issues. Claimed means an `in-progress:*` label, an open PR that links the
issue, an assignee, `needs-owner`, or an owner deferral in `campaign_scope`.

Out of scope (13 of 30): #2083 #2113 #2114 #2122 #2134 #2135 #2158 #2170 #2144 (held by another
lane), #2168 (owner digest), #1244 (owner-deferred), #1888 (the fix lives in the monorepo's
`merge-pr.sh`), #2118 (cross-repo, Pareto 15 is under the 30 floor).

## Milestones

Each milestone is one PR. `Base` is the branch it is cut from and merges into.

| # | Name | Value | Status | Deployable | Resolves | Base |
|---|------|-------|--------|------------|----------|------|
| M1 | Peer-safe claims and stable adopted entries | 9% | pending | Yes | #2112, #2142 (part of #2137) | main |
| M2 | Design-track critics run in `decide` | 8% | pending | Yes | #2138 | main |
| M3 | Consumer release contract (ADR-063 slice 6) | 8% | pending | Yes | #2024, #1535 | main |
| M4 | Adoption protocol prose | 5% | pending | Yes | #2157 (part of #2137) | main |
| M5 | Worktree hygiene | 6% | pending | Yes | #2109 | main |
| M6 | Campaign state flow: decide to origin, fix-round from own review | 8% | pending | Yes | #2165, #2117, #2090 | main |
| M7 | `initiatives` in `queue.json`: schema, write guard, ADR-004 amendment | 10% | pending | Yes | part of #2172 | main |
| M8 | `wave-plan` plans a milestone as one unit; status reports it | 10% | pending | Yes | #2172 | M7 |
| M9 | Initiative design step: topic clustering | 9% | pending | Yes | part of #2173 | M8 |
| M10 | Just-in-time claim, re-clustering, plan reuse | 9% | pending | Yes | #2173 | M9 |
| M11 | Pilot comparison reader and runbook | 4% | pending | Yes | part of #2174 | M8 |
| M12 | Gitea and GitLab `issueComments` | 4% | pending | Yes | #2124 | main, after PR #2111 merges |
| M13 | Status page owner items and security redaction; close #2137 | 10% | pending | Yes | #2139, #2132 | main, after PRs #2110, #2128, #2131, #2163 merge |

Value is an estimate from the issues' own Pareto lines and owner priority labels, not a measurement.

## Sizing

A milestone stays inside `PR_SIZING_BUDGETS` (`scripts/lib/pr-sizing.ts`): at most 12 files, 600
changed lines, 5 issues, 12 criteria and 3 domains. A topic with more work than that becomes
several milestones, which is why #2172 and #2173 are two each. A `plan` stage that measures over
budget splits the milestone or returns `failed`; it never grows the PR.

## Dependency graph and merge order

```
M1..M6  (independent, from main)
M7 -> M8 -> M9 -> M10        stacked on the parent branch (real code dependency)
M8 -> M11                    stacked on M8
M12, M13                     independent of the others; wait for other agents' PRs
```

`execConfig.mergeOrder`: M1, M2, M3, M4, M5, M6, M7, M8, M9, M10, M11, M12, M13. After a parent
squash-merges, rebase each direct child with `git rebase --onto origin/main <parent branch>
<child branch>` and push with `--force-with-lease`. Keep the parent branch until every child is
rebased (`pr-stacking.md` in the mercure x-initiative skill).

## Execution model (a deliberate departure from stock `--pr-per-milestone`)

- Milestone branches are `initiative/open-backlog-burndown-m{N}`, cut from `main` (or from the
  parent branch for M8 to M11). A branch holds the fix, its tests and its docs, nothing else.
- All initiative bookkeeping lives on the tracking branch `initiative/open-backlog-burndown`, in
  the worktree `/Users/morphism/Documents/git/worktrees/blackhole/open-backlog-burndown`: the
  milestone plans, `outcomes.md`, the checkpoint JSON, the registry and the doc INDEX. It is
  merged once, at archive. Stock mode puts those tracked files in every PR branch, so every PR
  after the first would conflict on them.
- Resume from the tracking worktree: `/x-initiative continue` reads the registry from the
  checkout it runs in, and `main` does not carry this initiative until archive.
- Claim: a milestone labels its issues `in-progress:initiative` when its plan starts and removes
  the label when its PR opens. An issue another lane took in the meantime is dropped from the
  milestone and the drop is logged in `outcomes.md`.
- M12 and M13 check that the PRs they wait for are merged; if not, the loop halts at that
  milestone with no side effects.

## Long-lived intake

The initiative stays open after M13. A new open issue that matches a topic joins that topic's next
milestone through `/x-initiative continue` and an edit of the milestone's issue list; blackhole
will do this itself once #2172 and #2173 land.

## Current focus

M1.
