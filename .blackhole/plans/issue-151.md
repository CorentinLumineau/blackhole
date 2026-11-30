---
issue: #151
plan_base_commit: 27caf9f1
track: standard
task_type: bugfix
security_review_required: true
---

# Plan - Issue #151

## Objective

Fix the Cursor Pattern B (coordinator → background orchestrator → background workers) deadlock where the campaign stalls after the orchestrator ends a turn that spawned `run_in_background: true` workers. Workers complete and persist artifacts (`route{}`, plans, PRs), but no agent is live to triage because:

1. Cursor does **not** deliver worker-completion notifications to a parent orchestrator that has already ended its turn.
2. The coordinator correctly ended its turn after spawning the orchestrator and does not auto-wake without user input (#152 is out of scope).

**Binding mechanism (Option 1):** the orchestrator **waits in-turn** for its spawned background worker batch (barrier) — validate outputs, mutate `queue.json`, clear in-flight worker notes — **before** running the turn-end checklist and ending its turn.

**Out of scope for this issue:** coordinator auto-resume (#152), SubagentStop hook resume signaling (#154), full recovery drift for stale `in-flight` rows (#153 — cross-reference only).

## Touch-Paths

- `src/references/multitask-mode.md`
- `src/references/coordinator-dashboard.md`
- `src/references/campaign-prompt.md`
- `src/agents/coordinator.md`
- `src/agents/orchestrator.md`
- `src/references/worker-schemas.md`

## Critical Files

| File | Why sensitive |
|------|----------------|
| `src/agents/orchestrator.md` | Defines turn-end vs barrier ordering; incorrect wording re-introduces the stall |
| `src/references/multitask-mode.md` | Pattern B contract; currently asserts false notification semantics |
| `src/references/checkpoint-protocol.md` | **Read-only reference** — `## In-flight workers` is the barrier gate signal; do not edit (not in touch-paths) but orchestrator.md must align with it |

## Codebase Conventions

- **SSOT:** edit files under `src/` only; run `bun run build` after changes to regenerate `.cursor/`, `skills/`, `plugins/`, etc. (build step is implementer responsibility, not planning).
- **Conditional blocks:** `campaign-prompt.md` and `coordinator.md` use `{{#cursor}}` / `{{#claude}}` harness conditionals — barrier/runbook additions for Cursor-specific behavior belong inside `{{#cursor}}` blocks where applicable; shared orchestrator barrier rules go in unconditional `orchestrator.md` sections.
- **Agent frontmatter:** preserve `disallowedTools: [Write, Edit, Delete]` on orchestrator/coordinator — state mutations stay in worker/bash paths per existing protocol.
- **Checkpoint write order:** unchanged — `queue.json` → `findings-ledger.json` → `campaign-checkpoint.md` only **after** barrier clears (`checkpoint-protocol.md`).
- **Worker JSON:** validate via `bun run scripts/validate-worker-json.ts` before phase transitions (`worker-schemas.md` § Orchestrator validation).
- **Wave logging:** `WAVE <N>: issues [...]` before batch spawn (`queue-dag.md`, `orchestrator.md` § Wave scheduling).

## Database/API Schema Changes

N/A — protocol documentation and agent instruction changes only. No `queue.json` schema changes.

## Execution Strategy & Stop Conditions

1. **Option 1 only** — do not implement coordinator auto-resume (#152) or hook-based resume (#154).
2. **Turn-end gate:** if `campaign-checkpoint.md` `## In-flight workers` is non-empty, the orchestrator **must not** increment `orchestrator_turn_id` or end its turn.
3. **Barrier tool pattern (Cursor):** after spawning a batch with `run_in_background: true`, the orchestrator blocks in-turn using the harness completion signal (`Await` on each background task ID, or equivalent sequential wait documented in `orchestrator.md`). Do **not** document "end turn then wait for notifications."
4. **Idempotent triage:** before re-spawning a worker for issue `#N`, check on-disk artifacts:
   - `router` initial pass → `queue.json` issue entry has `route{}` with expected fields
   - `planner` → `.blackhole/plans/issue-N.md` exists + planner JSON `status: ready`
   - If artifact already satisfies the gate, skip re-spawn and advance phase (prevents double-spawn on compaction recovery; full stale-row healing is #153).
5. **Minimal #153 cross-ref:** one sentence in `orchestrator.md` barrier section pointing to `recovery-protocol.md` when checkpoint lists workers as active but artifacts already landed — do not implement recovery logic here.
6. **Stop if** barrier documentation contradicts `checkpoint-protocol.md` turn-end checklist — reconcile in `orchestrator.md` first.
7. **Security review:** `route.security_review_required: true` — reviewer runs in **security mode** per queue entry; no code surface change expected but protocol text must not weaken spawn validation.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test` from repo root; confirm all existing tests pass before editing touch-paths.
- [ ] **Write Failing Tests**: N/A for markdown-only touch-paths — substitute with **runbook verification** (below) as the acceptance test artifact per issue AC.
- [ ] **Implement Minimal Logic**: Protocol/agent doc edits restricted to Touch-Paths.
- [ ] **Verify Integrity**: `bun test` clean; `bun run build` regenerates derived skill/agent copies; spot-check `.cursor/agents/orchestrator.md` reflects `src/agents/orchestrator.md` barrier section.

### T1 — Fix Pattern B contract (`multitask-mode.md`)

- [ ] Remove/replace the false claim under **Coordinator MUST NOT**: "Resume orchestrator on every worker completion (**orchestrator gets notifications**)" — state explicitly that on Cursor, the **orchestrator** must barrier-wait for its own background worker batch **in-turn**; the coordinator does not receive per-worker notifications either.
- [ ] Update **Coordinator MUST** resume triggers: coordinator resumes orchestrator when its **background turn completes** (idle notification) **and** queue work remains — this is the outer loop; inner loop is orchestrator barrier, not coordinator polling workers.
- [ ] Add **Cursor Pattern B — Background worker barrier** subsection with mermaid or ASCII flow:

  ```
  Orchestrator turn
    → forge sync
    → WAVE N: spawn workers (run_in_background: true)
    → BARRIER: wait in-turn for ALL batch completions
    → triage: validate JSON + mutate queue.json + clear in-flight workers
    → turn-end checklist + checkpoint
    → END TURN (coordinator may resume for next orchestrator turn)
  ```

- [ ] Retain `idle_notification` guidance (#67): idle = turn ended, not worker batch complete — distinguish orchestrator idle (coordinator resumes) vs worker idle (orchestrator must have already barrier-waited).

### T2 — Orchestrator barrier implementation spec (`orchestrator.md`)

- [ ] Add new section **Background worker barrier (Cursor / Pattern B)** after **Wave scheduling**:
  - **When:** any turn that spawns one or more `run_in_background: true` workers (router wave, parallel planners, implementers, reviewers).
  - **Spawn:** log `WAVE <N>`; record each worker in checkpoint `## In-flight workers` with role, issue `#N`, spawn turn id.
  - **Barrier:** block in-turn until every worker in the batch completes; use Cursor `Await` per task ID (document as the canonical harness pattern).
  - **Triage (idempotent):** for each completed worker:
    1. Parse/validate return JSON (`scripts/validate-worker-json.ts` or harness hook output)
    2. Apply queue/ledger mutations per role (router → `route{}`; planner → plan gate; etc.)
    3. Remove worker from `## In-flight workers`
    4. If artifact already present before spawn (recovery), skip re-spawn — see `recovery-protocol.md` (#153)
  - **Turn-end:** run existing **Checkpoint protocol** checklist only when `## In-flight workers` is empty.
- [ ] Amend **Wave scheduling** intro: "one turn per batch" means one orchestrator turn **includes** the barrier wait — not spawn-and-exit.
- [ ] Cross-link `worker-schemas.md` § Orchestrator validation for post-barrier JSON checks.

### T3 — Campaign prompt alignment (`campaign-prompt.md`)

- [ ] Inside `{{#cursor}}` **Coordinator usage** block, add note: coordinator does **not** wait for orchestrator's workers — orchestrator barrier handles that.
- [ ] Add `{{#cursor}}` **Orchestrator barrier** bullet list under coordinator usage or new subsection:
  - After worker spawns, **do not end turn** until batch barrier clears.
  - Verify phase transitions via on-disk artifacts, not chat polling.
- [ ] Ensure mis-spawn hazard section unchanged except if it references notification assumptions.

### T4 — Coordinator dashboard clarity (`coordinator-dashboard.md`)

- [ ] In **When to print** table row "Orchestrator background turn completes": clarify this fires on orchestrator **idle** (turn ended), which is correct **only when** orchestrator has cleared its in-flight worker barrier.
- [ ] Add anti-pattern: "Orchestrator ends turn with `## In-flight workers` populated" → campaign stall.
- [ ] Coordinator turn flow diagram: no change to coordinator responsibilities — resume orchestrator after idle when work remains.

### T5 — Coordinator agent (`coordinator.md`)

- [ ] Minimal edit to **Campaign visibility** §2: after orchestrator background turn completes, resume **only if** queue has ready work and is not `awaiting-user-*` — unchanged behavior, add one line that coordinator does **not** monitor individual worker completions (orchestrator barrier owns that).
- [ ] No auto-resume on worker idle (#152 out of scope).

### T6 — Worker schema / validation cross-ref (`worker-schemas.md`)

- [ ] Extend **Orchestrator validation** section with **Barrier triage** steps:
  1. Barrier complete → validate each worker JSON before `queue.json` mutation
  2. Idempotency: if `route{}` / plan file / PR already satisfies gate, log skip and advance without re-spawn
  3. On validation failure: keep issue `in-flight`, do not end turn until error routed (existing worker error handling)
- [ ] Note: SubagentStop hook validates JSON at handoff but does **not** resume orchestrator (#154) — barrier is in-turn wait, not hook-driven.

### T7 — Runbook repro (acceptance fixture)

Add **Runbook — WAVE router barrier** section to `multitask-mode.md` (satisfies AC "fixture or runbook repro"):

| Step | Actor | Action | Expected state |
|------|-------|--------|----------------|
| 1 | coordinator | Phase 0 + spawn orchestrator (`run_in_background: true`) | orchestrator live |
| 2 | orchestrator | forge sync; select 2–4 handle-phase issues without `route{}` | queue ready |
| 3 | orchestrator | `WAVE 0`: spawn `router` per issue, `run_in_background: true` | checkpoint lists N in-flight workers |
| 4 | orchestrator | **Barrier wait** in-turn for all N routers | no turn-end yet |
| 5 | routers | each writes `route{}` + `routing_decisions` row | artifacts on disk |
| 6 | orchestrator | triage: validate JSON, set `phase: plan`, `status: ready`, clear in-flight workers | checkpoint workers empty |
| 7 | orchestrator | turn-end checklist → end turn | coordinator receives idle |
| 8 | coordinator | `bun run status` → resume orchestrator if more work | next phase dispatches **without user message** |

**Failure signal (pre-fix):** step 4 skipped → step 6 never runs → `notes: "router initial pass (WAVE 0)"` persists with `route{}` present.

### T8 — Build & derived artifacts

- [ ] Run `bun run build` to propagate `src/` edits to `.cursor/`, `skills/`, `plugins/`, `.claude/`, `codex-skills/`.
- [ ] Grep built copies for stale "orchestrator gets notifications" text — must be zero matches post-fix.

## Sprint Contract

- [ ] All six touch-path files updated; no edits outside Touch-Paths.
- [ ] `multitask-mode.md` no longer assumes parent orchestrator receives post-turn worker notifications on Cursor.
- [ ] `orchestrator.md` documents enforceable in-turn barrier before turn-end.
- [ ] Runbook repro table present and matches issue #151 acceptance scenario.
- [ ] Idempotent triage documented in `orchestrator.md` and `worker-schemas.md` (no double-spawn on recovery).
- [ ] `bun test` passes; `bun run build` run and derived trees consistent.
- [ ] Reviewer uses **security mode** (`security_review_required: true`).
- [ ] #152, #153 (full), #154 explicitly not implemented — at most one-line #153 cross-ref.
