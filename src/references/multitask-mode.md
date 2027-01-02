# Multitask Mode — Coordinator + Background Orchestrator (Pattern B)

Use **Multitask Mode** when the platform does not have a native long-running
goal loop (e.g. Cursor), or when you want explicit coordinator control.
Claude Code users can use `/goal` directly on the `orchestrator` agent instead.

On a harness with a deterministic fan-out primitive plus background→foreground completion
notifications, prefer **Pattern C** instead — the main chat acts as orchestrator directly, no
coordinator hop. See [claude-code-native.md](claude-code-native.md); on Claude Code its fan-out is the
shipped `campaign-chains` workflow. This file documents
**Pattern B**, which remains the required path on harnesses without that primitive
(Cursor/OpenCode) and the universal fallback everywhere else.

## Roles

| Role | Agent | May implement? | May merge? |
|------|-------|----------------|------------|
| User | Chat | — | approves via AskQuestion |
| Coordinator | `coordinator` | **No** | **No** |
| Orchestrator | `orchestrator` | **No** (spawn workers) | Yes (after LGTM) |
| Workers | Task subagents | Yes (one issue) | No |

## Coordinator flow

```
User: "finish the backlog" / attaches blackhole skill / /blackhole run
  ↓
Coordinator: Phase 0 bootstrap (auto-sync) — run `bun run scripts/campaign-status.ts` → print **full** dashboard (`coordinator-dashboard.md`)
  ↓
{{#cursor}}Coordinator: Task — attach `.cursor/agents/orchestrator.md` (not subagent_type enum), prompt: campaign-prompt.md, run_in_background: true
{{/cursor}}
{{#claude}}Coordinator: spawn `orchestrator` agent in background, prompt: campaign-prompt.md
{{/claude}}
{{#gemini}}Coordinator: spawn `orchestrator` agent in background, prompt: campaign-prompt.md, instructions: `{{AGENT_DIR}}/skills/blackhole/references/agents/orchestrator.md`, stating `BLACKHOLE_PLUGIN_ROOT=<absolute plugin root>`
{{/gemini}}
{{#skills}}Coordinator: spawn `orchestrator` agent in background, prompt: campaign-prompt.md
{{/skills}}
  ↓
Coordinator: END TURN (do not busy-wait)
  ↓
Orchestrator: five-phase loop, spawns workers, ends turns
  ↓
User message → Coordinator resumes orchestrator (interrupt: false) with user text
```

