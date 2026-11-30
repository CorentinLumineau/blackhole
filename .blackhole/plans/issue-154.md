---
issue: #154
plan_base_commit: ad10e424
track: design
route:
  needs_design: true
  task_type: feature
---

# Design Note - Issue #154

## Requirements Framing

**Problem:** Cursor Pattern B (coordinator → background orchestrator → background workers) still depends on a human or attentive coordinator session to resume the outer loop after the orchestrator ends a turn, even though #151/#157 fixed the inner loop with an in-turn worker barrier. When the orchestrator correctly ends its turn with campaign work remaining, the coordinator has already ended its turn and nothing mechanically wakes it — the campaign idles until the user chats.

**Router classification:** `task_type: feature`, `needs_design: true`. This is **Option 3** from #151 — a Cursor `SubagentStop` hook sibling to the merged barrier fix, not a replacement for it.

**In scope (issue AC):**

1. Design note: which agent the hook may legally wake without violating Pattern B role separation.
2. No resume while queue is user-blocked (`awaiting-user-*`, `awaiting-plan-*`, `awaiting-design-*`, `status: blocked` with user gates).
3. Deduped resumes when multiple subagents stop in the same window.
4. Install path documented next to existing `subagent-stop-validate.json`.
5. Manual test script / runbook for invest-style WAVE spawn.

**Out of scope:** forge sync, native `/goal` loop inside Cursor, replacing #151 barrier semantics, full #153 stale-row recovery (may consume the same artifact).

**Relationship to merged #151:** Inner-loop continuity stays with orchestrator in-turn `Await` barrier. #154 automates only the **outer loop** (coordinator → resume orchestrator) and optional **stale-barrier file signaling** when workers land artifacts after a protocol violation.

---

## Options + Trade-off Matrix

| Option | Summary | Complexity | Risk | Effort | Reversibility | Consistency |
|--------|---------|------------|------|--------|---------------|-------------|
| **A — `followup_message` on every campaign `subagentStop`** | Worker + orchestrator stops emit Cursor `followup_message` to parent (worker→orchestrator, orchestrator→coordinator) based on live queue/checkpoint reads | Medium | **High** — fights #151 barrier; worker followups target ended orchestrator sessions; races with validate hook | M | Easy | **Poor** — contradicts `worker-schemas.md` / `multitask-mode.md` barrier contract |
| **B — File-only `resume-request.json`** | Hook writes `.blackhole/resume-request.json`; coordinator honors on next activation; no stdout injection | Low | Medium — silent stall if coordinator never re-activates without user | M | Easy | **Strong** — extends `.blackhole/*` SSOT |
| **C — Hybrid (chosen)** | **SSOT file** for intent + dedup; **`followup_message` doorbell only on `orchestrator` stop** to wake coordinator; worker stops may **file-only** coalesce `stale_barrier` signal (no followup) | Medium | Low–Medium — bounded hook surface; explicit ordering with validate hook | M | Easy | **Strong** — complements #151, respects role separation |

### Chosen: **Option C — Hybrid resume bus**

**Rejected A** because per-worker `followup_message` reintroduces the false notification model #152 removed and cannot reach a dead orchestrator parent after a dirty turn-end.

**Rejected B alone** because it does not satisfy “auto-resume without user chat” unless paired with a minimal coordinator wake — file persistence without a doorbell still stalls when the user is absent.

**Chosen C** combines durable protocol state (Option B strength) with a single, role-correct Cursor transport hook (orchestrator → coordinator only).

---

## Adversarial Evaluation

### Attack angle (primary recommendation failure modes)

The initial draft targeted worker `subagentStop` → orchestrator `followup_message` as the inner-loop resume path. Critique correctly identified:

