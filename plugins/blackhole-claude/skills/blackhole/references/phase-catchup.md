# Phase — Catchup

Binding playbook for the `catchup` mode (`SKILL.md` § Modes): spend the unused share of the weekly quota
up to two linear lines, leaving the owner a reserve, by running the normal campaign gated by
`usage-budget.ts --floor`. The decision and the
floor math are `documentation/decisions/ADR-054-catchup-mode-quota-pacing.md` (C1-C3); this file
owns the steps. It composes with the five phase playbooks and replaces none of them. A catchup is
a `run`: it takes the same launch gate (`launch-gate.md`, catchup form) and drains with `stop`
(`phase-stop.md`).

## When to use

The owner (or a scheduled task) wants the unused share of this week's allowance spent on backlog
work. Use `run` instead when no quota target matters.

Set `catchup.lane` per account before a second account runs on the same repo (the Pacing row reads
`lane unset` until then): dispatch claims each issue under that lane through
`orchestrator-dispatch.md` § Lane claim and release.

## Steps

1. **Target check, then run context.** First run the target check (`launch-gate.md` § Target
   check), which writes nothing: print the resolved repository and campaign directory, and ask
   Continue here / Stop when the session's stated target names another repository. Then resolve
   the run context (`run-context.md`), as for any `run`.
