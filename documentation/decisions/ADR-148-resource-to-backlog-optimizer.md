---
type: adr
summary: "optimizer.enabled (off by default) narrows the input of the existing wave planner: lots sized to the CI queue inside the declared batch bounds, host memory, load and swap as a ceiling, units with unknown paths never beside other code-writing ones; the plan explains itself, proposes leftover lots to other allowed accounts and says when to plan again; a second planner, automatic tuning and dispatch to other accounts are rejected"
status: accepted
review_trigger: "on a change to planWave's input, decideScale's terms, the orchestrator_session batch bounds, or a request to start work on another account or host from one session"
created: 2026-12-24
last_updated: 2026-12-24
related:
  - documentation/decisions/ADR-140-computed-parallelism.md
  - documentation/decisions/ADR-145-orchestrator-session-granularity.md
  - documentation/decisions/ADR-146-async-ci-mode.md
  - documentation/decisions/ADR-147-campaign-profiles-and-data-boundary.md
---

# ADR-148: The optimizer narrows the wave planner

## Status

accepted. Decided under `autonomy.mode: full` for issue #3153.

## Context

`planWave` orders the backlog, `decideScale` counts the workers and each gate has a verdict. Four things were left to the
orchestrator's judgment: how large a lot should be while CI is busy, whether two units with unknown paths may run together,
who takes the work an account has no budget left for, and why a plan looks the way it does. The issue asks for one plan
from budgets, compute, CI and backlog that respects every guard, never overlaps and explains itself.

## Decision

1. **Narrow the input, keep the planner.** `tightenWave` changes only the lot size, the ceiling and one flag. `plan` and `check`
   share it, so the spawn gate judges a proposal against the plan it was made from. Fixtures prove that each plan passes
   the gate and never has more room than without the optimizer.
2. **Lot size follows the CI queue** between `batch_min_issues` and `batch_max_issues`, only where the owner declared `batch`. An unread
   queue keeps today's size. A started lot takes no issue from outside its plan, and its issues do not split into two running lots.
3. **Unknown paths are an overlap.** New or continuing work that writes code starts beside other such work, a running lot or an
   issue another session claimed, only when the paths of both are known. A step on an open pull request is exempt, as in the
   planner's overlap rule: its code is written already, and holding a fix round or a rebase only keeps the pull request open longer.
4. **Other accounts get a proposal.** What this session leaves is planned again with its own units running, over the accounts the
   boundary lists, first the one whose budget resets first. Only that account's session claims and starts it.
5. **The plan carries its reasons**, and `check` logs them with the wave.
6. **Off by default, set by no profile.** The JSON of a plan without the key is unchanged.

## Alternatives Considered

| Option | Why not |
|---|---|
| A planner of its own (solver or scoring over all resources) | Two planners would disagree about holds and gates, and `check` could judge only one of them. The measured gains lie in lot size and unused budget, which the existing order already serves |
| Start work on another account or host | It needs that account's credentials in this session, and it skips that session's own gates and claims |
| Tune the bounds from the metrics | A few merges a day are too few to tell a better bound from a quiet week. The metrics are there for the owner |
| On by default | The lot size and the unknown-paths hold change what existing campaigns do |

## Consequences

- Under `batch` with an idle CI the lots shrink to `batch_min_issues`, so the same worker room can hold more units and pull requests than without the optimizer.
- A backlog without `touch_paths` implements one unit at a time per repository while the optimizer is on. Planning still runs in parallel.
- Another account's room is as fresh as its last reading in this campaign's `usage-history.jsonl`, at most 3 hours old.
- One plan covers one host. Each host plans for itself, and the claims keep them apart.

Playbook: `optimizer.md`.