- **Redundant when #151 works:** orchestrator is already blocked on `Await`; injected followups risk duplicate triage or harness fight.
- **Dead when #151 fails:** orchestrator ended turn; worker followups cannot reactivate a barrier-owning session — the P0 stall class persists.
- **Dual-hook race:** validate (`failClosed: true`) and resume (`failClosed: false`) as separate entries with undefined ordering could nudge resume before JSON validation completes.
- **Stale reads:** hook may fire before checkpoint write order completes (`queue.json` → ledger → `campaign-checkpoint.md`).

**Revision:** drop worker→orchestrator `followup_message`. Worker stops may only upsert `resume-request.json` when detecting **stale barrier** (checkpoint `## In-flight workers` non-empty while worker artifacts satisfy gate) — file-only, no parent injection. Primary doorbell: **orchestrator `subagentStop` → coordinator `followup_message`**.

### Steelman angle (file-only signaling)

Option B’s strongest case: resume is **protocol continuation**, not IDE continuation. Atomic `.blackhole/resume-request.json` gives dedup, auditability, cross-harness reuse, and aligns coordinator’s read-only intake role. Critique accepted: **all campaign logic lives in the file**; `followup_message` becomes a dumb doorbell, not the decision engine.

**Revision adopted:** hook script always writes/merges `resume-request.json` first; stdout `followup_message` is emitted only for `orchestrator` stop when file write succeeds and user gates pass.

---

## Component Decomposition

```mermaid
flowchart TB
  subgraph cursor [Cursor Harness]
    SS[subagentStop event]
    VHook[validate hook failClosed]
    RHook[resume hook failOpen]
  end

  subgraph scripts [Repo scripts]
    VScript[validate-worker-json.ts --hook]
    RScript[campaign-resume-signal.ts --hook]
    Status[campaign-status.ts / bun run status]
  end

  subgraph ssot [".blackhole/* SSOT"]
    Q[queue.json]
    CP[campaign-checkpoint.md]
    RR[resume-request.json]
  end

  subgraph agents [Pattern B Agents]
    Coord[coordinator]
    Orch[orchestrator]
    Workers[router / planner / implementer / reviewer]
  end

  SS --> VHook --> VScript
  SS --> RHook --> RScript
  RScript --> Q
  RScript --> CP
  RScript --> RR
  RHook -->|followup_message orchestrator stop only| Coord
  Coord --> Status
  Coord -->|resume orchestrator interrupt false| Orch
  Orch --> Workers
```

| Component | Responsibility |
|-----------|----------------|
| `scripts/campaign-resume-signal.ts` | Parse hook stdin; evaluate resume gates; atomic upsert `resume-request.json`; optional stdout `followup_message` |
| `templates/hooks/subagent-stop-resume.json` | Install fragment for `.cursor/hooks.json` (sibling to validate) |
| `.cursor/hooks/` (consumer project) | Merged `hooks.json` entries; optional thin wrapper if needed |
| `src/references/worker-schemas.md` | Install docs, gate rules, role-separation contract, runbook |
| `coordinator` agent (future touch, out of band) | On activation: if `resume-request.json` pending → `bun run status` → resume orchestrator → ack file |

---

## Design Principles Validation

| Principle | Score | Justification |
|-----------|-------|---------------|
| SRP | ✓ | Validate hook validates JSON; resume hook signals continuity only |
| OCP/DIP | ~ | New script depends on queue/checkpoint shape but does not modify validate-worker-json |
| DRY | ✓ | Reuses `campaign-status.ts` parsing helpers (extract shared read functions) rather than duplicating jq |
| KISS | ✓ | One doorbell path; file SSOT; no worker followup injection |
| YAGNI | ✓ | No full `/goal` loop; no coordinator queue mutation from hook |
| Pattern check | ✓ | Extends existing SubagentStop template pattern from `subagent-stop-validate.json` |

---

## Refactoring Impact Analysis

