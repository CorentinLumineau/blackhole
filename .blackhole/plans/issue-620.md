---
issue: #620
plan_base_commit: 651ba7e350f3eafe794bc5ae24bf23b5207e8e18
track: design
autonomy: full
chosen_option: 1
---

# Design Note - Issue #620

Implementers writing to the main clone while assigned a worktree — mechanical write-root narrowing via spawn-time env var.

## Requirements Framing

**Problem:** `validate-file-changes.js` containment accepts writes anywhere inside the repo family (main clone plus every accepted linked worktree). That correctly blocks escaping the repo (#507) but does not stop an implementer assigned to `wt-<issue>` from editing the main checkout or a sibling worktree. Two independent instances in turn 8 wave 6 (`impl-603`, `impl-611`) occurred despite explicit briefs naming the worktree path — prose enforcement is insufficient.

**Binding acceptance criteria:**

1. An implementer writing to the main clone while assigned a worktree is **prevented** (preferred) or recorded as a hook event ingested at triage without self-report.
2. Non-campaign sessions and orchestrator main-clone operations (especially `.blackhole/` writes) are unaffected.
3. Signal absent → fail **open** to today's behaviour (unset env var or invalid value degrades to current all-roots containment).

**Explicitly out of scope:** `#507` outside-worktree rule; `#551`/`#616` worktree-removal guard.

**Route context:** `needs_design: true`, `size:s`, `priority:P1`, `plugin-hardening`.

## Options + Trade-off Matrix

| Option | Complexity | Maintainability | Risk | Effort | Reversibility | Consistency | **Score** |
|--------|-------------|-----------------|------|--------|---------------|-------------|-----------|
| **1 — Env var at spawn (`BLACKHOLE_ASSIGNED_WORKTREE`)** | Low | High — mirrors `#604`/`BLACKHOLE_HOOK_EVENT_DIR` | Low — fail-open when unset | 3 | High — unset restores today | High — existing hook-env precedent | **Chosen** |
| 2 — Marker file in worktree | Medium | Medium — stale/missing marker drift | Medium — artifact per worktree | 4 | Medium | Low — new artifact class | Rejected |
| 3 — Detect-and-warn only (`V-HOOK-02`) | Low | High | **High** — same miss-as-prose failure mode | 2 | High | Medium — triage already ingests warn tier | Rejected alone |
| 4 — Accept (document only) | None | N/A | **High** — silent main-clone contamination | 1 | N/A | N/A | Rejected |

**Chosen: Option 1** — mechanical deny at the PreToolUse layer. Option 3 satisfies AC1 minimally but preserves the exact failure mode this issue documents (worker must notice). Option 2 adds per-worktree artifacts with no advantage over an env var the orchestrator already knows at spawn. Option 4 is ruled out by two instances in one wave despite explicit briefs.

## Adversarial Evaluation

**Primary challenge (Option 1):** "The orchestrator must remember to set the env var on every implementer spawn."

- **Rebuttal:** The orchestrator already passes the worktree absolute path in the 5-Field Delegation Contract (`phase-implement.md`). This adds one parallel field — same spawn moment, same value. `#604` established the `BLACKHOLE_*` env-override pattern for hook behaviour; consumers already read `process.env` in `hook-event-log.js`.
- **Residual risk:** A spawn that omits the export fails open (AC3) — same as today. Mitigation: orchestrator-dispatch contract + test that assigned-root deny fires when set.

**Secondary challenge:** "Cursor/harness may not pass env vars to subagent processes."

- **Rebuttal:** PreToolUse hooks inherit the agent process environment. Tool Guidance mandates `export BLACKHOLE_ASSIGNED_WORKTREE='<abs path>'` as the **first** shell command before any Write/Edit (same session, inherited by hook subprocesses). Harness-level env injection is a future enhancement, not a blocker.

**Option 3 steelman:** Cheapest, uses existing triage 1b ingestion, zero deny risk for orchestrator `.blackhole/` writes.

- **Why not sufficient alone:** AC1 allows warn-only, but the issue's thesis is "missing mechanical gate, not documentation gap." Warn tier still permits contamination; triage runs post-hoc. Prevention is strictly stronger for the same spawn-coordination cost as Option 1.

## Component Decomposition

N/A — single-component design. One new env reader in `hook-event-log.js`, one containment branch in `validate-file-changes.js`, one orchestrator dispatch section.

```mermaid
flowchart LR
  O[Orchestrator spawn implementer] -->|sets BLACKHOLE_ASSIGNED_WORKTREE| E[Agent process env]
  E --> W[Write/Edit tool call]
  W --> H[validate-file-changes.js]
  H --> R{env set + valid?}
  R -->|yes| N[Narrow roots to assigned worktree only]
  R -->|no| A[allWorktreeRoots — today]
  N --> D{target under assigned root?}
  D -->|no| X[deny outside-assigned-worktree]
  D -->|yes| OK[allow]
  A --> OK2[existing containment]
```

## Design Principles Validation

| Principle | Score | Justification |
|-----------|-------|---------------|
| SRP | ✓ | Env read in `hook-event-log.js`; containment decision stays in `validate-file-changes.js` |
| DRY | ✓ | Reuses `isUnderRoot`, `allWorktreeRoots` validation — no second containment implementation |
| KISS | ✓ | One env var, one deny `pattern_id`, no marker files |
| YAGNI | ✓ | No Option 1+3 combo; no orchestrator-side file watcher |
| Pattern check | ✓ | Follows `BLACKHOLE_HOOK_EVENT_DIR` override shape from `#604` |

## Refactoring Impact Analysis

| Consumer | Classification | Note |
|----------|----------------|------|
| `templates/hooks/pretooluse/validate-file-changes.js` | **BREAKING** (intentional) | New deny path when env set |
| `templates/hooks/pretooluse/utils/hook-event-log.js` | **TRANSPARENT** | New exported `readAssignedWorktreeRoot()` |
| `scripts/hooks-validate-file.test.ts` | **BREAKING** | New test cases required |
| `scripts/lib/test-fixtures.ts` | **TRANSPARENT** | Optional `assignedWorktree` env threading (mirror `eventDir`) |
| `src/references/hook-schemas.md` | **TRANSPARENT** | Document `outside-assigned-worktree` pattern_id |
| `src/references/orchestrator-dispatch.md` | **TRANSPARENT** | New spawn env contract section |
| `src/references/phase-implement.md` | **DEPRECATION** | Cross-reference only — out of issue touch-paths; dispatch section is SSOT |
| Build dist trees (`plugins/`, `.claude/hooks/`, etc.) | **TRANSPARENT** | Regenerated by `bun run build` |
| Orchestrator / planner / reviewer agents | **TRANSPARENT** | No env var — fail-open preserves today |
| Non-campaign dev sessions | **TRANSPARENT** | Env unset → unchanged |

## Assumption Audit

| Assumption | Status | Note |
|------------|--------|------|
| Implementers never legitimately Write/Edit outside their assigned worktree | ✓ Validated | Plans are read from main clone; campaign state is orchestrator-owned |
| `export` in agent session propagates to PreToolUse hook subprocess | ✓ Validated | Standard POSIX inheritance; same model as other hook env reads |
| `allWorktreeRoots` can validate the env value is a registered family worktree | ✓ Validated | Reuse `#510` root filter — reject unknown paths fail-open |
| Orchestrator spawn can mandate first-command export | ~ Contestable | Depends on worker compliance; mechanical deny still fires once export runs |
| Sibling worktree writes should also be denied when env set | ✓ Validated | Assigned implementer must not touch another issue's tree |

## Gate

### What the owner needs to decide (R-003 executive summary)

**What:** Two implementers in one wave wrote first edits into the main clone despite worktree briefs. The PreToolUse containment hook allows any path inside the whole repo family.

**Why a design gate fired:** `route.needs_design: true` — four options with trade-offs; issue deliberately did not prescribe one.

**Evidence:** Turn 8 wave 6 — `impl-603` (#603) and `impl-611` (#611) both self-caught; orchestrator verified main stayed clean. `validate-file-changes.js:99-110` uses `allWorktreeRoots` without per-agent narrowing.

**Chosen option:** **Option 1** — `BLACKHOLE_ASSIGNED_WORKTREE` env var set at implementer spawn; hook narrows accepted write roots to that single worktree; unset/invalid → today's behaviour.

**Per-option consequence:**

| Option | If chosen |
|--------|-----------|
| 1 (chosen) | Mechanical deny on main-clone/sibling writes when env set; orchestrator must export on every implementer spawn |
| 2 | No spawn coordination but marker staleness risk and extra worktree artifact |
| 3 | Visible in triage but write still lands — worker can miss it |
| 4 | Status quo — contamination depends on worker self-report |

**Autonomy disposition:** `autonomy.mode: full` (owner turn 4) — design approved without `AskQuestion`. Proceed to implement.

```
status: ready
```

---

# Implementation Plan (post-design)

## Touch-Paths

- `templates/hooks/pretooluse/validate-file-changes.js`
- `templates/hooks/pretooluse/utils/hook-event-log.js`
- `src/references/orchestrator-dispatch.md`
- `src/references/hook-schemas.md`
- `scripts/hooks-validate-file.test.ts`
- `scripts/lib/test-fixtures.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

- `src/references/hook-schemas.md` — add `outside-assigned-worktree` to `pattern_id` enum and behaviour paragraph
- `None` beyond hook-schemas — orchestrator-dispatch is the spawn SSOT; no new `documentation/` file (search confirmed no existing doc covers per-agent write-root narrowing)

## Codebase Conventions

- Hook SSOT under `templates/hooks/pretooluse/`; never edit `plugins/` or `.claude/hooks/` directly
- Env override pattern: `BLACKHOLE_*` read in `hook-event-log.js`, documented inline (see `BLACKHOLE_HOOK_EVENT_DIR` at `hook-event-log.js:198`)
- Fail-open on missing/invalid signal — stderr notice, degrade to `allWorktreeRoots`
- New deny uses `denyAndRecord` + `pattern_id: 'outside-assigned-worktree'` + exit 2
- Tests via `runPreToolUseHook` + `withLinkedWorktree` fixtures (`scripts/hooks-validate-file.test.ts`)

## Database/API Schema Changes

**Hook env contract (new, `V-API-01`):**

| Name | Set by | Read by | Semantics |
|------|--------|---------|-----------|
| `BLACKHOLE_ASSIGNED_WORKTREE` | Orchestrator at `implementer` spawn only | `readAssignedWorktreeRoot(cwd)` in `hook-event-log.js` | Absolute path to the issue's `wt-<N>` root. When set and validates as a registered worktree in the repo family: containment narrows to `[assignedRoot]` only. When unset, empty, or not a registered family worktree: **fail open** — `allWorktreeRoots(cwd)` unchanged. |

**Hook event schema addition (`hook-schemas.md`):**

| `pattern_id` | Tier | When |
|--------------|------|------|
| `outside-assigned-worktree` | `block` | Write/Edit target resolves outside `BLACKHOLE_ASSIGNED_WORKTREE` while env is set and valid |

## Task Breakdown

- [ ] **T1 — `readAssignedWorktreeRoot(cwd)` in hook-event-log.js** — **AC**: function exported; returns resolved absolute path when `process.env.BLACKHOLE_ASSIGNED_WORKTREE` is set and path is a member of `allWorktreeRoots(cwd)`; returns `null` (stderr notice) when unset, unresolvable, or not in family; unit-tested indirectly via T3.
- [ ] **T2 — Narrow containment in validate-file-changes.js** — **AC**: when `readAssignedWorktreeRoot(cwd)` non-null, `roots = [assignedRoot]` replaces `allWorktreeRoots(cwd)` for the containment check; write to main clone denied with `pattern_id: outside-assigned-worktree`; when null, behaviour byte-identical to pre-change.
- [ ] **T3 — Tests in hooks-validate-file.test.ts** — **AC**: (a) env set + write inside assigned worktree → allow; (b) env set + write to main clone → deny `outside-assigned-worktree`; (c) env set + write to sibling worktree → deny; (d) env unset → main-clone write still allowed (fail-open baseline); (e) env set to garbage path → fail-open (main-clone write allowed). `test-fixtures.ts` threads env like `BLACKHOLE_HOOK_EVENT_DIR`.
- [ ] **T4 — Orchestrator dispatch contract** — **AC**: new `## Implementer assigned-write-root env (issue #620)` section in `orchestrator-dispatch.md` mandating `BLACKHOLE_ASSIGNED_WORKTREE=<abs wt path>` on every `implementer` spawn (not planner/reviewer/orchestrator); Tool Guidance first command: `export BLACKHOLE_ASSIGNED_WORKTREE='…'`; explicit note that orchestrator/coordinator sessions must **not** set this var.
- [ ] **T5 — hook-schemas.md** — **AC**: `outside-assigned-worktree` documented in `pattern_id` table; behaviour paragraph states assigned-root narrowing + fail-open.
- [ ] **T6 — Build + verify** — **AC**: `bun run build && bun run verify` green; `EXPECTED_CHECK_COUNT` bumped only if a new check module is added (not expected — tests only).

## Sprint Contract

| Task | Acceptance |
|------|------------|
| T1 | `readAssignedWorktreeRoot` fail-open contract |
| T2 | Deny main-clone write when env valid |
| T3 | Five test scenarios green |
| T4 | Dispatch section on disk |
| T5 | Schema docs updated |
| T6 | Full verify green |
