---
type: adr
summary: "The worker count is computed every wave between a floor and a cap from tokens, host, CI queue, open pull requests and ready work, and the limiting term is recorded; repos share slots by weighted round robin, accounts by tokens left per hour to the reset, hosts only through forge claims; a central scheduler and a fixed count are rejected"
status: accepted
review_trigger: "on a new scaling term, a change to the scaling config block or schemas/scaling.json, or a host where available memory does not predict headroom"
created: 2026-12-22
last_updated: 2026-12-29
related:
  - documentation/decisions/ADR-051-stacking-only-overlap-strategy.md
  - documentation/decisions/ADR-085-initiatives-in-queue-state.md
  - documentation/decisions/ADR-137-usage-history-rows-keyed-by-account.md
  - documentation/decisions/ADR-139-one-declared-lifecycle.md
---

# ADR-140: Parallelism is computed every wave

## Status

accepted. Decided under `autonomy.mode: full`. The changes land in several pull requests after ADR-139, because more workers without a claim lock means more double work.

## Context

`parallel_max` is a fixed number, 4 by default. Every gate can lower it and none can raise it, so a campaign with free tokens, a quiet host and 40 ready issues still runs four workers. The code was audited per direction on 2026-12-22. Line numbers are from commit `425391fdf`.

| Direction | Already true | Missing |
|-----------|--------------|---------|
| Inside one initiative | Drain first, then continuing, then new work (`scripts/lib/pareto-order.ts:366`). Units of one repo with overlapping `touch_paths` are held (`:372`). Dependent milestones wait | A new-work stop also stops continuing work: `NO-NEW-STARTS` returns 0 workers (`scripts/lib/usage-budget.ts:238`) and the planner takes the minimum (`pareto-order.ts:270`) |
| Across lanes on one repo | A foreign claim holds the entry (`pareto-order.ts:28`) | Two lanes can both win a claim. `idle` is computed and nothing reads it. The open-PR cap is not known to the planner |
| Across repos | One pool over several `--campaign-dir` (`scripts/wave-plan.ts:134`) | Candidates fill in flag order, so the first repo can take every slot |
| Across accounts | Usage history is keyed by account (`scripts/lib/usage-history.ts:34`). Catchup sizes workers from the gap under the line | Outside catchup the count never rises. No view across accounts. A provider without a usage reading has no rule |
| Across hosts | A label on the forge | No order between hosts, see ADR-139 |
| Auto-scale | Usage, pace, host and CI readers exist and are tested | They only lower. The planner ignores `incident_mode.parallel_max_override`. Live workers are not subtracted from the usage count. The limiting reason is not stored |

## Decision

### 1. One function decides the count

`decideScale` in `scripts/lib/scale.ts` is pure: readings in, a decision out. The planner calls it once per wave and nothing else computes a slot count.

Each term gives a limit on the **total** number of workers. The target is the smallest limit, kept between floor and cap. New slots are the target less the live workers.

| Term | Limit |
|------|-------|
| `cap` | `scaling.cap`, else `parallel_max`, else 4. Incident mode replaces it |
| `tokens` | Workers that fit the five-hour and weekly headroom until each reset |
| `pace`, `forge-api` | 1 on `THROTTLE` or `back-off` |
| `memory` | Live workers plus one per 1000 MB available above 2500 MB |
| `load` | Live workers plus one per idle core (cores less load) |
| `pressure` | Live workers when the kernel reports tasks stalled on memory for 10% of the last minute; no heavy step at 25% |
| `ci` | The existing reading: one worker less per job queued beyond the idle runners |
| `shared-slots` | Live workers plus the slots free in the pool the sessions of one account share on a host |
| `ready` | Live workers plus the units that can start. A new issue in a repo whose open-PR cap is full is not one of them |
| `ramp` | Previous target plus 2 |

Rules:

