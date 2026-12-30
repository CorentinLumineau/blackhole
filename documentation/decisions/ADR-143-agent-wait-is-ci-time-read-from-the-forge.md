---
type: adr
summary: "agent_wait_ms is the wall-clock time a merged pull request had CI runs queued or running, computed from the forge's run records by the forge sync; local build and test time and worker reports are rejected as sources, and a PR with no reading is null, never 0"
status: accepted
review_trigger: "on a change to schemas/agent-wait.json, a second source for the number, a forge reader for Gitea or GitLab, or local test time becoming the main wait of a campaign"
created: 2026-12-23
last_updated: 2026-12-29
related:
  - documentation/decisions/ADR-003-synthesizer-removal.md
  - documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md
  - documentation/decisions/ADR-140-computed-parallelism.md
---

# ADR-143: Agent wait is the CI time of a pull request, read from the forge

## Status

accepted. Decided by the campaign under `autonomy.mode: full`, not by the owner. The design verdict was `blocked` on dominance alone: the author and two blind critics chose this source, with margins of 22, 36 and 36 %, and the rule asks each for more than 30 %.

## Context

No record says how long a campaign waits. Issue #2831 asks for `agent_wait_ms` per issue and pull request, with a published schema and a line in the report; a later issue files a finding when its rolling median rises. A number that is compared over weeks must be produced the same way every time and must not depend on a worker remembering to write it.

What exists today: the forge keeps the run records of every head CI ran on. Worker transcripts carry timestamps per turn. `.blackhole/hook-events/` is historical, and nothing writes or reads it.

## Decision

1. **The number.** For a merged pull request, `agent_wait_ms` is the length of the union of the intervals of its CI runs. An interval starts when the run was created, so time queued for a runner counts, and ends at its last update once it is completed. For a re-run attempt it starts when that attempt started. Overlapping runs count once. A replaced head counts for the time its runs were queued or running.
2. **The runs counted.** GitHub Actions runs of the head branch for the `push` and `pull_request` events, created between the pull request's creation and its merge. An attempt that started after the merge is left out, and so is a run whose name matches `merge_ready.ignored_checks`. Every other workflow counts, gating or not, so a new slow workflow raises the number. A cancelled run counts for the time it was queued or running; a skipped run ends about when it is created and adds next to nothing.
3. **The writer.** The forge sync, which already runs at every turn, adds a reading for each merged pull request of the campaign that has none. It reads at most 10 per turn. A failed read writes nothing, ends the reading of that turn and never fails the sync. A pull request merged less than a day ago with a run still going gets no reading yet, so a later sync reads the finished run.
4. **The record.** `.blackhole/agent-wait.json`, shaped by `schemas/agent-wait.json`: one reading per issue and pull request, with the merge time, the source, the number of heads and either the number or the reason there is none.
5. **No reading is null, never 0.** Reasons: `no_ci_runs` (a repository without CI, or CI outside Actions), `forge_not_read` (Gitea and GitLab for now), `fork_head`, `truncated`, `unfinished_runs`.
6. **The source is named in each reading** (`github-actions-runs`). A comparison over time uses readings of one source only, so adding a source later does not look like a regression.
7. **The regression rule.** The loop compares the median of the last 7 days with the 7 days before and files one P1 issue when it is more than 25 % higher; `agent_wait` in `config.json` changes both numbers *(amended 2026-12-29 — see § Post-acceptance amendments: both parameters are now fixed constants, and `agent_wait` is retired from `config.json`)*. Each window needs five pull requests with a number, or nothing is compared. One rise stays visible for two windows, so no second issue is filed while one is open or within two windows of the last one. A second, separate rise in that time is therefore not filed.

A machine needs nothing installed: no wrapper and no hook is involved.

## What the number does not count

- Builds and tests a worker runs on its own machine.
- The time between CI finishing and the campaign noticing it.
- Waiting for a review, an owner decision, a claim or a worker slot.
- Attempts of a run before its latest one. When a run is started again after the merge and before the sync reads it, all of its time is missing.
- Checks that are not Actions runs, such as an external CI or a deploy preview reported as a commit status.
- Whether anything was blocked: a campaign runs other work while CI runs.

The name is wider than the measure. It is kept because the issue and the later regression rule use it, and the schema description says "CI wait".

## Agreement with the CI queue count of ADR-140

ADR-140 lowers the worker count when jobs queue beyond the idle runners. The interval here starts at run creation, so the same queue lengthens it. The two are not the same unit: ADR-140 counts jobs at one instant, this measures the time of the runs of one pull request.

## Alternatives

| Source | Why not |
|---|---|
| Local build and test time, measured by a `PostToolUse` hook | ADR-065 bars denying hooks only, so a logging hook is allowed, but it exists per harness and per machine, sees a background command end at once, and has to guess which command is a test |
| The same, measured by a wrapper script | Counts only the commands an agent remembers to wrap |
| The worker reports its own wait | Depends on memory and on the worker's estimate (ADR-003) |
| Tool-call durations from the worker transcripts that the worker context report already reads | A pure function of existing data, and the best second source. Deferred: one harness only, transcripts stay on one machine and are pruned, and classing a command as a build or test is a heuristic |

**The strongest case against this decision.** CI time often blocks no worker here, because the orchestrator polls and runs other units meanwhile. Local build and test time does hold a worker slot, can outlast the prompt cache, and on a repository without CI is the only wait there is. A CI number can stay flat while workers slow down. It is still chosen because it is complete for every merged pull request without anyone's help, survives the machine that did the work, and can be recomputed for past work. If local time proves the larger wait, the transcript reading is added as a second source with its own `source` value.

## Consequences

- One forge read for most merged pull requests, up to five for one with very many runs. A failed read and a run still going are tried again.
- A Gitea or GitLab campaign records readings with no number, marked `forge_not_read` and never read again. Whoever adds a reader deletes the record, or those readings, to have them read.
- A deleted record is rebuilt for the pull requests the sync lists: the newest ones, merged since the campaign started and linked to an issue, as far back as the forge keeps runs.

## Post-acceptance amendments

### 2026-12-29 — Retire `agent_wait` config keys; fix regression thresholds as constants (#4048 Q6, #4066)

Per #4048 (Q6, `documentation/audits/analysis-over-engineering.md` finding #9), resolved on
2026-12-29 from recorded decisions and standing rules, and issue #4066, § 7's `agent_wait` config
block (`agent_wait.regression_pct` and `agent_wait.window_days`) is retired:

- **Fixed constants**: `scripts/lib/agent-wait-regression.ts` evaluates regressions directly against
  `DEFAULT_RULE` (`regression_pct: 25`, `window_days: 7`) without reading `config.agent_wait`.
- **Retired keys**: `agent_wait`, `agent_wait.regression_pct`, and `agent_wait.window_days` are
  registered in `src/references/retired-config-keys.json` (with defaults `25` and `7`) so existing
  configs load without error, `scripts/config-migrate.ts` removes them cleanly, and `doctor`
  `D-CONFIG-03` flags leftovers.
- **Kept unchanged**: § 1–6 (forge-read `agent_wait_ms`, `.blackhole/agent-wait.json`,
  `schemas/agent-wait.json`, null-never-0 semantics, single-source comparison) and the 25 % / 7-day /
  5-PR / 2-window regression rule itself.
