---
issue: #153
plan_base_commit: ad10e424
track: quick
task_type: bugfix
---

# Plan - Issue #153

## Objective

Document and operationalize recovery for **artifact-vs-queue drift**: background workers (router, planner, implementer) finish and persist their deliverables, but the orchestrator never triages (primary cause: Cursor Multitask idle stall per #151, deferred finding F-00013). Queue rows remain `status: in-flight` with stale notes/checkpoint worker rows while artifacts already exist.

On every orchestrator turn start, compaction recovery, and session resume, the orchestrator must detect these patterns, clear stale worker state, and advance via normal phase dispatch — **without** re-spawning completed workers when artifacts match the current revision (`route.body_hash` unchanged per `recovery-protocol.md` §8).

## Touch-Paths

- `src/references/recovery-protocol.md`
- `src/agents/orchestrator.md`
- `scripts/recovery-drift.ts` (new — pure drift-detection helpers, testable)
- `scripts/recovery-drift.test.ts` (new)
- `fixtures/recovery/` (new — queue + artifact fixtures for three drift cases)

Generated outputs (run `bun run build` after `src/` edits; do not hand-edit):

- `references/recovery-protocol.md`, `.cursor/agents/orchestrator.md`, `.claude/agents/orchestrator.md`, `agents/orchestrator.md`, and other build mirrors per `scripts/build.ts`

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test` — all existing tests pass before edits.
- [ ] **Write Failing Tests**: Add `scripts/recovery-drift.test.ts` with three fixture-driven cases (router-done, plan-done, PR-open) asserting `detectArtifactDrift()` returns the expected drift kind and recommended heal action. Tests fail until `recovery-drift.ts` exists.
- [ ] **Add `recovery-protocol.md` §9 — Artifact-vs-queue drift**: New section after §8, before coordinator escalation (renumber §7 if needed only when insertion order demands it — prefer appending as **§9** without renumbering §7).
  - **§9.1 Problem**: Worker artifact landed; queue/checkpoint still claim worker in-flight (symptom table from issue repro).
  - **§9.2 Detection** (run at turn start for every `status: in-flight` issue, before spawning workers):
    | Worker | Artifact present | Drift signal (queue and/or checkpoint) |
    |--------|------------------|----------------------------------------|
    | `router` | `issues.N.route` object with `body_hash` | `phase: handle` + notes/checkpoint still reference router/WAVE 0 in-flight |
    | `planner` | `.blackhole/plans/issue-N.md` exists | `phase: plan` + `status: in-flight` (no `pr`) |
    | `implementer` | `issues.N.pr` set and `gh pr view` shows open PR | `phase: implement` + `status: in-flight` |
  - **§9.3 Heal actions** (idempotent — safe on second resume):
    1. Clear stale `notes` (e.g. `"router initial pass (WAVE 0)"`) and remove completed worker rows from `campaign-checkpoint.md` `## In-flight workers`.
    2. Transition queue per normal dispatch rules:
       - Router done + `route` not stale (§8): `phase: plan`, `status: ready` (or `blocked` if `route.needs_clarification`); do **not** re-spawn `router`.
       - Planner done: `phase: implement`, `status: ready` when plan artifact exists and planner JSON was `status: ready`.
       - Implementer done (open PR): `phase: review`, `status: ready` (or `in-flight` if reviewer already spawned — match `phase-review.md`).
    3. Log heal in checkpoint Notes: `Recovery: artifact-drift #N <worker> → <next-phase>`.
  - **§9.4 Idempotency**: After heal, drift signals must be absent; a second turn-start pass must **not** spawn duplicate router/planner for the same `body_hash`/plan revision. Document explicit guard: skip spawn when artifact + target phase already satisfied.
  - **§9.5 Non-goal**: Does not fix #151 root cause (coordinator/orchestrator wake); complements #152 docs and optional #154 prevention.
- [ ] **Extend §5 orchestrator checklist**: Insert new step **before** implementer-specific steps (after step 1 checkpoint/forge sync, before step 2b §8): run §9 drift scan for all in-flight issues; heal before any worker spawn (router, planner, implementer, reviewer).
- [ ] **Update `orchestrator.md` Session resume & recovery**: Add turn-start mandate referencing `recovery-protocol.md` §9 — run drift heal **before** Wave scheduling and **before** any `Task` spawn. Cross-link §8 (staleness) and §9 (drift): staleness forces re-route; drift advances without re-run when not stale.
- [ ] **Implement `scripts/recovery-drift.ts`**: Export `detectArtifactDrift(issueId, issue, context)` where `context` carries `{ planExists, routeStale, prOpen, checkpointWorkers, notes }`. Return `{ drift: null | 'router' | 'planner' | 'implementer', heal: ... }`. Keep logic minimal — mirror §9.2 table exactly (`V-KISS-01`).
- [ ] **Add fixtures** under `fixtures/recovery/`:
  - `router-done-queue.json` — `route{}` present, `phase: handle`, `status: in-flight`, notes `"router initial pass (WAVE 0)"`
  - `plan-done-queue.json` — `phase: plan`, `status: in-flight`, companion `plan-stub.md`
  - `pr-open-queue.json` — `phase: implement`, `status: in-flight`, `pr: <n>`
- [ ] **Verify Integrity**: `bun test` green; `bun run build` then `bun run verify` green.

## Sprint Contract

- `recovery-protocol.md` §9 documents artifact-vs-queue drift detection, heal actions, and idempotency guards.
- `orchestrator.md` turn-start checklist mandates §9 before duplicate worker spawns.
- `scripts/recovery-drift.test.ts` covers router-done, plan-done, and PR-open drift with fixtures.
- Second resume on healed state produces no duplicate spawn recommendation (idempotency test).
- `bun test` and `bun run verify` pass after `bun run build`.
