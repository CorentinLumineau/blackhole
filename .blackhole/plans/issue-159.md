---
issue: #159
plan_base_commit: 6407fd3
track: quick
task_type: bugfix
---

# Plan - Issue #159

## Objective

Close the §9.3 planner heal gate gap in `detectArtifactDrift()`: today planner drift heals whenever `planExists` is true, but `recovery-protocol.md` §9.3 requires advancing to `implement` only when the plan artifact exists **and** the planner worker JSON returned `status: ready`. Add `plannerReady: boolean` to `DriftContext` and gate the planner branch on it so blocked/design/clarification planner outcomes do not auto-heal to implement (F-00014 from PR #158 review).

**Out of scope (not in touch-paths):** orchestrator caller wiring that populates `plannerReady` from checkpoint/handoff JSON; `recovery-protocol.md` §9.2 context field list doc sync — document consumer contract in this plan only.

## Touch-Paths

- `scripts/recovery-drift.ts`
- `scripts/recovery-drift.test.ts`

## API / Schema Baseline (`V-API-01`)

### `DriftContext` (after change)

```typescript
export type DriftContext = {
  planExists: boolean;
  plannerReady: boolean;
  routeStale: boolean;
  prOpen: boolean;
  checkpointWorkers: CheckpointWorker[];
  notes?: string | null;
};
```

| Field | Type | Semantics |
|-------|------|-----------|
| `planExists` | `boolean` | `.blackhole/plans/issue-N.md` (or equivalent plan path) exists on disk |
| `plannerReady` | `boolean` | **New.** `true` only when the last planner worker return JSON had `status: "ready"` per `worker-schemas.md` § Planner; `false` for `status: blocked` \| `error`, missing JSON, or design-track artifacts awaiting human gate |
| `routeStale` | `boolean` | unchanged — suppresses router drift when §8 staleness applies |
| `prOpen` | `boolean` | unchanged |
| `checkpointWorkers` | `CheckpointWorker[]` | unchanged |
| `notes` | `string \| null \| undefined` | unchanged |

### Detection rule change (planner branch only)

**Before:**

```typescript
if (issue.phase === 'plan' && context.planExists && issue.pr == null)
```

**After:**

```typescript
if (
  issue.phase === 'plan' &&
  context.planExists &&
  context.plannerReady &&
  issue.pr == null
)
```

Router and implementer branches unchanged. Return shape (`DriftResult`, `HealAction`) unchanged.

### Caller contract (informational — future orchestrator touch)

When building `DriftContext` at turn start, set:

- `plannerReady: true` — validated planner handoff JSON with `status === "ready"` (e.g. from checkpoint Notes, last worker JSON, or parsed handoff file).
- `plannerReady: false` — plan file may exist but planner returned `blocked` (clarification, design approval, quality gates), errored, or no JSON captured.

Default-safe: if caller cannot determine planner JSON status, pass `plannerReady: false` (no false-positive heal to implement).

## Codebase Conventions

- Pure helper module — no I/O in `recovery-drift.ts`; caller supplies all context flags (`V-KISS-01`).
- Tests use Bun (`bun:test`), fixture JSON under `fixtures/recovery/`, same pattern as existing `recovery-drift.test.ts` describes.
- Match existing heal payload shape and log note format; no new `DriftKind` values.

## Test Strategy

| Case | `phase` | `planExists` | `plannerReady` | Expected |
|------|---------|--------------|----------------|----------|
| Happy path (existing) | `plan` | `true` | `true` | `drift: 'planner'`, heal → `implement` / `ready` |
| **New — blocked planner** | `plan` | `true` | `false` | `drift: null`, `heal: null` |
| Plan missing | `plan` | `false` | `false` | no drift (unchanged) |
| Router / implementer suites | — | — | include field | no behavior change on non-planner branches |
| Idempotency `plan-healed` | `implement` | — | — | no drift (phase gate, unchanged) |

**TDD order:**

1. Add failing test `skips planner drift when plan exists but plannerReady is false` in `describe('detectArtifactDrift plan-done')`.
2. Extend `DriftContext` literals in all tests with `plannerReady` (use `true` only in existing positive planner test; `false` elsewhere).
3. Implement gate in `recovery-drift.ts`.
4. Run `bun test scripts/recovery-drift.test.ts` then full `bun test`.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test` — confirm green before edits.
- [ ] **Write Failing Tests**: Add `plannerReady: false` suppression test; update all `DriftContext` fixtures in `recovery-drift.test.ts` to include `plannerReady` (existing positive case sets `true`).
- [ ] **Implement Minimal Logic**: Add `plannerReady: boolean` to `DriftContext`; AND it into the planner drift condition at `scripts/recovery-drift.ts` line ~92. Optional one-line JSDoc on `plannerReady` referencing §9.3 / `worker-schemas.md`.
- [ ] **Verify Integrity**: `bun test scripts/recovery-drift.test.ts` and full `bun test` pass; no edits outside touch-paths.

## Sprint Contract

- `DriftContext` exports `plannerReady: boolean` with documented semantics above.
- Planner drift heal fires only when `planExists && plannerReady && phase === 'plan' && pr == null`.
- Test proves plan-on-disk with `plannerReady: false` does **not** heal to implement.
- Existing router, implementer, and idempotency tests remain green.
- Bugfix gate: root cause is missing §9.3 JSON-status gate (not a new feature); fix is minimal boolean guard, no orchestrator or doc changes in this PR.
