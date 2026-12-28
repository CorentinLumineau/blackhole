# Claude Code-Native Orchestration (Pattern C)

Opt-in alternative to Multitask Mode (Pattern B, [multitask-mode.md](multitask-mode.md)) on
harnesses whose main chat can act as the orchestrator directly — collapsing the 3-hop clarify
round trip and removing the LLM-discipline wave-barrier stall class documented in
`multitask-mode.md` § Runbook (#151). Pattern B stays fully intact and is the required path on
harnesses lacking the capabilities below (Cursor/OpenCode).

In a Claude Project thread, run context selects Pattern P instead: this pattern's orchestration
with the thread's own decision cards, status checklist, PR events and routines
([project-thread-mode.md](project-thread-mode.md)).

## Capability matrix (core — harness-neutral)

Pattern C requires a harness to provide four capabilities. This core section names the
capabilities only — no harness-specific primitive names. The per-harness mapping lives in the
appendix below.

| Capability | What it provides |
|---|---|
| **C1** — Deterministic orchestration primitive | A fan-out mechanism with wave barriers and schema-validated worker returns, so a batch cannot silently skip its own completion check |
| **C2** — Background→foreground completion notifications | The foreground session is notified when a background-safe phase batch finishes, without polling |
| **C3** — Foreground user-question channel | A native mechanism for the orchestrator to ask the user a question and block on the answer, in the main chat, without a coordinator relay |
| **C4** — Per-agent isolation | Each spawned worker runs in its own isolated context (e.g. a dedicated worktree), so parallel workers cannot clobber each other's state |

When a harness provides C1–C4, the main chat may act as the orchestrator directly: no
coordinator, no background orchestrator agent. When a harness lacks C1 specifically, fall back to
today's Agent-tool wave barrier (Pattern B mechanics) for fan-out — zero regression. C1 is
therefore an **appendix-level** mapping, not a core-mandatory dependency: harnesses without a
native fan-out primitive still get C2–C4 (or degrade further to full Pattern B) without a
documentation gap.

## Foreground state ownership (named constraint)

Whatever runs the background-safe fan-out phase — a native primitive batch or an Agent-tool
batch — may only produce fan-out and schema-validated worker returns. **All** `queue.json` and
`findings-ledger.json` mutations happen in the foreground orchestrator, never in the background
phase itself. The flow is: gate-first → fan-out → foreground-triage. This resolves the
adversarial-evaluation finding that background scripts have no filesystem access, and keeps a
single writer for campaign state regardless of which pattern is active.

## Bootstrap gate ownership

Pattern C has no coordinator, so nothing else can run the campaign's launch-time config gate. The
foreground orchestrator (main chat) therefore **owns the Campaign launch configuration gate** for
every `run`- or `catchup`-mode campaign start — including the lightweight
routine resume confirmation gate that fires when `.blackhole/config.json` already exists — and
must execute it **before** its first fan-out, never after workers are already in flight.

Its first step is resolving the run context (`run-context.md`), which decides whether Pattern C
applies at all on this run. `coordinator.md` § Bootstrap preflight is the SSOT for that gate's trigger conditions and its
step-by-step form; `launch-gate.md` owns the routine-resume body (summary, Accept / Adjust per
section, status-page probe, print-only mode). This document deliberately does not restate them:
one gate definition, read by whichever pattern is active (V-DRY-01).

The same ownership covers the campaign-start status page: once the gate is answered, and before
the first fan-out, the main chat publishes or refreshes it (`status-page.md` § Refresh
procedure), unless `status_page.enabled` is `false`.

By default (`decision-parking.md`) the main chat asks nothing in the foreground: every gate the
campaign raises goes through `askOrPark()` and is parked until the owner runs `/blackhole decide`.

## Two-tier gate topology

1. **Batched gate-first per wave.** Before fan-out, the foreground orchestrator collects every
   issue in the candidate wave needing `needs_clarification`, `needs_design`, or plan-approval and
   asks the user **once**, batched into a single interaction — not once per issue.
2. **Mid-wave blocked-return loop.** A worker that hits ambiguity mid-wave does not wait on the
   user — it returns `status: blocked` with a structured reason. That issue's chain skips its
   remaining stages for this wave; sibling chains continue uninterrupted. Once the user answers,
   the issue re-dispatches as a fresh chain in the next wave.

3. **Spawn-round gates.** Before each fan-out, run the same gates Pattern B runs
   (`orchestrator-runtime.md` § Background worker barrier, Spawn steps 1-3): `scripts/pace-gate.ts`,
   `scripts/usage-budget.ts`, `scripts/gh-budget.ts` (a `stop` spawns nothing) and, for test/build-bearing workers, `scripts/resource-gate.ts`. The
   fan-out is at most the smallest of their counts, and a usage stop drains and wakes per
   `phase-stop.md` § Usage stop. The one exemption is a wave run by the shipped `campaign-chains`
   workflow (§ Claude Code below): the script slices nothing (the Workflow runtime still queues `agent()` calls) and honours only the `defer` verdict of
   `resource-gate.ts`; the usage stop stays with the orchestrator.
   Then run `bun run scripts/wave-plan.ts check --proposal '<json|file>' --pace <json|file> --usage <json|file> [--lane <pinned>]` on the batch itself
   (V-WAVE-01): no fan-out without its receipt, refused on exit 1 per `orchestrator-runtime.md` § Spawn.

## Per-issue chain granularity

One orchestration unit is one issue chain — the steps `ROUTE_CHAINS` (`scripts/lib/wave-shape.ts`)
gives its route, never a fixed handle → plan → implement → review — not one unit per wave; the
receipt's `chain` for the unit is the chain to run. Between plan and implement, each chain runs
`bun run scripts/route-artifacts.ts --issue <N> --campaign-dir <abs repo-root>/.blackhole --phase dispatch`
(`V-AUTO-03`, unwaivable — no brief can waive or override it): any non-zero exit means the chain does not spawn the implementer; exit 1 = park or stage the missing artifacts (never continue), exit 2 = fix the invocation. Earliest-finish chains merge and unblock dependents without
waiting for wave stragglers, which is what per-issue granularity buys over wave-grained
scheduling.

In decide mode the planner returns before the route is recorded, so the orchestrator records it first
(`record-route.ts`) and only then runs the dispatch check; the planner skips that check.

## Per-harness mapping appendix

{{#claude}}
### Claude Code

| Capability | Claude Code mapping |
|---|---|
| C1 | The `Workflow` tool's deterministic fan-out (`parallel()` / `pipeline()`), per the escalation matrix in `mercure-agent-delegation.md` § Workflow vs. Agent — pin `agentType` and `model` on every `agent()` call, and never `effort`: the agent file sets it (see `model-routing.md` § Workflow-tool enforcement) |
| C2 | Background-agent completion/idle notifications |
| C3 | The `AskUserQuestion` tool, used in the foreground main chat |
| C4 | Dedicated per-issue git worktrees (`wt-<issue>`, or an Agent isolation worktree when `route.worker_isolation` is set: `phase-implement.md` § Blocked worktrees), per `blackhole-protocol.md` § Branch & Worktree Hygiene |

On Claude Code, the main chat runs the orchestrator directly (the user types `/blackhole:blackhole run`; `/goal` is an optional loop set after that) —
no coordinator, no background orchestrator agent. Fan-out for a wave's background-safe phases
uses the `Workflow` tool when available; if a specific fan-out does not meet the `Workflow` tool's
trigger conditions, fall back to the `Agent` tool with the same in-turn barrier discipline Pattern
B already documents.

The shipped `campaign-chains` workflow (`workflows/campaign-chains.js`, installed beside the agents)
is the fan-out for a wave. To load it, Read `workflows/campaign-chains.js`, then pass its text as `script`
and the wave as `args`. `scriptPath` is accepted only for a path the `Workflow` tool returned or this
session can already read, and the plugin cache is often outside the session's readable directories.
After one refused load, switch to the inline `script`; if the Read fails or that is refused too,
take the `Agent` fallback above. Never retry a refused `scriptPath`. The orchestrator hands the workflow one wave as
`computeWaves` cut it, with no re-sorting and no slicing, in two modes:

0. A wave with an initiative milestone unit is claimed between `wave-plan.ts plan` and `check`, serially, in the
   foreground, once per milestone: `bun run scripts/initiative-claim.ts --initiative <id> --milestone <M> --campaign-dir <abs repo-root>/.blackhole`
   (`phase-plan.md` § Initiative milestone claim). The workflow never claims, since the claim writes `queue.json`.
   - Propose the unit to `check` with a `peer-claim` row in `skips` for each of its members the output does
     not list as `claimed`, and for all of them on exit 1; the lowest member left is the lead. Skip no member this
     campaign claimed earlier (its entry names this `milestone_id`) that is dropped only for its own pull request or
     branch (`phase-plan.md` § Initiative milestone claim). The receipt then holds only what this campaign claimed. A claimed issue outside the unit stays claimed for a later wave.
   - A milestone can appear as several units (`queue-dag.md` § Steps 4-5). One claim covers them all; each has its own lead, plan and pull request.
   - After `check`, run `bun run scripts/record-group.ts --campaign-dir <abs repo-root>/.blackhole` once, and act
     on its `changed` list (`queue-dag.md` `group_id`).
   - In both modes pass only the lead in `args.issues[]`, with `milestone: {initiative, milestone, members}`,
     where `members` is the receipt unit's `members`, or the lead alone when it has none. One planner plans all
     members and one pull request closes them. Leave `route` out of `decide` unless every member has one
     recorded with the same flags, so the router judges the unit as a whole. A member with `group_demoted`
     is planned alone: pass it as an ordinary issue, with no `milestone`.
   - When the claim prints a `brief`, pass it unchanged as `brief` on every entry of that milestone, in both modes.
     A wave that claims nothing still passes it for each issue whose entry has an `initiative` (`phase-plan.md`
     § Initiative milestone claim has the read-only command).
   - Pass `design_approved: true` for an issue with an approved design whose receipt chain starts at `plan`
     (`orchestrator-dispatch.md` § Design Autonomy Dispatch): `decide` plans it from the design note.
   - The lead's outcome is the unit's: step 2 records its route on every member, and a park, an error or a
     design concept holds every member.
1. `decide` routes each issue, investigates it when the route asks, and re-routes it on that evidence. The new route
   then decides: an issue with a design flag gets its design, never an ordinary plan first, and every other issue that is
   not parked gets a plan, so an `implement` or `investigate` outcome carries a staged plan that passed
   `plan-gate.ts` when the route asks for it (`investigate` says that evidence was gathered in this run). A standard or group plan is
   critiqued by a fresh planner before it is returned, and revised at most once. A design issue runs a draft
   planner, two blind critics in parallel, a haiku `design-aggregate.ts` step and a promote planner only
   on a `ready` verdict; its `design-concept` outcome carries `design_verdict`. `design_verdict.status` is `ready` only when the
   promote returned `complete` (so `autonomy.design_autonomy` was on); `aggregate_status` is the script's raw
   verdict. A `blocked` status is recorded and parked by the orchestrator, citing `design_verdict.reasons`;
   a `ready` one follows `orchestrator-dispatch.md` § Design Autonomy Dispatch.
   It returns each issue's route flags as `outcomes[].route` and, beside it, `outcomes[].router`: the
   complete router return (`status`, `route`, `trigger`, `local_analyze`), present when the router ran.
2. The orchestrator itself records those routes, serially, one issue at a time, with
   `bun run scripts/record-route.ts --campaign-dir <abs repo-root>/.blackhole --issue <N> --route-file <path>`,
   writing `outcomes[N].router` to the file (never `route`, which `record-route.ts` refuses),
   because `queue.json` and `findings-ledger.json` have one writer (`blackhole-state.md` § Single-writer
   invariant) and the workflow writes neither. For each outcome with a `plan_critic`, whatever its `outcome`, it also writes that object to
   a file and runs `plan-critic.ts record` on it (`orchestrator-dispatch.md` § Plan Critic).
   For each outcome with a `planner` (the planner's whole return, `worker-schemas.md` § Planner; the revised one after a critic's
   revision), it writes that object to a file and, before `dispatch`:
   - on a non-empty `ruling_conflicts`, whatever the `outcome`, sets the issue to `status: blocked`, `notes: awaiting-ruling-recheck`
     and does not dispatch it (`worker-schemas.md` § Rulings ledger). `decide` returns such a finished plan as a `park` whose `reason` names the
     rulings, after the critic and the plan gate: when the owner answers `proceed`, stamp `planner.rulings_checked_at` in the queue write
     that records the answer and dispatch that plan without a new `decide`. Any other outcome stays held for its own failure after a `proceed`.
   - on an `implement` or `investigate` outcome, and on a plan the owner lets proceed, whose `planner.track` is `quick` or `standard`,
     posts the reformulation with the command of `phase-plan.md` § Reformulation posting, and holds the issue when that command
     refuses the file. `decide` returns such a plan without a reformulation as an `error`.
   - on an empty `ruling_conflicts` beside `rulings_checked_at`, stamps the watermark in the queue write that advances the phase.
3. `dispatch` checks the host memory floor, then per issue runs the dispatch gate, the claim, the
   implementer and the reviewer. Only a park flag skips the gate: a route whose investigate flag is
   still set after `decide` is gated like any other, since the gate refuses a missing investigation
   artifact. Any gate result other than the integer 0 parks the issue, or stages its concept when a
   design flag is set, and no implementer is spawned. The implementer and the reviewer run on `opus` when the
   route has `security_review_required: true`, and on `sonnet` otherwise: a low security confidence turns on the
   security review mode, not the premium model.

An `outcome` of `park`, `investigate` (from `decide`) or `design-concept` is the orchestrator's to record and park.
From `dispatch`, an `implement` outcome carries a pull request; one whose `review` is `null` or has `status: "error"` still needs its review.

An implementer that did not finish is a `park` with a `reason`, its whole return in `implementer` and, when it
opened one, its `pr_number`. Record its `new_findings` and `filed_issues` and link the open pull request to the
issue. Then, when `implementer.escalation_trigger` is set, follow `orchestrator-dispatch.md` § Escalation dispatch;
otherwise park the issue. The `reason` `implementer returned nothing` means the agent died, not that it reported a blocker.

A chain whose agent threw, whose router, investigator or planner returned nothing, or whose investigator or planner
returned a non-`complete` status, or whose router returned `error` or `partial`, comes back as `{issue, outcome: "error", reason}`, never absent; the orchestrator
treats it as a blocked issue. When the audit-modules or reviewer agent throws, the `error` outcome keeps
`pr_number` and `implementer`: the pull request is open and still needs its review.

Campaign roles spawn under the plugin namespace
(`blackhole:router`, `blackhole:investigator`, ...); the optional `agentPrefix` arg (default `blackhole:`)
overrides it. `decide` spawns one investigator per set `needs_research`, `needs_investigation` or
`needs_analysis` flag, one raised by the re-route included, and names its sub-mode in the prompt. An investigator that finds
its note from an earlier run still valid keeps it. An `implement` outcome also carries an optional `review`
field, the reviewer's whole return (`reviewer-schemas.md` § Reviewer) passed through unchanged, so it
can be written to a file as is for `scripts/review-aggregate.ts --reviewer-file`, and an `implementer`
field, the implementer's whole return (`implementer-schemas.md` § Implementer), so `decision_records`
and `evidence` are available for the V-FIX-01 cross-check.
{{/claude}}
{{#cursor}}
### Cursor (desktop, Cloud, CLI)

Detect session primitives — never bake-time "this harness cannot" claims (issue #691).

| Capability | Cursor mapping |
|---|---|
| C1 | `Task` with `run_in_background: true` + in-turn barrier (same mechanics as Pattern B; optional Pattern C-lite when C2+C3 also present — see `multitask-mode.md`) |
| C2 | Desktop/CLI: user-typed `/goal run blackhole until empty` when the slash command is visible; Cloud: `CreateGoal` **only when attached to the session schema**; else Pattern B coordinator + Subscriptions/Automations |
| C3 | Host-injected `AskQuestion` / ACP `cursor/ask_question` when present in the tool schema; else lettered inline options in chat + `status: blocked` + end turn (valid backend — not a failure mode) |
| C4 | Dedicated per-issue git worktrees (`wt-<issue>`, or an Agent isolation worktree when `route.worker_isolation` is set: `phase-implement.md` § Blocked worktrees), per `blackhole-protocol.md` § Branch & Worktree Hygiene |

**C3 gate model routing (Cursor only):** bootstrap/clarify/split/plan-approval spawns prefer models with the question picker (Composer / Claude / GPT) over Grok when configurable — see `model-routing.md`.

When C2+C3 are both detected, the main chat **may** orchestrate directly (Pattern C-lite) using `Task` fan-out; Pattern B (coordinator + background orchestrator) remains the fallback when either primitive is absent.
{{/cursor}}

### Unharnessed

Unharnessed gives the agent one tool: a
persistent Python REPL whose `bash()` function starts shell commands in the background and
delivers a notification when one ends after its cell. It has no subagent, question or workflow
tool. `run-context.ts` detects the host from `UNHARNESSED_KERNEL_OWNER_PID` /
`UNHARNESSED_CODING_AGENT_DIR` and supplies C1 and C2 itself (`host-adapter.ts`
`builtInTools`, recorded with source `derived`), so the bootstrap call is
`bun run scripts/run-context.ts --tools ''` and the route is Pattern C with questions in chat.

| Capability | Unharnessed mapping |
|---|---|
| C1 | One headless child session per worker: `bun run scripts/unharnessed-worker.ts --role <role> --cwd <worktree> --prompt-file <spawn prompt> --out <result file>`, started with `bash(…, timeout=None)` so it runs in the background. The script runs `unharnessed -p` in the worktree with the role's agent file (`agents/<role>.md`, frontmatter stripped) appended to the child's system prompt, `BLACKHOLE_PLUGIN_ROOT` exported, `--thinking` taken from the agent's `effort` unless `--thinking` is passed, and the child's final message written to `--out` |
| C2 | The `bash()` completion notification for each worker, plus the native goal loop (the `goal` skill, below) |
| C3 | Chat: lettered inline options, `status: blocked`, end turn (`clarify-gates.md` § C3 adapter). There is no picker |
| C4 | Dedicated per-issue git worktrees (`wt-<issue>`, or an Agent isolation worktree when `route.worker_isolation` is set: `phase-implement.md` § Blocked worktrees), per `blackhole-protocol.md` § Branch & Worktree Hygiene |

Rules that differ from the other harnesses:

- **Design-track critics.** A worker cannot spawn subagents, so the orchestrator runs the two blind critics as
  separate `unharnessed-worker.ts` children (`orchestrator-dispatch.md` § Caller-side Design Fan-out).
- **Entry.** The skill ships `disable-model-invocation: true`, so Unharnessed keeps it out of the
  model's skill list; the owner starts it with `/skill:blackhole run` (any mode works the same
  way, e.g. `/skill:blackhole status`). Before the first script call, set
  `os.environ["BLACKHOLE_PLUGIN_ROOT"]` to the skill directory (the folder holding this skill's
  `SKILL.md`); REPL environment changes reach every later `bash()` call and every worker.
- **Goal loop.** When the owner asks to run until the backlog is empty
  (`/skill:blackhole run until empty`), create the goal with the `goal` skill, naming the skill
  file by absolute path, because the hidden skill is not in the list a continuation turn sees:
  `await goal.create(f"Run the Blackhole campaign (mode run) until the backlog is empty, following {root}/SKILL.md")`.
  From a shell the same loop is `unharnessed --goal "Run the Blackhole campaign … following <root>/SKILL.md"`.
  Call `goal.complete()` only when the queue and the forge backlog are empty
  (`phase-loop.md`), and `goal.block(reason)` when only the owner can unblock the campaign
  (every remaining issue waits on a parked decision).
- **Barrier.** Keep each wave's handles in one named dict (`workers[issue] = handle`) so they
  survive compaction. Spawn the wave, write the checkpoint's `## In-flight workers`, and end the
  turn; each completion notification resumes the orchestrator, which reads the result from the
  `--out` file (never from chat) and triages it. Never `sleep` or block on `await handle` for a
  whole wave in one cell.
- **Role tool limits are instructions, not enforcement.** A child session has only the REPL, so
  an agent's `disallowedTools` cannot be applied as a tool filter. The script tells a read-only
  role (`Write` and `Edit` disallowed) that it is read-only; the single-writer rule for
  `queue.json` / `findings-ledger.json` and the reviewer's touch-path audit stay the guards.
- **No nested spawns.** Workers cannot spawn subagents; the orchestrator (the main chat) is the
  only process that starts workers.
- **Stop.** `stop --abandon` kills in-flight workers with `handle.kill()`; a drain waits for
  their notifications as usual.
- **Model and effort.** `--model` takes an Unharnessed model selector (`unharnessed model`
  lists them) and `--thinking` one of `off|minimal|low|medium|high|xhigh|max` (`model-routing.md`
  § Unharnessed). A worker's session log is dropped unless `--keep-session` is passed.

## CI-wait cadence

An unharnessed barrier (a detached background poll standing in for a missing completion notification) follows the cadence rule in `merge-gate.md` § CI-wait poller contract; this file does not restate it.

## Cross-session budget transport

The manager/peer shared-budget protocol (`multitask-mode.md` § Shared usage budget) needs a way
for one session to message another. Each harness maps it to its own cross-session message tool:

| Harness | Transport |
|---|---|
| Claude Code (Remote) | The host's cross-session `send_message` tool (`claude-code-remote` server), addressed by session id; `coordination.manager_session` holds the manager's id and each message names the sender's session, so the reply goes back the same way |
| Any host without a cross-session message tool (including Unharnessed) | None. `coordination.role` must be `solo`, and the budget is per-session |

A `manager` or `peer` role on a host without such a tool is a misconfiguration: the orchestrator treats the
session as `solo` and tells the owner, rather than waiting on messages that can never arrive.

## Turn-end step (main-chat orchestrator)

The main chat has no coordinator to publish the status page, so it ends **every** turn with the
same step Pattern B's orchestrator has in `checkpoint-protocol.md` § Write order: forge sync →
write `queue.json` + `findings-ledger.json` + `campaign-checkpoint.md` → `bun run scripts/campaign-status.ts --db-batch` →
update the Data dashboard (`bun run scripts/campaign-status.ts --html` on the other harnesses; `status-page.md` § Refresh procedure), unless `status_page.enabled` is
`false`. A turn that skips it leaves the page stale; `bun run scripts/campaign-status.ts` prints a loud line when the
state stopped moving for more than `STALE_AFTER_HOURS` or the page was never published.

"Every turn" includes a turn that hands back to the owner with workers still in flight. Pattern C
runs rolling waves, so a busy campaign may never reach a moment with no worker running; the
checkpoint's turn-id increment waits for that moment (`orchestrator-runtime.md` § Turn-end gate),
the page refresh does not.

## Resume path

On a harness offering a native run journal or `resumeFromRunId`-style mechanism, that journal is a
**supplementary** crash-recovery layer for the background-safe fan-out phase only. It never
replaces the cross-harness SSOT: `.blackhole/campaign-checkpoint.md` plus `queue.json` and
`findings-ledger.json` remain the source of truth for resume on every harness, Pattern B or
Pattern C. Resuming from a harness journal still requires re-validating those files
(`state-write-guard.ts` — never `jq empty` alone, `blackhole-state.md` § Write protocol — plus
phase inference) per [checkpoint-protocol.md](checkpoint-protocol.md) § Compaction recovery before
continuing — a harness journal is a convenience for locating the last run, not a substitute for
that validation.
