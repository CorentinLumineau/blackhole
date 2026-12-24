# Campaign Checkpoint — Resume Protocol

Lightweight persistence for orchestrator crash/compaction recovery. Complements `queue.json` and `findings-ledger.json`.

## Files

| File | Purpose |
|------|---------|
| `.blackhole/queue.json` | Scheduling DAG (primary) |
| `.blackhole/findings-ledger.json` | Findings SSOT (primary) |
| `.blackhole/campaign-checkpoint.md` | Human-readable resume summary (**required when any queue issue is `in-flight`**) |

## Write order

On every orchestrator turn end, persist in this order:

1. `queue.json` (atomic tmp + mv)
2. `findings-ledger.json` (atomic tmp + mv)
3. `campaign-checkpoint.md` (when in-flight work exists). In an unattended invocation
   (`--unattended`), first run `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts rearm` and arm each wake-up it
   prints that is not already armed (`keep-awake.md` § Wake-ups), then write one `## Notes` line
   per armed wake-up, `wake-up armed: <at> <reasons> <routine id or "next turn">`, so a resume arms
   none twice. Then, in every invocation, reconcile the hold:
   `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts keep-awake --workers <rows in ## In-flight workers> [--wake-armed]`
   (`--wake-armed` when a wake is armed; `keep-awake.md` § The rule)
4. When `.blackhole/run-context.json` routes `state_store: branch` (the disk does not outlive the
   session), push the state from the main clone:
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/state-branch.ts push --message "chore(state): turn <orchestrator_turn_id>"`.
   It commits `.blackhole/` to the `blackhole/state` branch without touching the working tree or
   the checked-out branch, and a failed push blocks ending the turn like any other write failure
   (`state-branch.md`).
5. Unless `status_page.enabled` is `false`, refresh the status page
   (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --db-batch` on Claude Code, `--html` elsewhere, then the per-harness view — `status-page.md` § Refresh procedure).
   It reads the checkpoint's `## Headline` and `## Blocking the run` written in step 3, so a
   checkpoint is written before every refresh that should show a new headline. A failed refresh
   is reported in one line and does not block ending the turn. After the batch (or the `--html`
   write) succeeds, run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --record-refresh .blackhole/.tmp/status-batch/writes.json`
   (the `--html` file on other harnesses). Before ending the turn, run
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --stale-check`: on exit 1, run the refresh it prints and retry once.

Never write checkpoint before queue and ledger are valid — validate both with
`scripts/lib/state-write-guard.ts`'s `validateStateWrite()`, never `jq empty` (it exits 0 on a
zero-byte file, so it cannot detect an absent/truncated write; full incident writeup:
`blackhole-state.md` § Write protocol).

## Turn ID rules

- **Normal turn end:** `orchestrator_turn_id = (previous checkpoint value || 0) + 1`
- **Post-compaction/recovery first turn:** increment per compaction recovery step 5 (even if no other state changed)
- **`last_completed_phase`:** last phase fully completed for primary in-flight issue this turn (`handle` | `plan` | `implement` | `review`)

## Checkpoint template

Path: `.blackhole/campaign-checkpoint.md`

```markdown
---
refreshed_at: 2026-07-05T00:00:00.000Z
orchestrator_turn_id: 12
last_completed_phase: review
stopped_by: null
stop_kind: null
wake_at: null
---

# Campaign Checkpoint

## Headline

Payments is nearly done; two PRs wait for your merge.

## Blocking the run

- #206 conflicts with main after the cache refactor

## In-flight

| Issue | Phase | Status | PR | Review iteration |
|-------|-------|--------|-----|------------------|
| 298 | review | in-flight | 42 | 2 |

## In-flight workers

- reviewer on #298 PR 42 (spawned turn 12, rulings_revision 7)
- implementer on #447 (spawned turn 12) `worker_state: killed` — the optional trailing tag,
  present only during/after a stop event (absent on a normal turn's rows — non-breaking)

## Ready set

301, 275

## Ledger open

BLOCK: 1 | WARN: 3 | deferred: 2

## Notes

Awaiting implement fix for V-KISS-03 on #298.
```

Write one bullet per worker: the resume hook and the status page read only bullets as workers. An
empty section is `none` (or `nothing`, `n/a`, `-`), with a note in brackets if needed.

## Compaction recovery

See also: [recovery-protocol.md](recovery-protocol.md) (dirty worktree / mixed-issue stash recovery).

After context loss or session restart:

0. On `state_store: branch`, restore state first: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/state-branch.ts pull`
   (`state-branch.md`). A fresh machine has no `.blackhole/` until this runs.
1. Read `campaign-checkpoint.md` if present; else infer from `queue.json`
2. Run forge sync (`forge-sync.md`)
3. Validate queue + ledger with `validateStateWrite()` (see § Write order above — never `jq empty`)
4. Resume issues at their `phase` — do not re-spawn completed work. The forge sync of step 2 already freed the entries whose worker was lost (`forge-sync.md` step 5): they are `ready` with their phase and branch
4b. If an in-flight issue has an associated `wt-<issue>` (or, under `route.worker_isolation`, the isolation worktree its checkpoint Notes record: `phase-implement.md` § Blocked worktrees) and the worktree is dirty (or stash contains recovery tags), **pause implementer respawn** and follow [recovery-protocol.md](recovery-protocol.md) before continuing
5. Increment `orchestrator_turn_id` on first post-recovery turn

## Harness-native resume (Pattern C)

On a harness offering a native run journal or `resumeFromRunId`-style mechanism (see
[claude-code-native.md](claude-code-native.md) § Resume path), that journal is a **supplementary**
crash-recovery layer for the background-safe fan-out phase only. It never substitutes for this
file's cross-harness SSOT: `.blackhole/campaign-checkpoint.md` plus `queue.json` and
`findings-ledger.json` remain the source of truth for resume regardless of harness or pattern.
Resuming from a harness journal still requires re-validating those files (`validateStateWrite()` +
phase inference per § Compaction recovery above) before continuing.

## Fields

| Field | Location | Description |
|-------|----------|-------------|
| `orchestrator_turn_id` | checkpoint frontmatter | Monotonic turn counter |
| `last_completed_phase` | checkpoint frontmatter | Last phase fully completed for primary in-flight issue |
| `review_iteration` | `queue.json` issues.* | Per-issue review loop counter |
| `in_flight_workers` | checkpoint body | Active worker spawns for resume |
| `## Headline` | checkpoint body | One sentence on where the run stands, rewritten every checkpoint; the status page leads with it (`status-page.md` § What the orchestrator records). Absent ⇒ the page generates one from the counts |
| `## Blocking the run` | checkpoint body | One line per thing holding the run back, rewritten every checkpoint; `none` when nothing does. Absent ⇒ the page lists the failing or conflicting PRs and the largest blocked reason classes |
| `stopped_by` | checkpoint frontmatter | Who requested the stop — `user` \| `usage` (the spawn-round usage gate, `phase-stop.md` § Usage stop) \| `null` (`phase-stop.md`) |
| `stop_kind` | checkpoint frontmatter | `drained` \| `killed` \| `flushed` (issue #492) \| `null` — which `phase-stop.md` tier ran; `flushed` (issue #492) is emitted per that file's `stop --now` tier step 6 priority rule |
| `wake_at` | checkpoint frontmatter | Epoch seconds the campaign resumes after a usage stop — the usage verdict's `wake_at`; `null` otherwise, and for `STOP-CAMPAIGN`. A turn before it spawns nothing; the first round that spawns again clears it with `stopped_by` and `stop_kind` (`orchestrator-runtime.md` § Session resume & recovery step 7) |
| `worker_state` | `## In-flight workers` row, stop-event-only | `drained` \| `flushed` (issue #492) \| `killed` — tags a stopped worker's row before removal per `phase-stop.md`'s § `stop --now` tier step 3 (`flushed`, issue #492) and § `--abandon` tier (`killed`); absent on a normal turn's rows |

## Failed-Approaches Log

Durable record of **Permanent**-classified failures (`orchestrator-runtime.md` § Error
Classification — sole taxonomy, not restated here), so a resumed campaign never
re-attempts a known dead end on the same issue.

```markdown
## Failed Approaches

- #298 | turn 14 | Tried: patched `db/client.ts` retry wrapper directly | Why it failed:
  root cause was a stale connection pool, not a missing retry — fix reverted | Class: Permanent
```

### Field rules

| Field | Description |
|-------|-------------|
| Issue ref | `#N` — the issue this attempt was made on |
| Turn id | `orchestrator_turn_id` at the time the attempt was recorded |
| What was tried | One-line summary of the approach attempted |
| Why it failed | One-line root cause, not a symptom restatement |
| Classification | `Transient` \| `Permanent` \| `Partial` — always `Permanent` per the append rule above (Transient/Partial failures resolve via retry/resume, not a log entry) |

**Append-only**: entries are never edited or removed once written — only appended, one
bullet per Permanent-classified failure.

**Non-goal for this issue**: `planner.md`/`implementer.md` are not Touch-Paths here, so
neither agent definition reads this log directly. Consumption on retry is wired at the
orchestrator's prompt-construction step only (`orchestrator-runtime.md` § Error Classification) —
the orchestrator includes an issue's existing entries verbatim in the next
`planner`/`implementer` respawn prompt's Objective field.

## Blocked-Iteration Counter

Per-issue counter tracked in `campaign-checkpoint.md` body, complementing the
Failed-Approaches Log above: incremented once per orchestrator turn an issue's `status`
remains `blocked` with no transition since the prior turn; reset to `0` the moment
`status` leaves `blocked`. Exception: an `environmental_blocker` return leaves the entry `ready`
for a retry, so it is counted per return (+1 each) and reset by any other return. See `orchestrator.md` § Human-in-the-Loop (HITL) & Blocker
Gating, "Blocked-Iteration Escalation" for the count-`3` escalation rule this counter
feeds — reusing `queue.json`'s existing free-form `notes` field
(`blocked-escalated:<Transient|Permanent|Partial>:<short-reason>`), no new schema field.

## Session handoff

Coordinator/orchestrator session handoff MUST include:

```
CHECKPOINT: turn <N> | in-flight: #<issues> | LEDGER OPEN: <count>
```

Optional trailing segment, appended only when one or more issues escalated at
Blocked-Iteration count 3 this turn (`orchestrator.md` § HITL, "Blocked-Iteration
Escalation") — omitted entirely otherwise, backward-compatible with the three-field line
above:

```
CHECKPOINT: turn <N> | in-flight: #<issues> | LEDGER OPEN: <count> | BLOCKED-ESCALATED: #<issue>[,#<issue>...]
```

A `batch` / `initiative` session also writes `.blackhole/session-handoff.json` when the lot is
delivered, the 5h×85% guardrail is reached, or the lot stalls
(`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/session-lot.ts handoff --lead <n> --started-at <iso> --write`,
`orchestrator-session.md`). The next session continues the same lot from that file unless `next`
is `deliver`.
<!-- GENERATED by scripts/build.ts from src/references/checkpoint-protocol.md — do not hand-edit -->