- **Down at once, up by 2 per wave.** A host needs time to show the cost of the last increase. The first wave starts from `parallel_max`.
- **The floor holds against soft pressure only:** memory, load, pressure, CI and the ramp. Tokens, pace, the forge budget and the cap win over it, and a usage or forge stop gives 0 new slots. While the resource gate defers, what the floor keeps running is light work: no heavy step starts.
- **The host and ramp terms need the `scaling` block.** Without it a campaign keeps the gates it had, and only the corrections of § Decisions this record changes apply.
- **An unread term never raises the count.** Without a usage or host reading the count stays at or below `parallel_max`, so a provider that reports no usage works as it does today.
- **`NO-NEW-STARTS` keeps continuing work running.** It stops new issues, which is what its name and the playbook say.

`memory` and `load` count from the live workers because the reading already includes what those workers use.

Kernel memory pressure is used instead of swap in use. Swap stays full for days after one spike on a healthy Linux host, so a rule on it would hold the count down for no reason. Where the kernel does not report pressure, as on macOS, the term is absent and `memory` decides.

### 2. Configuration

```json
{ "parallel_max": 4, "scaling": { "floor": 1, "cap": 12 } }
```

Without a `scaling` block, `parallel_max` is the cap and a campaign never runs more workers than before. An upgrade must not raise what a user spends without a decision by that user.

### 3. The six directions

| Direction | Rule | Measured by |
|-----------|------|-------------|
| Inside one initiative | Milestones without an open dependency run together when their paths are disjoint. Drain work goes first | A plan with two disjoint milestones holds units of both; with shared paths, one is held `overlap` |
| Inside one milestone | With a `scaling` block, slots nothing else can use go to parts of the milestone that nobody started and whose known paths touch nothing of the rest. A part keeps its own plan and pull request | Two members in different folders and one free slot give two units; with no free slot, unknown paths or no `scaling`, one unit. No other unit loses its slot |
| Across lanes on one repo | A unit is dispatched only on a won claim. When the best milestone is held by another lane, the next free one is planned. When only foreign work is left, the campaign waits and re-plans; it does not exit | Two planners on one queue never hold the same unit; work held by another lane gives `wait-foreign`, only parked work `parked`, nothing left `empty` |
| Across repos | Weighted round robin by startable units. Each repo with work gets one slot before any gets a second. With fewer slots than repos, the one served longest ago goes first | With slots at least equal to repos with work, none has zero; otherwise each is served within as many waves as there are repos |
| Across accounts | Each lane sizes itself from its own account: tokens left divided by the hours to the reset, so tokens about to expire give more workers | Of two accounts with equal remaining budget, the one with the nearer reset gets at least as many slots |
| Across hosts | No shared scheduler. Hosts meet only at the claim ref, and each reads its own memory and load | Two hosts claiming one issue: exactly one wins |
| Auto-scale | § 1 | Table tests per term, plus: pressure never raises the target, slack never raises it by more than 2 |

### 4. The decision is visible

Each accepted wave appends the decision to `pace-log.jsonl`: target, live, slots, every term with its reading, the limiting term and the direction (`up`, `down`, `hold`). The campaign status report shows lanes, slots per account and host, and the sentence "4 to 6: limited by memory (5.1 GB available)".

### 5. Contract for other tools

`schemas/scaling.json` describes the input and the decision, and `scripts/scale.ts` reads the input as JSON and prints the decision. A consumer that plans its own waves can call it without the campaign queue. `schema_version` changes when a field is removed or changes meaning; an added field does not change it.

## Best-option checks

