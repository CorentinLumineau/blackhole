---
issue: #478
plan_base_commit: c9fe01c
track: quick
task_type: feature
threat_screen_passed: null
ui_gate: null
rulings_checked_at: 4
---

# Plan - Issue #478

## Objective

Ship `stop` as a first-class row in `SKILL.md` § Modes, backed by a new
`src/references/phase-stop.md` playbook, with exactly **two** tiers: `stop` (drain, default —
stop dispatching new work, let every in-flight worker return naturally, triage and persist as
normal, checkpoint, report) and `stop --abandon` (explicit opt-in hard kill — today's improvised
behavior, made explicit, with a mandatory reset + worktree dirty-check + `recovery-protocol.md`
§9 drift-heal pass before returning). No new signalling channel — `stop` dispatches through the
exact same chat-relay/mode-trigger machinery `run`/`status`/`handle #N` already use. `stop --now`
(#479, leg B) is out of scope and stays blocked on this issue; the checkpoint's reserved
`flushed` value is not invented here.

The plan additionally resolves a real naming collision discovered while grounding this issue:
`src/references/multitask-mode.md` and `src/agents/coordinator.md` already contain an ambiguous
"stop now" phrase mapping to `interrupt: true` (today's hard-kill), which would collide with
leg B's future `stop --now` (partial-flush, not a kill) the moment #479 ships. Both call sites
are corrected to point at the `--abandon` tier by name instead.

**Pareto gate**: Gain 8 (high — the 2026-08-06 incident discarded two in-flight agent fleets and
manufactured queue drift by construction; this closes a real, observed data-loss class on the
control surface every campaign run depends on). Effort 4 (small — six documentation-surface
edits plus one new playbook file and one new verify-script check pair, all `src/`/`scripts/`
prompt/protocol text, no runtime execution engine to build). Priority = 8 × (11 − 4) = **56** ≥
30. Passes the gate with margin; proceeding.

**Grounding note**: `.blackhole/campaign-checkpoint.md` (turn 2, on disk) already demonstrates the
target drain semantics live under Pattern C — "Pacing directive — DRAIN, no new dispatch" — and
explicitly says this "works only because the orchestrator is holding the barrier in the
foreground... It is the same semantics #478 will make a first-class mode." That checkpoint file
already carries informal `stopped_by`/`stop_kind` frontmatter fields (currently `null`); this
plan formalizes those exact field names in `checkpoint-protocol.md` rather than inventing new
ones, since they are already load-bearing on disk.

## Touch-Paths

- `src/SKILL.md`
- `src/references/phase-stop.md` (new)
- `src/references/checkpoint-protocol.md`
- `src/references/multitask-mode.md`
- `src/agents/coordinator.md`
- `src/agents/orchestrator.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts` (compiled output of the six
  source files above — do not hand-enumerate or hand-edit the generated trees)
- `scripts/checks/stop-mode.check.ts` (new) — not a build source, no dist-tree fan-out
- `scripts/verify.stop-mode.test.ts` (new) — not a build source, no dist-tree fan-out

Explicitly excluded (leg B, #479, blocked on this issue): `src/references/orchestrator-dispatch.md`
signalling-channel design, `worker-schemas.md` partial-return status, and any `flushed`
checkpoint value. This plan reserves the field name only; it does not populate it.

## Critical Files

| File | Why it is critical |
|---|---|
| `src/references/checkpoint-protocol.md` | Resume-correctness SSOT. A malformed template edit corrupts every future orchestrator/coordinator resume, not just this feature — and `checks/checkpoint.check.ts`'s `V-CHECKPOINT-01` parses this exact fenced block. |
| `src/SKILL.md` | Entry-point dispatch table. A malformed Modes row breaks mode routing for every user session, not just `stop`. |
| `src/references/recovery-protocol.md` | **Read-only reference for this issue** — §9 (drift heal) and §2/§4/§5 (dirty-worktree decision tree) are cited by reference from `phase-stop.md`, never restated (`V-DRY-01`). Do not edit; a restated copy here would immediately drift from the source. |
| `src/agents/coordinator.md` / `src/references/multitask-mode.md` | Govern the `interrupt: true` decision — the exact mechanism that hard-killed two in-flight fleets on 2026-08-06. An imprecise edit here reintroduces the bug this issue exists to close. |

## Codebase Conventions

| Touchpoint | Convention | Source |
|---|---|---|
| Reference-file "owning playbook" pattern | An agent `.md` file (`orchestrator.md`) carries only a `## <Topic>` heading + one-line pointer to the reference file that owns the actual procedure — never inlines it (extension-tax: a numbered `SKILL.md` step or agent-file section must not absorb a multi-step playbook). `phase-stop.md` follows the exact shape of the existing five phase playbooks (`phase-handle.md` … `phase-loop.md`) and the existing pointer sections in `orchestrator.md` (e.g. `## Background worker barrier`, `## Brainstorm dispatch precedence`). | `src/agents/orchestrator.md` lines 73-77 (existing `## Background worker barrier` pointer); `SKILL.md` § Five-phase lifecycle table |
| `checks/*.check.ts` + `verify.<name>.test.ts` pairing | Pure exported functions plus a `runChecks(): CheckResult[]` entrypoint, glob-discovered by `scripts/verify.ts` (sorted) — no manual registration needed. `check-utils.ts`'s `read()`/`CheckResult` are reused, never re-implemented (`V-INT-02`). Internal check `id`s (`V-CHECKPOINT-01`, `V-GROUND-01`) are a **separate namespace** from both the `blackhole-vcodes.md` ledger table (campaign-finding V-codes, ground-truth-row-counted) and the `campaign-audit` F-code table — this plan's new ids (`V-STOP-01`, `V-STOP-02`) follow the same infra-check convention as `V-CHECKPOINT-01` and require **no** `facts.ts` bump. | `scripts/checks/checkpoint.check.ts`, `scripts/verify.checkpoint.test.ts`, `scripts/verify.ts` (glob-discovery comment) |
| Checkpoint fenced-template convention | New frontmatter/row fields must live **inside** the same ` ```markdown ` fenced block in `checkpoint-protocol.md` § Checkpoint template — `checks/checkpoint.check.ts`'s `extractCheckpointTemplateKeys` parses that exact fence and only asserts its 3 pre-existing required keys are present (`.includes`, not exact-set equality), so additive fields are non-breaking by construction. | `scripts/checks/checkpoint.check.ts` lines 7-18 |
| `campaign-audit` F-code table for read-only protocol conformance | New protocol invariants that should be auditable independent of a live campaign run get one row in `SKILL.md` § Campaign audit mode's F-code table, in the existing `F-<AREA>-NN | Check description` shape (e.g. `F-DRIFT-01`, `F-HUNT-01`) — this is a distinct, lighter-weight surface than a `blackhole-vcodes.md` ledger V-code and does not require one. | `SKILL.md` § Campaign audit mode |
| Single-writer invariant | `queue.json`/`findings-ledger.json` mutations are orchestrator-only, serialized, never a worker/subprocess direct write. The `--abandon` tier's direct in-flight→ready reset (Task 3 below) is performed by the orchestrator itself as part of its own turn — never delegated to a spawned worker — consistent with the existing invariant. | `src/references/blackhole-state.md` § Single-writer invariant |
| Drift-heal-by-reference | An existing procedure is cited by section number (`recovery-protocol.md` §9, §2, §4, §5), never copy-pasted into a second file (`V-DRY-01`). `phase-stop.md` follows the same by-reference discipline `merge-gate.md` and `orchestrator-runtime.md` already use for `recovery-protocol.md` §9. | `src/references/orchestrator-runtime.md` § Session resume & recovery, item 1; `src/references/merge-gate.md` § 1 |

## Task Breakdown

- [ ] **Task 0 — TDD Baseline Verification**: run `bun run scripts/verify.ts` to capture the green
  baseline before any edit (resource-frugal gate first: `free -m` MemAvailable ≥ 2500MB and
  `load1 / nproc` < 1.0 — scoped `bun run scripts/verify.ts`, not the full `bun test` suite, is
  cheap enough to run under the ≥2500MB tier; escalate to the ≥3500MB / <1.0 tier only if a full
  `bun test` pass is also needed this session). — **AC**: `verify.ts` pass/fail output quoted in
  the completion evidence, including the current `V-CHECKPOINT-01` result line.

- [ ] **Task 1 — `SKILL.md` § Modes**: add two rows to the Modes table — `stop` (drain, default)
  with trigger keywords `stop`, `pause`, `drain the campaign`, "Who runs it" = "Orchestrator
  (foreground, Pattern C/A) or Coordinator relay → orchestrator (Pattern B) — see
  `phase-stop.md`"; and `stop --abandon` with trigger keywords `stop --abandon`, `abandon`,
  `kill`, `abort`, `force stop`, "Who runs it" = "Orchestrator/Coordinator, explicit opt-in only
  — see `phase-stop.md`". Add one `F-STOP-01` row to the Campaign audit mode F-code table:
  "queue.json contains no `in-flight` entry naming a worker outside the currently-running set
  (`scripts/checks/stop-mode.check.ts`'s `assertNoOrphanedInFlight`, exercised via `bun run
  verify`)". — **AC**: `grep -c '| \`stop\` (drain' src/SKILL.md` and `grep -c '| \`stop
  --abandon\`' src/SKILL.md` both return `1`; `grep -c 'phase-stop.md' src/SKILL.md` returns
  `≥2` (Modes table + F-code table or Rules references); `grep -c 'F-STOP-01' src/SKILL.md`
  returns `1`.

- [ ] **Task 2 — create `src/references/phase-stop.md`**: new playbook per the design excerpt
  below (§ phase-stop.md — design). — **AC**: file exists; contains a `## Exit Invariants`
  section with exactly 6 `- [ ]` checklist items whose text matches #476's six invariants
  verbatim (case-insensitive substring match per item is sufficient); contains the literal
  string `recovery-protocol.md` §9 at least once and does **not** contain the literal string
  `Clear stale` (recovery-protocol.md §9.3 step 1's opening words) anywhere — proves the drift
  algorithm is cited, not restated; contains both a `### Pattern B` and a `### Pattern C` (or
  `Pattern C / Pattern A`) heading; contains the sentence "flushed" is reserved for #479 (or
  equivalent, must include both the literal string `flushed` and `#479` in the same paragraph).

- [ ] **Task 3 — `checkpoint-protocol.md` field additions**: inside the existing ` ```markdown `
  fenced § Checkpoint template block, add `stopped_by: null` and `stop_kind: null` immediately
  after `last_completed_phase: review`. Extend the `## In-flight workers` row-format example and
  its surrounding prose with an optional trailing `worker_state: drained | killed` tag (present
  only during/after a stop event; absent on a normal turn's rows — non-breaking). Add three rows
  to § Fields: `stopped_by` (checkpoint frontmatter, who requested the stop — `user` \| `null`),
  `stop_kind` (checkpoint frontmatter, `drained` \| `killed` \| `null`), `worker_state` (`##
  In-flight workers` row, `drained` \| `killed`, stop-event-only). Add one sentence reserving
  `flushed` as a future `stop_kind`/`worker_state` value for #479 — not valid output of this
  issue's implementation. — **AC**: `grep -c 'stopped_by' src/references/checkpoint-protocol.md`
  and `grep -c 'stop_kind' src/references/checkpoint-protocol.md` and `grep -c 'worker_state'
  src/references/checkpoint-protocol.md` each return `≥2` (template + Fields table, at minimum);
  `grep -c 'flushed' src/references/checkpoint-protocol.md` returns `≥1` and the matched line(s)
  also contain `#479`; the existing `V-CHECKPOINT-01` check still passes unmodified (Task 8 AC).

- [ ] **Task 4 — fix the "stop now" naming collision in `multitask-mode.md`**: replace the
  `## Coordinator MUST NOT` bullet `Use interrupt: true except user "stop now" or safety-critical
  policy` with a version that names the `--abandon` tier explicitly and points to `phase-stop.md`
  instead of restating trigger keywords (`V-DRY-01` — `SKILL.md` is the canonical keyword
  listing). — **AC**: `grep -c '"stop now"' src/references/multitask-mode.md` returns `0`;
  `grep -c -- '--abandon' src/references/multitask-mode.md` returns `≥1`; `grep -c
  'phase-stop.md' src/references/multitask-mode.md` returns `≥1`.

- [ ] **Task 5 — fix the same collision plus the `pause`/abandon conflation in
  `coordinator.md`**: replace the `## Interrupt & Management Policy` bullet `Only trigger
  interrupt: true if the user explicitly demands "stop now", "abort", or "pause execution"` —
  note this bullet currently lists "pause execution" as a **hard-kill** trigger, which is
  backwards from this issue's tier design (`pause` is a drain-tier keyword, never abandon) —
  with a version naming the `--abandon` tier explicitly, dropping "pause execution" from the
  hard-kill trigger set, and pointing to `phase-stop.md`. — **AC**: `grep -c '"stop now"'
  src/agents/coordinator.md` returns `0`; `grep -c '"pause execution"' src/agents/coordinator.md`
  returns `0`; `grep -c -- '--abandon' src/agents/coordinator.md` returns `≥1`; `grep -c
  'phase-stop.md' src/agents/coordinator.md` returns `≥1`.

- [ ] **Task 6 — `orchestrator.md` pointer section**: add a `## Stop mode` section, placed
  immediately after the existing `## Background worker barrier (Cursor / Pattern B)` section,
  containing only a one-line pointer to `phase-stop.md` (same shape as the existing pointer
  sections in this file — no inlined procedure). — **AC**: `grep -c '^## Stop mode$'
  src/agents/orchestrator.md` returns `1`; the line immediately following that heading (within 3
  lines) contains `phase-stop.md`.

- [ ] **Task 7 — `scripts/checks/stop-mode.check.ts`**: implement `assertNoOrphanedInFlight`
  (pure function, `V-STOP-01`) and `checkStopModeWiring`/`runChecks` (static conformance,
  `V-STOP-02`) per the design excerpt below. — **AC**: file exports `assertNoOrphanedInFlight`,
  `checkStopModeWiring`, and `runChecks`; `runChecks()` returns exactly one `CheckResult` with
  `id: 'V-STOP-02'`.

- [ ] **Task 8 — `scripts/verify.stop-mode.test.ts`**: unit tests for `assertNoOrphanedInFlight`
  (zero-in-flight pass case, matched-worker pass case, orphaned-entry fail case naming the
  offending `#issue`/worker in `detail`) plus `runChecks()` against the real tree (exactly one
  result, `id: 'V-STOP-02'`, `ok: true` once Tasks 1-6 land). Also re-run
  `scripts/verify.checkpoint.test.ts` to confirm Task 3's additive fields did not regress
  `V-CHECKPOINT-01`. — **AC**: `bun test scripts/verify.stop-mode.test.ts
  scripts/verify.checkpoint.test.ts` (scoped run, per resource-frugal gate — check `free -m`
  ≥2500MB and `load1/nproc` <1.0 immediately before this single invocation) exits `0`; full
  output quoted in the completion evidence.

- [ ] **Task 9 — rebuild dist trees**: run `bun run build` so the six source edits propagate to
  every generated target declared in `scripts/lib/build/targets.ts`. — **AC**: `git status
  --porcelain` after the build shows changes only under this plan's Touch-Paths (source files +
  their declared generated trees) — no file outside this plan's scope is modified (`V-SCOPE-02`).

- [ ] **Task 10 — Verify Integrity**: run `bun run scripts/verify.ts` end-to-end one final time
  (resource-frugal gate first, same as Task 0). — **AC**: exits `0`; output (or the relevant
  pass/fail summary) quoted in the completion evidence.

### `phase-stop.md` — design (content for the new file)

```markdown
# Phase — Stop

Binding playbook for the `stop` mode (`SKILL.md` § Modes). Owns the drain sequence and the
`--abandon` tier so neither is inlined as a `SKILL.md` god-step (extension-tax).

## Two tiers — nothing more, nothing less

| Tier | Trigger keywords | Behavior |
|------|-------------------|----------|
| `stop` (drain, **default**) | `stop`, `pause`, `drain the campaign` | Stop dispatching new work. Let every in-flight worker run to its natural return. Persist returns exactly as a normal turn would. Checkpoint, then report. |
| `stop --abandon` | `stop --abandon`, `abandon`, `kill`, `abort`, `force stop` — **never** a bare "stop now" (reserved: #479's future `stop --now` partial-flush tier is a different mechanism entirely; see Design Decision below) | Kill every in-flight worker immediately (today's improvised behavior, now explicit and opt-in only). Reset each killed worker's queue entry, run the worktree dirty-check, run drift heal, checkpoint, report. |

No third tier ships here. `stop --now` (partial-result flush) is #479, blocked on this issue.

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

## `--abandon` tier — sequence

1. **Kill** every worker in `## In-flight workers` (today's mechanism — `interrupt: true` /
   harness-equivalent hard stop). Only this tier may do so.
2. **Reset, don't drift** — for each just-killed worker's issue, set `queue.json` `status` back
   to `ready` (or `blocked` with `notes: recovery-needed` if step 3 finds a dirty worktree) and
   remove its row from `## In-flight workers`. This is a direct action the stop procedure
   performs itself — the orchestrator already knows no worker is running. It is not the
   `recovery-protocol.md` §9 drift-detection case: §9 detects a worker that finished silently and
   left an artifact; an abandoned worker leaves no artifact to detect.
3. **Worktree dirty-check** — for every affected worktree, run `recovery-protocol.md` §2
   detection and, if dirty, its §4 decision tree **by reference** (do not restate abort/split/
   cherry-pick here). Never silently discard a dirty worktree.
4. **Drift heal pass** — run `recovery-protocol.md` §9 **by reference** across all in-flight
   issues (not only the ones just killed) as a general consistency sweep.
5. **Terminate side-processes** — the memory watchdog, via the variable-indirection form so
   `pkill` never kills its own wrapper shell (`resource-frugal-testing.md` § Watchdog).
6. **Checkpoint**: `stopped_by: user`, `stop_kind: killed`; tag each reset worker's former
   `## In-flight workers` row `worker_state: killed` in the checkpoint Notes before removal, so
   the resume report names what was discarded (mirrors #476's evidence table).
7. **Run the Exit Invariants checklist** (below), then report.

## Exit Invariants (verbatim from #476 — every tier)

- [ ] No `queue.json` entry left `in-flight` naming a worker that is not running (drain tier:
  satisfied by construction via step 3 above; `--abandon` tier: satisfied by step 2's direct
  reset, cross-checked by step 4's `recovery-protocol.md` §9 drift-heal pass — cited, never
  restated)
- [ ] Every worker return received before the boundary is persisted to the ledger — the
  never-drop rule does not suspend during a stop
- [ ] `.blackhole/campaign-checkpoint.md` written per `checkpoint-protocol.md`, naming what was
  in flight, what was killed vs drained, and what the next dispatch should be
- [ ] Every worktree's branch has all commits pushed to its PR branch; any dirty worktree is
  reported by path, never silently left
- [ ] Background side-processes (the memory watchdog) are terminated, using the
  variable-indirection form so `pkill` does not kill its own wrapper shell
- [ ] The report states the exact command to resume and what will happen first

## Checkpoint fields this mode owns

See `checkpoint-protocol.md` § Fields: `stopped_by`, `stop_kind` (frontmatter), `worker_state`
(per-row, `## In-flight workers`). `stop_kind` values: `drained` | `killed` | `null`.
**`flushed` is reserved for #479 (leg B) — do not emit it from this issue's implementation.**

## Non-goal

No new signalling channel. `stop` dispatches through the exact same chat-relay/mode-trigger
machinery as `run`, `status`, `handle #N`, etc. (`SKILL.md` § Modes). Asking a *running* worker
to return early with a partial result is #479's job, not this one's.
```

### `scripts/checks/stop-mode.check.ts` — design

```typescript
import { read, type CheckResult } from './check-utils.ts';

export type InFlightEntry = { issue: string | number; worker: string };

// V-STOP-01: pure invariant — no in-flight entry names a worker outside the running set.
export const assertNoOrphanedInFlight = (
  inFlight: InFlightEntry[],
  runningWorkerIds: string[]
): CheckResult => {
  const running = new Set(runningWorkerIds);
  const orphans = inFlight.filter((e) => !running.has(e.worker));
  if (orphans.length) {
    return {
      id: 'V-STOP-01',
      ok: false,
      detail: orphans.map((o) => `#${o.issue} names ${o.worker} (not running)`).join('; '),
    };
  }
  return { id: 'V-STOP-01', ok: true };
};

// V-STOP-02: static conformance — SKILL.md cites phase-stop.md; phase-stop.md cites
// recovery-protocol.md §9 by reference (never restates its heal-actions steps);
// checkpoint-protocol.md declares the three fields this mode owns; `flushed` (if present at all)
// only appears inside the explicit leg-B reservation sentence.
export const checkStopModeWiring = (): CheckResult => {
  const skill = read('src/SKILL.md');
  const phaseStop = read('src/references/phase-stop.md');
  const checkpoint = read('src/references/checkpoint-protocol.md');
  const errors: string[] = [];

  if (!skill.includes('phase-stop.md')) errors.push('SKILL.md missing phase-stop.md citation');
  if (!phaseStop.includes('recovery-protocol.md') || !phaseStop.includes('§9')) {
    errors.push('phase-stop.md missing recovery-protocol.md §9 citation');
  }
  if (phaseStop.includes('Clear stale')) {
    errors.push('phase-stop.md restates §9.3 heal-actions steps instead of citing by reference');
  }
  for (const field of ['stopped_by', 'stop_kind', 'worker_state']) {
    if (!checkpoint.includes(field)) errors.push(`checkpoint-protocol.md missing ${field} field`);
  }
  if (checkpoint.includes('flushed') && !/flushed[\s\S]{0,80}#479/.test(checkpoint)) {
    errors.push('checkpoint-protocol.md emits `flushed` without the leg-B reservation note');
  }

  if (errors.length) return { id: 'V-STOP-02', ok: false, detail: errors.join('; ') };
  return { id: 'V-STOP-02', ok: true };
};

export const runChecks = (): CheckResult[] => [checkStopModeWiring()];
```

Implementer has latitude on exact prose wording in `phase-stop.md`/the edited files as long as
every Task AC above holds — the excerpts here are a concrete baseline, not a byte-for-byte
mandate.

## Design Decisions

1. **Both patterns, not one, and they are genuinely different.** Pattern C/A's drain is "hold the
   in-turn barrier one extra beat, then stop dispatching" — already proven live in
   `.blackhole/campaign-checkpoint.md` turn 2. Pattern B's drain cannot use the same mechanism
   because the coordinator has no way to interject into an already-running background turn — it
   must wait for the orchestrator's own barrier + triage + checkpoint to complete and deliver
   `stop` as the *next* resume input, which the orchestrator then treats as "finalize, don't
   dispatch." Scoping this plan to Pattern C only (as the grounding evidence alone might suggest)
   would ship a mode that silently doesn't work on Cursor/OpenCode, which is exactly the kind of
   gap this issue exists to close.
2. **`--abandon`'s drift-heal is two mechanisms, not one, reused correctly.**
   `recovery-protocol.md` §9 is a *detection-then-advance* algorithm for a worker that finished
   silently and left an artifact the orchestrator hasn't triaged yet. A killed worker leaves no
   artifact — §9's own detection table (§9.2) would find nothing to heal. So the abandon tier
   performs a direct reset itself (Task 3, step 2) as the primary invariant-restoring action, and
   still runs §9 afterward as a general consistency sweep per the issue's explicit AC wording
   ("must still run drift heal before returning") — not because §9 is the mechanism that fixes
   the killed worker's own row, but because a stop event is exactly the moment to also catch any
   *other* issue that drifted independently. Citing §9 without performing the direct reset first
   would leave exit invariant #1 unsatisfied for the very workers this tier just killed.
3. **`worker_state` is additive and stop-event-scoped, not a new per-turn field.** A drained
   worker's row is already removed from `## In-flight workers` by the pre-existing normal-triage
   path — nothing new to mark. Only a killed worker's row needs the tag, and only transiently
   (in checkpoint Notes, before removal), so normal-turn checkpoints are untouched by this
   change — `V-CHECKPOINT-01`'s existing required-key check (3 keys, `.includes` not
   exact-match) is unaffected.
4. **The "stop now" / "pause execution" fixes are in-scope, not scope creep.** Both phrases
   already exist in `multitask-mode.md` and `coordinator.md` and directly govern the
   `interrupt: true` decision — the precise mechanism that caused the 2026-08-06 incident. Leaving
   them as-is would (a) collide with #479's future `stop --now` naming the moment that issue
   ships, and (b) keep "pause execution" wired to a hard kill, which is backwards from this
   issue's own tier design (`pause` → drain). Both are corrected as part of "stop mode
   definition" per this issue's own Scope § In line.
5. **No ledger V-code, no `facts.ts` bump.** `V-STOP-01`/`V-STOP-02` are internal `verify.ts`
   infra-check ids (same namespace as the pre-existing `V-CHECKPOINT-01`, `V-GROUND-01`), not
   `blackhole-vcodes.md` ledger rows — so no `VCODE_TABLE_ROW_COUNT` edit is required
   (`V-KISS-01`/`V-YAGNI-01`: this issue does not need a new campaign-finding V-code to satisfy
   its own AC; a lighter `campaign-audit` F-code row does the auditing job).
6. **No new signalling channel, confirmed against the codebase, not just asserted.** The chat
   message that carries "stop" flows through the identical relay path every other mode trigger
   already uses (`SKILL.md` § Modes; `multitask-mode.md` § Coordinator MUST). This plan adds zero
   new IPC/notification/polling mechanism, consistent with issue #478's own framing ("using only
   existing machinery") and distinct from #479, which explicitly does need one.

## References

- Issue #478 (this plan) and its parent #476 (owner problem statement, verbatim quote, six exit
  invariants) — `gh issue view 478`, `gh issue view 476`.
- Sibling issue #479 (leg B, blocked on this issue) — confirms the `flushed` reservation and the
  "no new signalling channel here" scope boundary — `gh issue view 479`.
- Routing decision R-00012 (`.blackhole/campaign-checkpoint.md` turn 2 table): all confidences
  ≥70, `plan_mode: quick`, `needs_design: false`, `needs_split: false`,
  `security_review_required: false`, `docs_impact: true` (routing signal only — `docs_governance`
  is absent in `.blackhole/config.json`, so the Quick Track Documentation Impact section is
  correctly omitted per `planner.md` § 1 Quick Track / `plan-template.md`).
- Grounding evidence: `.blackhole/campaign-checkpoint.md` turn 2 — "Pacing directive — DRAIN, no
  new dispatch" section and its pre-existing `stopped_by`/`stop_kind` frontmatter fields.
- `src/references/orchestrator-runtime.md` § Background worker barrier, § Error Classification,
  § Session resume & recovery.
- `src/references/recovery-protocol.md` §2, §4, §5, §9 (cited by reference throughout
  `phase-stop.md`, never restated — `V-DRY-01`).
- `src/references/multitask-mode.md` § Coordinator flow, § Cursor Pattern B, § Coordinator MUST /
  MUST NOT (source of the "stop now" collision fixed by Task 4).
- `src/references/claude-code-native.md` § Two-tier gate topology, § Per-harness mapping appendix.
- `src/references/checkpoint-protocol.md` § Checkpoint template, § Fields, § Write order.
- `src/references/blackhole-state.md` § Single-writer invariant.
- `documentation/reference/product-principles.md` (`rulings_revision: 4` at plan time) — R-001,
  R-002, R-003 reviewed; none conflict with this plan (see Ruling check below).
- Precedent for plan density/style on a protocol-surface quick-track issue:
  `.blackhole/plans/issue-448.md`.

### Ruling check (rulings_revision 4)

- **R-001** (documentation-integration floor): this diff touches `src/` protocol/prompt files,
  not the `documentation/` tree — no conflict.
- **R-002** (`merge_mode` no default): unrelated surface — no conflict.
- **R-003** (decision gates carry an executive summary): this issue adds no new `AskQuestion`
  gate — `stop` is a user-issued command relayed through existing machinery, not a system-posed
  question — no conflict. `ruling_conflicts: []`.
