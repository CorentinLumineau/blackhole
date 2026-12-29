# Phase — Stop

Binding playbook for the `stop` mode (`SKILL.md` § Modes). Owns the drain sequence, the
`stop --now` worker-side ask, and the `--abandon` tier so none is inlined as a `SKILL.md`
god-step (extension-tax). Not a five-phase-lifecycle playbook — it composes with
handle/plan/implement/review at any point in a turn without replacing any of them (`SKILL.md` §
Five-phase lifecycle is unaffected).

A `catchup` (`phase-catchup.md`) is a `run` for all three tiers below.

## Three tiers — nothing more, nothing less

| Tier | Trigger keywords | Behavior |
|------|-------------------|----------|
| `stop` (drain, **default**) | `stop`, `pause`, `drain the campaign` | Stop dispatching new work. Let every in-flight worker run to its natural return. Persist returns exactly as a normal turn would. Checkpoint, then report. |
| `stop --now` | `stop --now`, bare `stop now`, `flush now` | Ask every running worker to flush a partial result and return early; a worker that does not cooperate within its grace window falls back to `--abandon` semantics for that worker only. See § `stop --now` tier below. |
| `stop --abandon` | `stop --abandon`, `abandon`, `kill`, `abort`, `force stop` — never bare `stop now` (that phrasing now belongs to `stop --now` above, its previously-reserved trigger) | Kill every in-flight worker immediately (today's improvised behavior, now explicit and opt-in only). Reset each killed worker's queue entry, run the worktree dirty-check, run drift heal, checkpoint, report. |

This issue (#491, leg A of #479) ships the `stop --now` worker-side ask above. The partial-result
response schema and the orchestrator's ingest of a flushed return are #492's job (leg B) — see
`orchestrator-handoff.md` § Flush request for the exact boundary.

## Drain tier — sequence

The fan-out/barrier mechanics are unchanged (`orchestrator-runtime.md` § Background worker
barrier; `claude-code-native.md` § Two-tier gate topology) — the only behavioral delta from a
normal turn is step 3.

1. **Acknowledge** — do not set `interrupt: true`. A `stop` request is relayed exactly like any
   other user message (`multitask-mode.md` § Coordinator MUST: "Resume orchestrator when: user
   input...").
2. **Let the barrier resolve** — the wave already in flight completes naturally (Pattern B:
   background orchestrator's in-turn `Await`; Pattern C/A: foreground orchestrator's in-turn
   wait). No new mechanism; do not poll, do not interrupt.
3. **Do not spawn the next wave** — the entire behavioral change. Triage every completed worker
   exactly as `orchestrator-runtime.md` § Background worker barrier § Triage already specifies.
   Release a claim that has no open own PR (`orchestrator-dispatch.md` § Lane claim and release),
   and with `claim_labels` configured run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/release-claims.ts --campaign-dir .blackhole
   --issues <issues of the workers triaged>` (`orchestrator-dispatch.md` § Contract claim labels; the value is a comma list with no spaces such as `12,15`, and the flag is left out when no worker was triaged); its `released`/`kept` sets go in the report.
4. **Run the Exit Invariants checklist** (below) before reporting.
5. **Checkpoint**: `stopped_by: user`, `stop_kind: drained` (`checkpoint-protocol.md` §
   Checkpoint template).
6. **Report** per Exit Invariant 6.

### Pattern B (coordinator + background orchestrator)

The coordinator cannot interject mid-turn — the orchestrator's background turn is already
barrier-blocked on its current wave (`multitask-mode.md` § Cursor Pattern B). The coordinator
relays the `stop` text as the next resume message (`interrupt: false`), same as any user
feedback — no special channel. Because the orchestrator is mid-turn, the message is delivered as
its next input once the current turn naturally idle-notifies (barrier + triage + checkpoint
already complete by construction). That idle-notification IS the natural return the drain tier
promises — nothing is lost waiting for it. On resume, the orchestrator executes steps 3-6 above
instead of dispatching a new wave, then ends its turn; the coordinator does not resume it again
for this campaign run.

### Pattern C / Pattern A (foreground orchestrator)

Already demonstrated live: `.blackhole/campaign-checkpoint.md` turn 2 ("Pacing directive — DRAIN,
no new dispatch") — the foreground orchestrator held its own in-turn barrier for a live
implementer, triaged its return normally, and left ready candidates undispatched. `stop` (drain)
formalizes exactly that sequence as a named mode instead of an ad hoc pacing choice.

## `stop --now` tier — sequence

Composes with the two shipped tiers rather than replacing either: a worker that cooperates is
triaged exactly like a drain-tier natural return (§ Drain tier step 3, cited not restated); a
worker that does not is handled by the `--abandon` tier's existing machinery (steps 1-4 above),
invoked per-worker instead of campaign-wide.

### Signalling channel

No new file-based side channel — and **not** `.blackhole/resume-request.json`
(`hook-schemas.md` § SubagentStop resume hook). That channel is worker-written,
orchestrator-read, and fires only *after* a worker has already stopped naturally; the ask this
tier needs is the opposite direction and timing — orchestrator-written, worker-read, delivered
to a worker still running (`V-INT-02`: reused where the shape fits, not forced where it does
not — see `orchestrator-handoff.md` § Flush request for the full Reuse Check). The ask is instead
delivered via the harness's own live-worker message relay, on a harness whose fan-out primitive
keeps a spawned worker addressable while running — demonstrated live at campaign turn 4
(2026-08-10), where a running `implementer` was asked mid-edit to finish only its in-flight
work, commit, push, and report honestly, and did. On a harness whose fan-out primitive only
barrier-blocks until natural completion with no live push into a running worker
(`claude-code-native.md` § Capability matrix, cited not extended), there is nothing to ask —
every worker is uncooperative by construction and step 4 below fires immediately for all of
them.

1. **Ask** — for every worker in `## In-flight workers`, deliver the Flush Request
   (`orchestrator-handoff.md` § Flush request) via the channel above, or skip straight to step 4 when
   no such channel exists on this harness.
2. **Grace window** — wait up to 20 minutes, wall-clock, per worker, for either its natural
   SubagentStop return or an explicit flush acknowledgment, whichever comes first. 20 minutes is
   not an arbitrary shortening of `merge-gate.md` § CI-wait poller contract's own 20-minute
   cap — it is the same number, because the risk is the same shape: the ask cannot be processed
   until the worker's current tool call returns, and that call may itself be queued behind
   another campaign's `with-test-lock` holder on this machine
   (`resource-frugal-testing.md` § Pre-Flight Gate — "expect to queue, never work around it"), a
   wait neither the worker nor the orchestrator controls or can shorten. A tighter number risks
   killing a fully cooperative worker mid-queue and discarding real, already-complete work —
   exactly the outcome this tier exists to avoid. Checked via the same detached-poll idiom
   already used for the CI-wait poller and the background barrier
   (`orchestrator-runtime.md` § Background worker barrier) — never a new polling mechanism,
   never a foreground sleep.
3. **Cooperative return** — a worker that returns within its grace window is triaged by its
   actual `status` (`worker-schemas.md` § Partial result, issue #492): a genuine
   `complete`/`ready` return is triaged like a drain-tier natural return, tag its `## In-flight
   workers` row `worker_state: drained`; a `status: partial` return runs
   `orchestrator-runtime.md` § Triage's Partial-result ingest procedure instead, tag
   `worker_state: flushed` (issue #492; `checkpoint-protocol.md` § Fields — both values already
   exist in that field's enum; this tier is the first to exercise either).
4. **Uncooperative fallback** — a worker that does not return within its grace window, or that
   was never reachable (no channel on this harness), falls back to `--abandon` tier semantics —
   kill, reset, dirty-check, drift heal (steps 1-4 of the `--abandon` tier above, cited not
   restated) — for that worker alone. Sibling workers that did cooperate are unaffected: this is
   a per-worker fallback, not an escalation to killing everyone.
5. **Run the Exit Invariants checklist** (below), verified explicitly for this tier.
6. **Checkpoint**: `stopped_by: user`; a three-way priority, worst case wins first —
   `stop_kind: killed` if any worker fell through to step 4; else `stop_kind: flushed` if any
   cooperative worker returned `status: partial` (issue #492 — the common case, since
   `stop --now` exists to interrupt unfinished work); else `stop_kind: drained` if every
   cooperative return was a genuine `complete`/`ready` (the edge case leg A left open)
   (`checkpoint-protocol.md` § Checkpoint template).
7. **Report** per Exit Invariant 6, additionally naming which workers cooperated and which were
   abandoned — the resumer needs this: an abandoned worker's worktree may hold a partial,
   possibly-broken push per `orchestrator-handoff.md` § Flush request obligation 3.

## `--abandon` tier — sequence

1. **Kill** every worker in `## In-flight workers` (today's mechanism — `interrupt: true` /
   harness-equivalent hard stop). Only this tier may do so.
2. **Reset, don't drift** — once step 3 has checked its worktree, for each just-killed worker's issue, run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/lifecycle.ts move
   --campaign-dir <abs .blackhole> --issue <N> --to ready` (or `--to blocked --notes "awaiting-recovery-approval: <worktree path>"` if
   step 3 finds a dirty worktree or commits it did not push), which also clears its dispatch stamp, and remove its row from `## In-flight workers`. This is a direct action the stop procedure
   performs itself — the orchestrator already knows no worker is running. Release each reset
   issue's claim (`orchestrator-dispatch.md` § Lane claim and release), then run
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/release-claims.ts --campaign-dir .blackhole --issues <just-reset issues>` for the
   contract claim labels (§ Contract claim labels there; a comma list with no spaces, and the flag is left out when no issue was reset). Leave an issue whose
   claim check in step 3 answered `LOST` out of both releases: its claim and labels belong to another campaign now, and with `state_store: branch`
   so does its queue entry, so write nothing there and only report the worktree. It is not the
   `recovery-protocol.md` §9 drift-detection case: §9 detects a worker that finished silently and
   left an artifact; an abandoned worker leaves no artifact to detect.
3. **Worktree dirty-check** — for every affected issue, before step 2 resets it, run `claim.ts --check` once, even with
   nothing to push (`orchestrator-dispatch.md` § Lane claim and release says what `LOST` asks for), then run `recovery-protocol.md` §2's
   detection on its worktree once the kill is confirmed: push the commits it finds unpushed with its script, and, if dirty, use its §4 decision tree by reference (do not restate abort/split/
   cherry-pick here). Never silently discard a dirty worktree, and name in the report each path that was not pushed, with the reason.
4. **Drift heal pass** — run `recovery-protocol.md` §9 by reference across all in-flight
   issues (not only the ones just killed) as a general consistency sweep.
5. **Terminate side-processes** — the memory watchdog, via the variable-indirection form so
   `pkill` never kills its own wrapper shell (`resource-frugal-testing.md` § Watchdog).
6. **Checkpoint**: `stopped_by: user`, `stop_kind: killed`; tag each reset worker's former
   `## In-flight workers` row `worker_state: killed` in the checkpoint Notes before removal, so
   the resume report names what was discarded (mirrors #476's evidence table).
7. **Run the Exit Invariants checklist** (below), then report.

## Usage stop

Not a fourth tier: the drain tier above, started by the spawn-round usage gate
(`orchestrator-runtime.md` § Background worker barrier, Spawn step 1, `scripts/usage-budget.ts`)
instead of the owner. `NO-SPAWN`, `STOP-WORKERS`, `PACE-WAIT`, and `NO-NEW-STARTS` (once nothing
is left to continue) are a drain-and-wake pause; `STOP-CAMPAIGN` is the same drain with no wake,
and the list at the end of this section holds for all of them.

1. **Drain** — run § Drain tier steps 2-4 unchanged: spawn nothing, let every in-flight worker
   return, triage each return as usual, run the Exit Invariants checklist.
2. **Leave the queue alone** — every issue keeps its status (issues left `ready` stay `ready`),
   and no ledger row is written for the stop itself.
3. **Checkpoint**: `stopped_by: usage`, `stop_kind: drained`, `wake_at` = the verdict's `wake_at`
   (epoch seconds; `null` for `STOP-CAMPAIGN`), and the verdict plus its first reason in Notes
   (`checkpoint-protocol.md` § Checkpoint template).
4. **Arm one wake at `wake_at`** — exactly one, its id noted in the checkpoint so a resume does not
   arm a second. On `route.schedule: routine`, a one-off routine at `wake_at`
   (`project-thread-mode.md` § Scheduling: routines); on `route.schedule: turn`, no timer exists,
   so the report names `wake_at` and the next turn started at or after it resumes. No wake for
   `wake_at: null`. Then reconcile the keep-awake hold (`keep-awake.md`): `keep-awake --workers 0
   --wake-armed` when a wake was armed, which keeps the machine up until it fires, or
   `keep-awake --workers 0` for `STOP-CAMPAIGN`, which releases it.
5. **Report** per Exit Invariant 6: the verdict, the 5-hour and weekly %, `wake_at` in local time,
   and that the campaign resumes on its own (or, for `STOP-CAMPAIGN`, on the owner's next `run`).
6. **Resume** — the wake (or any turn after `wake_at`) runs `orchestrator-runtime.md` § Session
   resume & recovery step 5: the spawn-round gates run again and the campaign continues from
   `queue.json` as left. A turn before `wake_at` spawns nothing and ends.

Never on a usage stop:
- route to `--abandon` or `stop --now`, or kill or abort a worker
- mark a queue entry `failed` or `blocked`
- bump `failed_attempts` or any retry counter

## Exit Invariants (verbatim from #476 — every tier, `stop --now` verified explicitly below)

- [ ] No `queue.json` entry left `in-flight` naming a worker that is not running (drain tier:
  satisfied by construction via step 3 above; `--abandon` tier: satisfied by step 2's direct
  reset, cross-checked by step 4's `recovery-protocol.md` §9 drift-heal pass — cited, never
  restated; **`stop --now` tier: satisfied by the same two paths, dispatched per worker — a
  cooperative worker's entry clears via drain-tier triage or the Partial-result ingest
  procedure (reused at step 3 above), an uncooperative worker's entry clears via the
  `--abandon` tier's step 2, invoked per-worker by step 4 above; a `flushed` (issue #492) entry
  clears via the Partial-result ingest procedure specifically (`orchestrator-runtime.md` §
  Triage)**)
- [ ] Every worker return received before the boundary is persisted to the ledger — the
  never-drop rule does not suspend during a stop (**`stop --now` tier: a cooperative worker's
  flush (issue #492) return is a worker return like any other and is persisted the same way —
  its `work_done`/`work_remaining` (not fresh `evidence`) is the persisted record; an
  uncooperative worker has no return to persist — its pushed worktree, per obligation 3 below,
  is the artifact of record instead**)
- [ ] `.blackhole/campaign-checkpoint.md` written per `checkpoint-protocol.md`, naming what was
  in flight, what was killed vs drained, and what the next dispatch should be (**`stop --now`
  tier: the same file, `stop_kind` set per step 6 above — now a real, emitted `flushed` (issue
  #492) value alongside `drained`/`killed` — per-row `worker_state` distinguishing cooperative
  (`drained`), flushed (`flushed`, issue #492), and fallen-through (`killed`) workers**)
- [ ] Every worktree's branch has all commits pushed to its PR branch; any dirty worktree, and any whose
  push was refused or whose claim is `LOST`, is reported by path, never silently left (**`stop --now` tier: two paths, same as Invariant 1 —
  a cooperative worker satisfies this directly via obligation 3 on receipt of the ask
  (`orchestrator-handoff.md` § Flush request) before it returns; an uncooperative worker's worktree is
  covered by the `--abandon` tier's step 3 dirty-check (`recovery-protocol.md` §2 detection, §4
  decision tree — cited, never restated), invoked per-worker by step 4 of the `stop --now`
  sequence above, so a killed worker's partial commits are never silently left undetected**)
- [ ] Background side-processes (the memory watchdog) are terminated, using the
  variable-indirection form so `pkill` does not kill its own wrapper shell (**`stop --now` tier:
  identical to `--abandon` tier — fires only if step 4's fallback actually killed a worker; a
  fully-cooperative `stop --now` never touches the watchdog, same as drain**)
- [ ] This session's peer record is removed with `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/peer-campaigns.ts release`
  (ADR-057, `multitask-mode.md` § Peer campaign registry), so a peer campaign's next bootstrap
  does not wait out the 40-minute lease; every tier. In the same step the keep-awake hold is
  released with `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts keep-awake --workers 0` (`keep-awake.md`), except
  a drain-and-wake usage stop (`NO-SPAWN`, `STOP-WORKERS`, `PACE-WAIT`, or `NO-NEW-STARTS` with
  nothing left to continue), which keeps it with `--wake-armed`
  until the wake
- [ ] With `claim_labels` configured, `scripts/release-claims.ts` ran (every tier) and the report
  lists its `released` and `kept` claims; a queue issue with no open PR in flight carries no
  `claim_labels` entry, except one whose claim is `LOST`, which the report names
- [ ] The report states the exact command to resume and what will happen first (**`stop --now`
  tier: additionally names which workers cooperated, flushed (issue #492) a partial result, or
  were abandoned, per step 7 above — the resumer needs to know which issues may carry a partial
  push (`worker_state: drained` \| `flushed` (#492) \| `killed`)**)

## Checkpoint fields this mode owns

See `checkpoint-protocol.md` § Fields: `stopped_by` (`user` \| `usage`), `stop_kind`, `wake_at`
(frontmatter, `wake_at` set only by § Usage stop), `worker_state` (per-row, `## In-flight workers`). `stop_kind` values now `drained` \| `killed` \| `flushed`
(issue #492) \| `null`; `worker_state` values now `drained` \| `flushed` (issue #492) \|
`killed` — emitted per step 6's priority rule above, no longer reserved.

## Non-goal

Mode dispatch is unchanged: `stop --now` itself is relayed through the exact same
chat-relay/mode-trigger machinery as `run`, `status`, `handle #N`, `stop`, `stop --abandon`,
etc. (`SKILL.md` § Modes) — no new channel for *invoking* the mode. What is new is the ask
inside `stop --now` (§ `stop --now` tier above), and it reuses the harness's existing live-worker
addressability where the fan-out primitive provides one, rather than inventing a file-based side
channel. The partial-result response schema and its orchestrator-side ingest now live at
`worker-schemas.md` § Partial result and `orchestrator-runtime.md` § Partial-result ingest
(issue #492) — this section's non-goal was scoped to leg A (#491) only.

## Phase label

On `stop`, drain completion, or claim release, run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/phase-label.ts --clear --issue <N> [--pr <P>]` so stopped or released items carry no stale `phase:*` label (`forge-sync.md` § Phase labels).
<!-- GENERATED by scripts/build.ts from src/references/phase-stop.md — do not hand-edit -->