{{#cursor}}
## Cursor Task spawn pattern

When spawning blackhole agents in Cursor, **attach** the plugin agent definition file —
do not use built-in `subagent_type` enums as a stand-in.

| DO | DON'T |
|----|-------|
| `Task` + attach `.cursor/agents/<agent>.md` + `run_in_background: true` + role-appropriate prompt + per-task `model` from the cost-optimized tier matrix + tier-folded effort | `subagent_type: generalPurpose` (or any built-in enum) instead of an attached agent file (`coordinator`, `orchestrator`, `planner`, `implementer`, `reviewer`, `router`, `investigator`, `hunter`, `auditor`) |

| Role | Agent file |
|------|------------|
| Coordinator (user-facing) | `.cursor/agents/coordinator.md` |
| Orchestrator (background) | `.cursor/agents/orchestrator.md` |
| Workers | `.cursor/agents/planner.md`, `.cursor/agents/implementer.md`, `.cursor/agents/reviewer.md` |

{{/cursor}}
Every worker the orchestrator spawns comes from a `bun run scripts/wave-plan.ts check --proposal '<json|file>' --pace <json|file> --usage <json|file> [--lane <pinned>]` receipt (`orchestrator-runtime.md` § Spawn, V-WAVE-01).
Spawn prompt text, model/effort policy, and mis-spawn hazard detail: `campaign-prompt.md` § Coordinator usage; `model-routing.md`.

## Coordinator MUST NOT

- Implement features, review PRs, or merge
- Resume orchestrator on every worker completion — on Cursor, neither the coordinator nor the orchestrator receives per-worker idle notifications after ending a turn; the **orchestrator** must barrier-wait for its own background worker batch **in-turn** before turn-end
- Use `interrupt: true` except the explicit `stop --abandon` tier or safety-critical policy — see
  `phase-stop.md`. A bare `stop` (drain, default) is relayed as a normal resume message
  (`interrupt: false`), never a hard kill.
- Spawn a second orchestrator while first is live, in this session or in a live peer campaign on
  the same clone (§ Peer campaign registry)
- Re-paste full campaign-prompt on routine resume — only user message
- Spawn the orchestrator via built-in `subagent_type` enums — see mis-spawn hazard in `campaign-prompt.md` § Coordinator usage

### Protocol state boundaries

- Never write or mutate `queue.json`, `findings-ledger.json`, or plan files under `.agents/worker_*/` (or any `.agents/*` handoff dir).
- Never treat `.agents/orchestrator/`, `.agents/worker_*/`, or `.agents/explorer_*/` as substitutes for `.blackhole/` protocol state.
- Orchestrator and workers read/write campaign state only via `.blackhole/*` per `blackhole-state.md`.

## Coordinator MUST

- Track **one** orchestrator subagent ID for the campaign
- Relay user chat as resume prompt to orchestrator
- Resume orchestrator when: user input, blocker needing user, orchestrator **background turn completes** (idle notification) **and** queue work remains — this is the outer loop; the inner loop is the orchestrator's in-turn worker barrier, not coordinator polling workers
- Spawn fresh orchestrator only when prior agent completed/failed entirely
- Print the **full** dashboard (`bun run scripts/campaign-status.ts`) on campaign start and after each orchestrator turn notification — see `coordinator-dashboard.md`

## Coordinator turn flow (with visibility)

```
Orchestrator turn completes (notification)
  ↓
Coordinator: bun run scripts/campaign-status.ts → print full dashboard to user
  ↓
If an issue can still progress without the owner: resume orchestrator
  ↓
END TURN
```

**Anti-pattern:** collapsing the dashboard to a one-line summary — users rely on the main chat for campaign overview.

## Cursor Pattern B — Background worker barrier

On Cursor, the orchestrator **must not** end its turn while `campaign-checkpoint.md`
`## In-flight workers` lists any spawned background worker. After spawning a batch
with `run_in_background: true`, block in-turn until every worker in the batch
completes, then triage outputs before the turn-end checklist.

```
Orchestrator turn
  → forge sync
  → WAVE N: spawn workers (run_in_background: true)
  → BARRIER: wait in-turn for ALL batch completions
  → triage: validate JSON + mutate queue.json + clear in-flight workers
  → turn-end checklist + checkpoint
  → END TURN (coordinator may resume for next orchestrator turn)
```

**Idle vs barrier:** `idle_notification` means the agent's **current turn ended** —
not that a worker batch finished. Coordinator idle = orchestrator turn ended (resume
outer loop). Worker completion = orchestrator must have already barrier-waited in-turn
before ending its turn.

## Cursor Pattern C-lite (opt-in, issue #694)

When the session exposes **both** C2 (native loop: `/goal`, `CreateGoal`, or
Subscriptions) **and** C3 (`AskQuestion` or accepted inline fallback per
`clarify-gates.md` § C3 adapter), the **main chat may act as orchestrator** without a
coordinator hop — same foreground state ownership as Pattern C in `claude-code-native.md`.

| Primitive | Pattern C-lite behavior |
|-----------|-------------------------|
| Fan-out | `Task` + `run_in_background` + in-turn barrier (identical to Pattern B mechanics) |
| Gates | Native picker when present; inline lettered C3 when not |
| Loop | User `/goal` on desktop/CLI; Cloud `CreateGoal` when attached; else Pattern B |

Pattern B remains the **required fallback** when either C2 or C3 is absent. Cloud sessions
without `CreateGoal` use coordinator + background orchestrator unchanged.

See `documentation/decisions/ADR-028-cursor-pattern-c-lite.md` for the design amendment.

## Shared usage budget (manager / peer)

Several campaign sessions on one account share one usage budget. `usage_budget.coordination`
(`config-template.md`) says how this session takes part; `scripts/usage-budget.ts` stays the only
place that turns usage into a worker count.

| `coordination.role` | Meaning |
|---|---|
| `solo` (default) | This session sizes its own rounds from its own gate verdict. The budget is per-session; nothing is exchanged |
| `manager` | This session owns the shared pool: the `workers` its own gate returns. It grants worker slots to peers and runs its own workers out of the same pool |
| `peer` | This session asks `coordination.manager_session` for slots before each round and uses only what it was granted, plus the peer floor |

A `solo` session whose `detect` lists a live peer naming it as `manager_session` (`names_me`)
acts as manager for that peer: it answers the peer's messages below as a `manager` would.

### Peer campaign registry

ADR-057. Each campaign session keeps one record at
`<git common dir>/blackhole/campaigns/<session>.json`, shared by every worktree of the clone,
written by `bun run scripts/peer-campaigns.ts heartbeat --turn <n>` and removed by `release`. A
record names the worktree, host, role, `manager_session`, turn, `claims[]` and, optionally, the `campaign_dir` it was
written for (absent in an older plugin's record). For a host-scoped session `claims[]` holds only the units that
session itself holds: the issues it captured (`claim-labels.ts` at dispatch, `record-review.ts` when it holds a PR;
`record-route.ts` claims nothing), plus those it inherits from a superseded predecessor's record, kept while the queue
entry exists, is not done and is not held for a peer (`another session:`, [forge-sync.md](forge-sync.md) § Queue builder script).
A unit no live record claims is published by none, and a unit two live records claim stays with the older one
(`started_at`, then session id). A token-mode session publishes every non-done queue entry that is `in-flight`, or carries a `pr`
and is not held for a peer, and an older plugin's record does the same, so a mixed-version peer is never narrower than before. It stays live for 40 minutes after its last
heartbeat, the same lease as § Grant lease; a same-host record with a recorded `host_pid` that is past its lease stays live (`liveness: "pid-verified"`, vs `"lease"` within the lease) while its host process is still running and verified to be that session (matching `host_pid_started_at` + `host_pid_cmd`, or `--resume`/`--session-id` in argv, or for legacy records a `claude` process started at or before `heartbeat_at`). A reused pid belonging to another process is rejected, and records without `host_pid` or from another host keep pure lease expiry.
A process can go on with another session (`/clear`, a resume from inside it) while its command line still names the old
one. The plugin's SessionStart hook (`refresh --hook --pid <pid>`) then writes `replaced_by: <new session>` into every
other record of this host on that process, and nothing else. Such a record is never pid-verified, by either check: it
lives on its lease and lapses, and it is not deleted for it. Its next heartbeat or refresh removes the field. A host
without this hook has no such signal, so there the check proves the process only, not the session. This session's own id is the host session id
(the host-provided session id) where the host sets one, so two sessions running one campaign directory
keep two records and each sees the other as a peer. Every record carries the host process id
(`CLAUDE_PID`) when the host sets one, and a host-scoped session writes its id to `.blackhole/.tmp/campaign-last-session.json`.
Where the host sets no session id, the id lives in `.blackhole/.tmp/campaign-session.json`, which
every session on that campaign directory shares; a host-scoped session never writes it. A record
in this worktree on this host is this campaign's earlier session, read as self and removed by
`heartbeat`, when its recorded host process is this one (`/clear`) or is gone (a resume or fork in
a new process). A record with no recorded pid is an earlier session for a token id (a lost token),
and, for a host id, only when it carries the last-session id and has not heartbeated
since this session's first heartbeat. A record whose host process is alive is always a peer, so a
token-mode session sees a live host-scoped one; two token-mode sessions on one directory still
share one id and stay unseen.

`heartbeat` is the explicit path. A host-scoped session that runs `record-route.ts`, `record-review.ts`
or `campaign-record.ts` (`scope`, `decision`, `park`, `resolve`; never `ask`, `decide`, `rearm` or `keep-awake`) is also registered after the write succeeds (turn 0 when it has no record,
its turn kept when it has one), so a session that skipped `heartbeat` is still visible to a peer's
`detect`. A token-mode session is never registered this way. Such an implicit record is never
released and stays live for the 40-minute lease, or longer on the same host while its recorded
host process is verified alive (`liveness: "pid-verified"`).

The process checks read `ps`. A `ps` call that fails, times out or is cut short is unknown, not an empty result:
no record is then read as gone or as an earlier session, none is deleted for it, and the units of a lapsed record that
could not be checked stay with it. `detect` names those lapsed same-host sessions in `unverified_sessions` (the field is
absent otherwise) and its verdict is `unknown`, never `solo`; a live peer still gives `peers`. A host with no process
scan is another case: Windows, a container without `ps`, or a `ps` that refuses the options (BusyBox). Its records live
on the lease alone. Where `ps` keeps failing for another reason, remove the record of a session that has ended by hand:
`<session>.json` in the registry.

`detect` prints `{verdict, reach: "clone", unreadable, unreadable_files, peers[]}`. It is read-only and only reaches
this clone: a campaign in another clone or on another machine is not seen. `detect --issue <N>` adds a forge leg
for that one issue: it runs the claim guard's probe (`scripts/claim.ts` `probeIssue`, no write), and an open PR
linking the issue, an `in-progress:*` label of a lane other than this campaign's own (`catchup.lane`, else the legacy pair) or a recently pushed `<lane>/issue-N` branch of another lane is a forge peer; this campaign's own lane label and branches never count.
The result then carries `reach: "clone+forge"` and `forge_peers[]` (`{issue, held_by}`), a `solo` clone result with
a forge hold becomes `peers`, and a forge read failure gives `unknown` (never `solo`), with a note on stderr.
It is advisory: `claim.ts` stays the dispatch gate. It fails closed: a
registry entry whose mtime is within one lease of now and that cannot be read or trusted (not a
regular file, unparseable, another version, misnamed, dated too far ahead) counts in `unreadable`
and is named in `unreadable_files`, and the verdict is `unknown`, never `solo`. `heartbeat` refuses
(exit 1, nothing written) a worktree or host its peers could not read. A `queue.json` or `config.json` that
cannot be read also exits 1 and is named on stderr, but the record is renewed with its last claims, or its last role and
manager, so it does not lapse; `detect` prints no verdict and exits 1 on such a `config.json`. A peer counts as coordinated when it names this session as
manager, it is the manager this session joined, or it is a peer of that same manager; the launch
gate asks only about the others (`launch-gate.md` § Questions).

### Messages

Four plain-text messages, one per line, sent over the host's cross-session message tool
(per-harness mapping: `claude-code-native.md` § Cross-session budget transport):

| Message | Direction | Body |
|---|---|---|
| `slot-request` | peer → manager | `slot-request session=<peer session> want=<N> running=<R> verdict=<peer's own gate verdict>` |
| `slot-grant` | manager → peer | `slot-grant session=<peer session> slots=<M>` — `M` may be `0` |
| `worker-done` | peer → manager | `worker-done session=<peer session> slots=<K>` — returns `K` slots when workers finish |
| `heartbeat` | peer → manager | `heartbeat session=<peer session> running=<R>` — renews the peer's lease (below); `R` is the workers the peer has in flight right now |

The manager's free slots are its pool minus its own running workers, minus every slot granted and
not yet returned or expired, minus `peer_floor` for each known peer. A session becomes a known
peer the moment any of its messages arrives, even one the manager has never seen before, so its
floor is reserved from that message on. A grant never exceeds the free slots.

### Verdicts

Both sides read the gate verdict the way the spawn round does (`orchestrator-runtime.md`
§ Background worker barrier, Spawn — the usage-gate verdict table, issue #1213). The manager re-runs its gate
before each grant; a peer runs the smaller of its own verdict's count and its grant plus
`peer_floor`.

| Verdict | Manager grants | Peer runs |
|---|---|---|
| `GO` | Up to the free slots | Its grant plus `peer_floor`, capped by its own `workers` |
| `unavailable` (or a non-zero exit) | Pool is the verdict's `workers` (`1` on a stale rate-limit cache, `parallel_max` when unreadable or on a non-zero exit), granted as under `GO`; the reason is logged | Bounded by its own `workers` (`1` on a stale cache) and its grant plus `peer_floor` |
| `NO-NEW-STARTS` | Slots only for workers that continue an issue already past handle; none for a new start | The same: no issue leaves `ready`; in-flight workers continue |
| `NO-SPAWN` | `0`; slots already granted stay held until returned or expired | No new spawn; in-flight workers finish |
| `STOP-WORKERS`, `PACE-WAIT`, `STOP-CAMPAIGN` | `0` | No new spawn; drain per `phase-stop.md` § Usage stop |

### Grant lease

Every grant and every floor reservation is a lease. Each message a peer sends renews its lease.
A peer holding granted slots or running workers sends `heartbeat` at least every 20 minutes (the
same interval as the CI check-in, `project-thread-mode.md` § Scheduling: routines). The lease is
twice that, 40 minutes, so one late or lost heartbeat does not lapse it. When 40 minutes pass with
no message from a peer, the manager frees every slot granted to it, releases its floor
reservation and stops counting it as known. A peer that died or lost its context therefore leaks
its slots for at most one lease.

`running=<R>` is how the manager stays right when a lapsed peer turns out to be alive. On every
`slot-request` and `heartbeat`, the manager sets that peer's held slots to at least `R`. On
re-contact after a lapse, it re-reserves the peer's in-flight workers before it grants anything
new, even when that leaves no free slots. A peer whose lease lapsed treats its old grant as gone
and runs no new worker beyond `peer_floor`. Its `R` in-flight workers still finish. It then sends
a fresh `slot-request` carrying `running=<R>`.

### Peer floor

`peer_floor` is the number of workers a peer may always run without a grant, fixed at `1`; there
is no config key for it. It is counted inside the manager's pool, never on top of
it, and it never overrides the peer's own gate verdict (table above).

### No-reply timeout

A peer that has no `slot-grant` 10 minutes after its `slot-request` proceeds with `peer_floor`
workers only, and asks again before its next round. The timeout is fixed by this protocol; there
is no config key for it. A late grant is read at the next round, never used to widen a round
already running.

### Plans with only a weekly window

A plan may report only a `seven_day` window, with no `five_hour` one; the windows are detected
from the reading (`usage-source.ts`), so no config says so. There is then no 5-hour fit, and the
weekly rules alone gate. With `usage_budget.enabled: true` and `usage_budget.weekly.target_at_reset`
set, the pool comes from the weekly leg (`weekly_fit`). Without a target (or with sizing off) the
verdict is `GO` capped at `parallel_max`, and the weekly lines still stop the run: `NO-NEW-STARTS`
at `weekly.no_new_starts_at` (default 92%) and `STOP-CAMPAIGN` at `weekly.stop_campaign_at`
(default 95%). The cap does not track the weekly pace, so set `target_at_reset` when `manager`/`peer`
should share the weekly headroom evenly.

## User starting the campaign

Say any of:

- `/blackhole run`
- "Finish the backlog" / "run the backlog campaign"
- Attach `blackhole` skill and ask to start

Coordinator spawns orchestrator; user does not need to paste a long prompt.

Owner questions are parked by default and answered with `/blackhole decide`
(`decision-parking.md`). Leaving for the night needs no command: questions are parked by default,
and the run holds the machine awake while work is in flight (`keep-awake.md`); `/blackhole decide`
reports what ran since the last round.

## Claude Code harness notes

| Signal | Meaning | Wrong reaction |
|--------|---------|----------------|
| `idle_notification` from a background agent | The agent's **current turn ended** — not unreachable, not gone | Re-messaging the agent asking it to "report status" and waiting on a chat reply |

Verify phase/worker completion via on-disk artifacts — the plan file under
`.blackhole/plans/`, PR state (`gh pr list` / `gh pr view`), worktree
`git status` — or the Agent tool's own completion/result signal. **Never**
poll completion by chat message.

## Runbook — WAVE router barrier

Acceptance fixture for Pattern B stall fix (#151):

| Step | Actor | Action | Expected state |
|------|-------|--------|----------------|
| 1 | coordinator | Phase 0 + spawn orchestrator (`run_in_background: true`) | orchestrator live |
| 2 | orchestrator | forge sync; select 2–4 handle-phase issues without `route{}` | queue ready |
| 3 | orchestrator | `WAVE 0`: spawn `router` per issue, `run_in_background: true` | checkpoint lists N in-flight workers |
| 4 | orchestrator | **Barrier wait** in-turn for all N routers | no turn-end yet |
| 5 | routers | each **returns** `route{}` + `trigger` + `local_analyze` in its result JSON (never writes `queue.json`/`findings-ledger.json` directly — single-writer-orchestrator invariant) | N return payloads collected |
| 6 | orchestrator | triage: validate JSON, apply mutations **serially, one router at a time** — construct + append the `routing_decisions` row from each return, set `phase: plan`, `status: ready`, clear in-flight workers | checkpoint workers empty; artifacts on disk |
| 7 | orchestrator | turn-end checklist → end turn | coordinator receives idle |
| 8 | coordinator | `bun run scripts/campaign-status.ts` → resume orchestrator if more work | next phase dispatches **without user message** |

**Failure signal (pre-fix):** step 4 skipped → step 6 never runs → `notes: "router initial pass (WAVE 0)"` persists with `route{}` present.

## Pattern A (legacy)

Single session as orchestrator without coordinator — only if user explicitly
opts out of Multitask Mode. Not the default for this repo.