| Consumer | Classification | Note |
|----------|----------------|------|
| `templates/hooks/subagent-stop-validate.json` | TRANSPARENT | Unchanged; resume entry appended after validate in merged `hooks.json` |
| `scripts/validate-worker-json.ts` | TRANSPARENT | No code change; document hook ordering in worker-schemas |
| `src/references/worker-schemas.md` | **BREAKING** (doc) | New § SubagentStop resume hook + `resume-request.json` schema |
| `src/references/campaign-prompt.md` | DEPRECATION | Add coordinator resume-request honor bullet (implementer follow-up; not in touch-paths this issue) |
| `src/agents/coordinator.md` | DEPRECATION | Add resume-request intake step (implementer follow-up) |
| `src/references/multitask-mode.md` | DEPRECATION | Cross-link optional auto-resume hook (implementer follow-up) |
| `scripts/campaign-status.ts` | TRANSPARENT | May export `readQueue`/`readCheckpoint` for hook reuse |
| `scripts/verify.ts` | DEPRECATION | Optional V-hook check for resume template presence |
| Consumer `.cursor/hooks.json` | **BREAKING** (install) | Manual merge of second hook fragment |
| `.blackhole/resume-request.json` | **BREAKING** (new artifact) | New protocol file; gitignored like queue |

---

## Resume contract (normative)

### Legal wake targets (Pattern B)

