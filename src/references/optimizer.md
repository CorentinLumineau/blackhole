# Resource-to-backlog optimizer

Fits each wave to what is free now: token budget, host, CI queue and backlog (`optimizer.enabled`,
`scripts/lib/optimizer.ts`). Off by default, and no profile turns it on. Off, `wave-plan.ts` plans exactly as before.

It is not a second planner. `tightenWave` narrows the input of `planWave`, the same way for `wave-plan.ts plan` and `check`,
so every hold, cap and gate below still decides. A plan can only start less than the one without it. The independent
review, the security review, tests, green CI and the owner gates are the same with every plan and every profile.

## What it changes

| Input | Read from | Effect |
|-------|-----------|--------|
| CI queue | `--ci-capacity` in the usage verdict (`ci_capacity`), and own pull requests in `awaiting-ci` (`pipeline.ci_mode: async`); the deeper one counts | Under `granularity: batch`, a lot holds `batch_min_issues` while CI is idle and one issue more per waiting job or pull request, up to `batch_max_issues`: a deeper queue gives larger lots and fewer pushes. Not read ⇒ `batch_max_issues`, as without the optimizer. `single` and `initiative` keep their lots |
| Memory and load | `host` in the resource verdict | Limit the workers also without a `scaling` block, live ones included, never below one |
| Swap | `swap_used_pct` in the resource verdict (Linux) | From 90% used and with less than 5000 MB available, no worker is added. Not read ⇒ no effect |
| Paths of a unit | `touch_paths` | A step that writes code whose paths are unknown, broad or the config default never runs beside another one of its repository. The later one is held `unknown-paths` |
| Started lots | `group_id` | A started lot keeps the members it was planned with, whatever the lot size is now |
| Tokens, pace, forge API | the gates, unchanged | As in `orchestrator-runtime.md` |

## Reading the plan

`plan` prints an `optimizer` block (also in `wave-plan.json` with `--write`), and `check` stores the one of the accepted wave in
`pace-log.jsonl`:

| Field | Meaning |
|-------|---------|
| `session` | The account and host this plan is for |
| `lots[]` | What starts now, in order: `id`, `members`, `step` and `why` |
| `parallelism` | How many run and start, and the one limit that decided it |
| `lot_size`, `ci` | The issues a lot may hold and the queue reading behind it |
| `waiting` | Units that wait, counted per hold reason |
| `other_accounts[]` | Per other label in `boundary.ai_accounts`: its weekly reading, the workers it has room for and the `lots` it could take, the account whose budget resets first in front |
| `recompute` | The first moment an input changes by itself: a gate opens or a budget resets |

Say the plan in the turn report with its `why` lines; do not paste the JSON.

**Other accounts.** `other_accounts` is a proposal. This session starts only its own `lots`. The other account's session runs its
own gates, plans for itself and claims before it starts, so nothing is handed over by hand and nothing runs twice. Accounts
come from the boundary alone, so a plan never names one of the other domain. A reading older than 3 hours, a window that has
reset since, or no reading means no known room, so no lots. The host, the CI queue, the forge API and `parallel_max` limit all
accounts together.

**When to plan again.** Every turn plans again. When a turn arms a wake, take the earlier of its own time and `recompute.at`,
so a budget that resets is used from then on.

## Metrics

```bash
bun run scripts/optimizer-metrics.ts [--campaign-dir <dir>]... [--days <n>] [--json]
```

Read-only and offline, for the last 7 days unless `--days` says otherwise. It works with the optimizer off too, so take a reading before turning it on.

| Figure | Definition | Source |
|--------|------------|--------|
| Backlog clearance | Issues merged per day, and the days the open ones take at that rate | `decisions.jsonl`, `queue.json` |
| Budget left unused | Points under the weekly target at the last reading of each window that ended | `usage-history.jsonl` |
| CI wait | Median time a merged pull request had CI queued or running, and how many wait now | `agent-wait.json`, `ci_watch` |
| Rework | Share of merged pull requests that needed a fix round | `queue.json` |

A figure nothing was read for prints `no reading`, never 0. Campaigns of two domains are refused (`profiles.md` § Boundary).