2. **Read usage.** On a Claude host whose rate-limit cache is missing or stale and that has a credentials file, first run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/usage-probe.ts --from-oauth` (`run-context.md` § Claude usage sources, item 4; exit `4` means refused, continue with the other sources). `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/usage.ts` prints one normalized reading. On a host with only an app
   usage tool (no statusline cache), write that tool's output to a file as is (the raw desktop `get_usage` payload is accepted) and pass it to `usage` and
   `pace-floor` as `--usage <file>`, and to the gate as `--usage-file <file>` (`pace-gate.ts` and `usage-budget.ts` each take it; a valid reading is also appended to `usage-history.jsonl`, deduped by `observed_at`, except for read-only callers such as `campaign-status.ts`) (the gate's own
   `--usage` takes inline JSON). On Antigravity, `usage.ts` runs `agy -p /usage --output-format json`
   (`AGY_BIN` overrides the binary path); in ACP / T3 Code sessions where `agy` is absent from `PATH`,
   `agy-usage.ts` fails closed with an explicit not-found reason — supply `--usage <file>` / `--usage-file <file>`
   from an external probe or run from a host where `agy` is installed.
3. **Compute the lines.** `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pace-floor.ts [--usage <file>] [--weekly-target <pct>] [--five-hour-target <pct>]` prints
   `status`, `floor_pct` (the weekly line now), `elapsed_h`, `target_pct`, `shortfall_pct` and, only when the reading has
   a `five_hour` window, `five_hour_line_pct` and `five_hour_gap_pct`. `unreadable` or `no-weekly` means log the
   reason and exit. The weekly line is `elapsed_h / 168 x catchup.weekly_target_pct` (default 90) and the 5-hour line
   `minutes since the window start / 300 x catchup.five_hour_target_pct` (default 80); `usage_budget.weekly.target_at_reset`
   plays no part, and nothing from a previous invocation is reused. The flags override a target for this invocation
   only; the line keeps rising with the clock. A `floor_pct` of 0 (the instant the week starts) is valid: the gate waits.
4. **Gate.** `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/usage-budget.ts --floor <pct> [--parallel-max <n>] [--pinned-floor] [--weekly-target <pct>] [--five-hour-target <pct>] [--no-spawn-at <pct>] [--stop-workers-at <pct>] [--usage-file <file>]`
   is the catchup's pace check. By default `--parallel-max` is omitted so `usage-budget.ts --floor` autoscales `workers` from the smaller gap under the weekly and 5-hour lines without clamping to `config.json` `parallel_max` (pass `--parallel-max <n>` only as a per-invocation owner cap). `--pinned-floor` marks a `--floor` the owner set (it never rises, so reaching it is
   `STOP-CAMPAIGN`); a computed line is passed without it, so reaching it is `PACE-WAIT`. With no five_hour window in the reading the weekly line alone decides (a plan without a
   5-hour limit needs no flag). The sibling `pace-gate.ts` runs beside it in every spawn round as
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pace-gate.ts --catchup [--usage-file <file>]`. The gate skips the per-day and per-session compartments, which the lines replace, and the `stop_pct` window stop still applies.
   When the gate is handed a `--usage-file`, pass the same file to `pace-gate.ts`, so both read this account's reading and not a cache another account may have written.
   `--floor` is for this invocation only, forces the gate on and never writes `config.json`:

   | Verdict | Do |
   |---------|----|
   | `GO` | Start up to `workers` chains: autoscaled from the smaller gap under the lines by default (resource, gh-budget, CI-capacity, and cross-session slot gates remain the cuts; `--parallel-max <n>` caps when explicitly set). Re-read usage and re-run the gate before every spawn round |
   | `PACE-WAIT` | At a line: spawn nothing, let in-flight workers finish, hold keep-awake and arm a wake for `wake_at` (the earliest moment one chain fits every gap again: a line has risen, or the 5-hour window reset; a `NO-SPAWN` 5h cap arrives here with `wake_at` at that reset). On wake re-check and continue (`phase-stop.md` § Usage stop) |
   | `STOP-CAMPAIGN` | The weekly line cannot get ahead of the usage before the weekly reset, or usage reached an owner-pinned `--floor`: log it and exit; no wake |
   | `SKIP` | Usage unreadable, or no weekly window or plan limits (fail-closed): log the reason and exit |
   | `STOP-WORKERS` | The 5h stop cap of the `catchup` block: log the reason; the wake follows the 5-hour window (a `NO-SPAWN` cap never reaches this step: the gate returns it as `PACE-WAIT`) |

   No ready work is its own skip reason, but only after a fresh look: run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/forge-sync.ts` and recompute the ready set first (it releases a blocked entry whose owner decision was posted or whose blocker landed, `forge-sync.md` § 5), then log and exit only when the set is still empty and the plan's `rest` is not `wait-foreign`, `wait-ci` or `wait-time` (`queue-dag.md` § Steps 4-5: another lane may still release work, CI still has to answer, or a set time has to pass, so arm the wake that table gives instead). Log what remains blocked with its wait reason (`waitReason`) and the count of pending owner decisions. The run ends only on `stop`, the weekly reset or an empty ready set no other lane can refill.
5. **Launch gate.** Run `launch-gate.md` in its catchup form: the rows (`launch-gate.md` § Questions counts them) with the catchup Pacing row, the
   preset pre-filled, every value adjustable for this invocation through the summary flags. An
   `--unattended` invocation passes `--unattended` to the summary, which makes it print-only.
6. **Run the normal campaign** with the floor pinned in the orchestrator's spawn text, so every
   spawn round runs `usage-budget.ts --floor <pct> [--parallel-max <n>] [--pinned-floor] [--weekly-target <pct>] [--five-hour-target <pct>] [--no-spawn-at <pct>] [--stop-workers-at <pct>] [--usage-file <file>]`
   in place of the plain call in `orchestrator-runtime.md` § Spawn step 1, and passes the usage verdict (carrying `floor_pct`) to `wave-plan.ts plan --catchup` / `check --catchup` so wave `slots` and `wave-receipt.json` follow `usage.workers` without a hand-passed `--parallel-max` (`run` mode is unchanged). Recompute the floor every round
   with `pace-floor.ts` (it grows with the clock) and pass it without `--pinned-floor`; add `--pinned-floor`
   only for a `--floor` the owner set, which stays pinned for this invocation and its wakes (along with any explicit `--parallel-max`), and is gone at the next one. A `SKIP` in a later round is a
   `STOP-CAMPAIGN`: drain, no wake (`phase-stop.md` § Usage stop).

## Stop

`stop` drains a catchup exactly like a run, in all three tiers (`phase-stop.md`).

## Scheduled task

The schedule is ADR-054's: weekdays about 18:00, 23:00 and 04:00, weekends every 5 hours. The task
lives outside the repo (a desktop scheduled task or a cloud routine). One prompt per account:

```text
Write the app's usage tool output to <usage-file>. Then run /blackhole catchup --unattended with
--usage-file <usage-file>. Owner questions are parked for /blackhole decide.
```

`--unattended` is for this invocation only: the launch summary runs as
`campaign-status.ts --summary --mode catchup --unattended …`, so the gate is print-only, every row
counts as accepted and the `--floor` gate decides (`launch-gate.md` § Print-only mode). Nothing is
stored, so an interactive `/blackhole catchup` the owner types still asks. The run holds
keep-awake while a worker is in flight or a wake is armed, and re-arms its own wake-ups
(`keep-awake.md`). Copy the task per account and set `catchup.lane` in that account's config.
A task written before the sleep-mode retirement still says "turn sleep mode on": replace it with
the prompt above (the old first sentence now fails with a line naming `--unattended`). A task that runs Blackhole on its own repository with a checkout's scripts sets `BLACKHOLE_PLUGIN_ROOT` to
the absolute path of that checkout in the environment that starts Claude Code, for every start and resume. The checkout is one
no worker writes to, never a review worktree or a branch of an outside author.

## Adopting another lane's PR

When the owner decides to adopt an open same-repo PR from another lane or bot (ADR-084):

1. **Record decision and adoption marker.** Record the owner decision with `campaign-record.ts decision`, then record the structured `adopted` marker (never hand-edit `queue.json`):
   ```bash
   gh pr view <P> --json number,state,headRefName,isCrossRepository > <tmp>
   bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-adoption.ts adopt --campaign-dir <abs>/.blackhole --issue <N> --pr <P> --head-ref <headRefName> --pr-file <tmp>
   ```
   `adopt` refuses cross-repo forks, closed/merged PRs, and live `another session:` holds, sets `adopted.stage: "plan"`, and clears lane / `open PR:` / `awaiting-plan` holds.
2. **Run the adoption stage loop.** Let the wave scheduler (`drainStep`) drive the entry ahead of any verdict step:
   - `drainStep` returns `plan` → spawn `router` at the `adoption` checkpoint (evidence: `gh pr diff <P> --name-only`) → record via `scripts/record-route.ts`.
   - If the route sets any park or thinking flag (`needs_split`, `needs_clarification`, `needs_design` (set, or design confidence below 70), `needs_brainstorm`, `needs_research`, `needs_investigation`, `needs_analysis`), park through `askOrPark()` (`awaiting-owner-on-return`) and spawn no planner. After the owner's answer, spawn `router` again at the `adoption` checkpoint with that answer as evidence: only the new route clears the flag, or raises the design confidence.
   - Otherwise spawn `planner` with `adoption: {pr, head_ref}` to write and stage the retroactive plan. On a non-ready return (`blocked` or `failed`), run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-adoption.ts attempt --campaign-dir <abs>/.blackhole --issue <N> --outcome blocked|failed`.
   - Advance to carry: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-adoption.ts advance --campaign-dir <abs>/.blackhole --issue <N> --to carry --manifest <abs manifest.json>`.
   - `drainStep` returns `promote-artifact` → spawn `implementer` (gate module 11 adopted-entry carry branch) to carry onto `origin/<head_ref>` with a fast-forward-only push.
   - Advance to done: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-adoption.ts advance --campaign-dir <abs>/.blackhole --issue <N> --to done --manifest <abs manifest.json> --diff-file <diff-file>`.
   - `drainStep` falls through to normal review (`route-artifacts.ts --phase pr` passes with `V-AUTO-03` unwaived).

### Live migration for the four parked PRs (`#2141`)

Orchestrator-owned, run once after Unit B merges (never by hand-editing `queue.json`). Run these two commands for each pair:

| Issue | PR | `headRefName` |
|---|---|---|
| `#2083` | `#2131` | `antigravity/issue-2083` |
| `#2133` | `#2108` | `stitch/milestone-pr-sizing-config-doctor-warn-jm0-c33a135f-a204-4dbb-8259-48c6ad41d7ad` |
| `#2134` | `#2110` | `stitch/fix-queue-scheduling-owner-gate-kaizen-jm1-3ac35c57-ed23-4d90-8b27-9020ef110ca3` |
| `#2135` | `#2111` | `stitch/enforce-ledger-reconciliation-gh-budget-gates-jm0-29ec2ca5-9ea0-4e33-8cc1-5c2c73a54880` |

```bash
gh pr view <P> --json number,state,headRefName,isCrossRepository > <tmp>
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-adoption.ts adopt --campaign-dir <abs>/.blackhole --issue <N> --pr <P> --head-ref <headRefName> --pr-file <tmp>
```
<!-- GENERATED by scripts/build.ts from src/references/phase-catchup.md — do not hand-edit -->