| Stopping agent | May emit `followup_message` to | Rationale |
|----------------|-------------------------------|-----------|
| `orchestrator` | **coordinator** (parent) only | Outer loop: coordinator resumes orchestrator per `multitask-mode.md` |
| `router` / `planner` / `implementer` / `reviewer` / `investigator` | **None** | Inner loop owned by orchestrator barrier (#151); file-only stale signal allowed |
| Any | **Never** orchestrator directly from hook | Would bypass coordinator tracking and risks double-spawn |

Hook **must not** mutate `queue.json`, `findings-ledger.json`, or plan files.

### Resume gates (all must pass)

1. `.blackhole/queue.json` exists and `jq empty` succeeds.
2. **Work remains:** at least one issue with `status: ready` OR `status: in-flight` OR checkpoint `## Ready set` non-empty OR checkpoint `## In-flight workers` non-empty.
3. **No user gate:** no issue has `notes` matching `awaiting-user`, `awaiting-plan`, or `awaiting-design`; no `status: blocked` with those note patterns.
4. **Orchestrator stop only for doorbell:** `followup_message` emitted only when `subagent_type` resolves to `orchestrator` (same resolution order as `validate-worker-json.ts`).
5. **Pass-through:** `status: error` or `aborted` on stopping agent → exit `0`, no resume (mirror validate hook).
6. **Non-campaign subagents:** exit `0`, no resume.

### `.blackhole/resume-request.json` schema (V-API-01 baseline)

```json
{
  "version": 1,
  "requested_at": "2026-07-09T12:00:00.000Z",
  "reason": "orchestrator_turn_complete",
  "target": "coordinator",
  "dedupe_key": "turn-12",
  "coalesce_until": "2026-07-09T12:00:05.000Z",
  "stopping_agent": "orchestrator",
  "queue_refreshed_at": "2026-07-09T11:59:00.000Z",
  "orchestrator_turn_id": 12
}
```

| Field | Values | Required |
|-------|--------|----------|
| `version` | `1` | yes |
| `requested_at` | ISO-8601 | yes |
| `reason` | `orchestrator_turn_complete` \| `stale_barrier` | yes |
| `target` | `coordinator` | yes |
| `dedupe_key` | string | yes — `turn-{id}` or `stale-wave-{turn}-{issue-set-hash}` |
| `coalesce_until` | ISO-8601 | yes — now + 5s; concurrent stops merge into one record |
| `stopping_agent` | agent role string | yes |
| `queue_refreshed_at` | string | yes |
| `orchestrator_turn_id` | number \| null | when checkpoint present |

**Write protocol:** read-modify-write via `.blackhole/resume-request.json.tmp` + `mv`. If existing record has `coalesce_until` in the future and same `dedupe_key`, refresh timestamp only (dedup). Coordinator **acks** by deleting the file or writing `{ "acked_at": ... }` after successful resume.

### Hook install (sibling to validate)

Merge **after** validate entry in `.cursor/hooks.json`:

```json
{
  "command": "bun run scripts/campaign-resume-signal.ts --hook",
  "matcher": "orchestrator|router|planner|implementer|reviewer|investigator",
  "failClosed": false,
  "loop_limit": 4
}
```

**Ordering rule:** validate hook entry **must** appear first in the `subagentStop` array so worker JSON is validated before resume file is written.

**Doorbell message (orchestrator stop only):**

```json
{
  "followup_message": "Blackhole: pending resume-request.json. Run coordinator turn flow — bun run status (full dashboard), then resume orchestrator with interrupt:false if work remains and queue is not user-blocked. Ack resume-request.json after resume."
}
```

### Fail-open behavior

- Any script error → log stderr, exit `0`, do not block IDE.
- Never set `failClosed: true` on resume hook.
- Exit codes: `0` = pass; `2` not used (reserve for future deny).

---

## Assumption Audit

| Assumption | Status | Note |
|------------|--------|------|
| Cursor delivers `followup_message` from orchestrator `subagentStop` to coordinator parent | ~ | Observed Pattern B spawn chain; not formally spec'd in-repo |
| Coordinator honors `followup_message` without user chat | ✓ | Documented `subagentStop` output field per Cursor hooks |
| #151 barrier is deployed in consumer campaigns | ✓ | Merged PR #157; worker followup not needed on happy path |
| `loop_limit: 4` suffices per campaign session | ~ | Long campaigns may hit limit; file persists for manual/coordinator wake |
| Shared queue/checkpoint readers prevent drift | ✓ | Extract from `campaign-status.ts` in implementation |
| Coordinator doc update ships with or before hook | ◐ | Out of touch-paths; must land in follow-up issue or expand scope |
| Stale barrier detectable from worker stop without parent session id | ~ | File-only `stale_barrier` reason is best-effort; #153 owns full heal |

---

## Implementation touch-paths (for follow-up implement issue)

- `src/references/worker-schemas.md` — resume hook §, schema, runbook, role-separation table
- `scripts/campaign-resume-signal.ts` — new hook script (+ unit tests)
- `templates/hooks/subagent-stop-resume.json` — install fragment
- `.cursor/hooks/README.md` or `templates/hooks/README.md` — merge instructions (if created)
- `scripts/campaign-status.ts` — export shared readers (minimal extraction)

**Coordinator contract** (`coordinator.md`, `multitask-mode.md`) — recommended same PR or immediate follow-up; flagged DEPRECATION above.

---

## Runbook — WAVE spawn auto-resume (manual test)

| Step | Actor | Action | Expected |
|------|-------|--------|----------|
| 1 | maintainer | Merge validate + resume hook fragments into project `.cursor/hooks.json` | Hooks tab shows both entries |
| 2 | coordinator | Phase 0 + spawn orchestrator `run_in_background: true` | orchestrator live |
| 3 | orchestrator | WAVE 0: spawn 2–4 `router` workers, barrier-wait, triage, turn-end | checkpoint workers empty |
| 4 | orchestrator | END TURN with ready work remaining | `subagentStop` fires |
| 5 | resume hook | writes `resume-request.json`, emits coordinator `followup_message` | file present; coordinator wakes |
| 6 | coordinator | `bun run status` → full dashboard → resume orchestrator | next turn without user chat |
| 7 | coordinator | delete/ack `resume-request.json` | file absent |
| 8 | negative | set `notes: awaiting-plan-approval` on in-flight issue, repeat step 4 | hook exits 0, **no** file, **no** followup |

**Fixture command:**

```bash
bun test scripts/campaign-resume-signal.test.ts
# Manual: after step 4, assert:
test -f .blackhole/resume-request.json && jq -e '.target == "coordinator"' .blackhole/resume-request.json
```

---

## Gate

status: blocked