| Question | Do nothing | Other option | Chosen, and why |
|----------|------------|--------------|-----------------|
| Who decides across hosts | Labels, which two hosts can both win | A coordinator process: one more service, and a single point of failure | **Claims only.** Each host is right about its own load, and the claim stops double work |
| How to split repos | First flag takes all | Fixed quota per repo: idle slots when one repo is empty | **Weighted round robin,** which gives unused slots to whoever has work |
| How fast to scale | Fixed count | Jump to the computed target: several workers start before the first shows its cost | **+2 per wave, down at once** |
| Host signal | Memory and load gates only, all or nothing | Swap in use: stays high after the cause is gone | **Memory, load and kernel pressure** |
| Which account goes first when work is scarce | First claim wins | Hold a lane back while another account has tokens expiring sooner: lanes would have to share usage readings and wait for each other, and a lane that stopped would block the rest | **First claim wins.** The account with expiring tokens already runs more workers, so it claims more |
| Workers in one milestone | One, whatever is free: a milestone with ten separate issues uses one slot | Always one worker per issue: loses the shared plan and review, and takes slots from other work | **Split only into free slots, only along separate paths** |
| Milestone lanes | No owner | Assign milestones to lanes in config: goes stale, idles a lane when its list is empty | **Claim the next free one** |
| Default for existing users | Stays at 4 | Turn it on for all: spends more without being asked | **Opt in with `scaling`** |

## Decisions this record changes

- `parallel_max` was the hard ceiling in run mode. It still is without a `scaling` block; with one, `scaling.cap` is.
- The planner's count was the minimum of four numbers inside `planWave`. It is now `decideScale`.
- Usage and `THROTTLE` gave a number of new workers. They now limit the total, so running workers count.
- `incident_mode.parallel_max_override` was shown and not applied by the planner. It now bounds the wave, and with several repos one of them in incident mode is enough.

## Alternatives Considered

- **A control loop with tuned gains.** Rejected. Waves are minutes apart and few, so gains could not be tuned, and nobody could read the reason for a decision.
- **Scaling the test slots only.** Rejected. Planning and review workers cost tokens and memory too.

## Consequences

- With `scaling.cap` 12, an idle 32 GB host and tokens left, a campaign moves from 4 to 12 workers in four waves.
- The memory allowance of 1000 MB per worker is an estimate, not a measurement. It is configurable as `scaling.mb_per_worker` *(amended 2026-12-29 — see § Post-acceptance amendments: `mb_per_worker` is now fixed at 1000 MB, and `scaling.mb_per_worker` is retired from `config.json`)*.
- More workers fill the open-PR cap sooner. New issues of that repo are then held as `open-pr-cap`, and other repos use the slots.
- Two accounts do not see each other's usage, and two hosts on one account each size themselves from the same reading. Together they can overshoot for one wave; the next reading corrects both.
- Whether two issues are separate is judged from paths named at ingest or in the plan. An issue that turns out to touch a shared file is caught by the overlap hold after planning, and by stacking once a pull request is open.

## Post-acceptance amendments

### 2026-12-29 — Retire `scaling.mb_per_worker`; fix memory allowance at 1000 MB (#4048 Q6, #4062)

Per #4048 (Q6, `documentation/audits/analysis-over-engineering.md` finding #9), resolved on
2026-12-29 from recorded decisions and standing rules, and issue #4062, `scaling.mb_per_worker` is
retired from `config.json`:

- **Fixed constant for campaigns**: `readScaling` ignores `scaling.mb_per_worker` when reading
  `config.json`, so campaign waves always compute memory headroom against `DEFAULT_MB_PER_WORKER`
  (`1000` MB per worker above `MEM_RESERVE_MB` = `2500` MB).
- **Retired key**: `scaling.mb_per_worker` is registered in `src/references/retired-config-keys.json`
  (with default `1000`) so existing configs load without error, `scripts/config-migrate.ts` removes
  it cleanly (preserving an empty `scaling: {}` block so auto-scaling opt-in is not turned off), and
  `doctor` `D-CONFIG-03` flags leftovers.
- **Kept unchanged**: `scaling.floor` and `scaling.cap` remain configurable under `scaling`, and
  `schemas/scaling.json` `schema_version: 1` (`scripts/scale.ts --input`) continues to honour
  `mb_per_worker` for backward compatibility with external callers.
