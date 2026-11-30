---
issue: #91
plan_base_commit: a60493bea9f461235472ae40b740b6bb96ce6e9b
track: quick
---

# Plan - Issue #91

## Objective

Land the ADR-004 "route contract" schema — Implementation Order step 1 only (see
`documentation/decisions/ADR-004-adaptive-phase-routing.md`). This is docs/fixture-only,
**zero behavior change**: no agent, orchestrator, or script logic is added or modified. The
`route{}` object becomes a documented, optional field on `queue.json` issue entries; absent
`route` continues to mean today's behavior (`plan_mode: full`). Steps 2-8 of the ADR
(recovery protocol, orchestrator dispatch, `router`/`investigator` agents, `execution_mode`,
review extensions) are explicitly out of scope — separate issues #92-#98.

Pareto (from issue): Gain 8 × (11 − Effort 3) = 64 ≥ 30 — gate passes, no re-scoring needed.

## Touch-Paths

- `src/references/queue-dag.md`
- `src/references/config-template.md`
- `src/references/findings-ledger.md`
- `src/references/ground-truth.md`
- `fixtures/queue.example.json`

Build-output mirrors (`.claude/`, `.cursor/`, `codex-*`, `skills/`, `agents/`,
`references/` outside `src/`, `plugins/`, `.agents/build/`) will change as a **mechanical
side-effect** of running `bun run build` after the `src/` edits — this is expected and
compliant, not a manual touch-path violation (per `blackhole-protocol.md` §Campaign state /
build-output convention). Do not hand-edit any file under those mirror trees.

## Codebase Conventions

- **Edit surface**: `src/` is the sole hand-edit surface for docs; `bun run build` regenerates
  every mirror. CI enforces build-in-sync, so the plan and PR must include both the `src/`
  diff and the regenerated mirrors in the same commit.
- **Ledger append-only pattern** (`src/references/findings-ledger.md`): existing `findings`
  array uses a zero-padded `id` (`F-NNNNN`) driven by a `next_id` counter, `.tmp` + `mv` atomic
  writes, dedup-before-append. The new routing-decision record type must mirror this exact
  convention (separate counter/prefix, same write protocol) rather than inventing a new style.
- **Fixture validation**: `scripts/verify.ts` `checkFixtures` (V-SCHEMA-01) only asserts
  `refreshed_at` presence and `review_iteration: number` per issue on `queue.example.json` — no
  strict/closed schema. Adding an optional `route` object to one issue entry is safe and will
  not require touching `scripts/verify.ts`.
- **Phase-name check** (V-PHASE-01): `queue-dag.md` must keep the backticked strings `` `handle` ``,
  `` `plan` ``, `` `implement` ``, `` `review` ``, `` `done` `` present somewhere in the file
  (currently satisfied by the existing `phase` field-rules row). Do not remove that row.
- **`ground-truth.md`**: read but do not edit unless the AC's condition ("if it enumerates
  queue fields") actually fires. Verified during planning: `ground-truth.md` enumerates agent
  files, phase strings, V-code row count, verify-check count, config-schema required keys, and
  SKILL modes — it does **not** enumerate `queue.json` per-issue field names. The condition
  does not fire; no edit is required. Document this explicitly in the PR description so the AC
  checkbox is closed with evidence, not silently skipped (V-SCOPE-01: don't drive-by-edit a
  file with no matching content just because it's an allowed touch-path).

## Database/API Schema Changes

### 1. `queue.json` — new optional `route` object (per-issue)

Add a new `### \`route\` object (optional — ADR-004)` subsection to `queue-dag.md` directly
after the existing `### Field rules` table, reproducing the ADR's contract verbatim (do not
invent additional fields or rename any):

```json
"route": {
  "needs_split": false,
  "needs_clarification": false,
  "needs_research": false,
  "needs_investigation": true,
  "needs_design": false,
  "task_type": "bugfix",
  "plan_mode": "quick",
  "security_review_required": false,
  "confidence": { "split": 95, "design": 80, "plan_mode": 70, "security": 90 },
  "body_hash": "<sha of issue title+body at classification time>",
  "computed_at_phase": "handle",
  "revision": 1
}
```

Field table (new subsection, mirrors the existing `### Field rules` table style):

| Field | Values | Notes |
|-------|--------|-------|
| `needs_split` | boolean | Hard rule: when true, voids all sibling flags — children re-enter at dedup with their own route |
| `needs_clarification` | boolean | Triggers `status: blocked` (existing AskQuestion gate) |
| `needs_research` | boolean | Would trigger investigator · research sub-mode (step 6 — not yet implemented) |
| `needs_investigation` | boolean | Would trigger investigator · investigate sub-mode (step 6 — not yet implemented) |
| `needs_design` | boolean | Would trigger planner design track + hard human gate (step 4 — not yet implemented) |
| `task_type` | `feature` \| `bugfix` \| `refactor` \| `docs` | Content-derived, never from forge labels; labels are a cautious tie-break only |
| `plan_mode` | `skip` \| `quick` \| `full` | Would select planner track (steps 3-4 — not yet implemented) |
| `security_review_required` | boolean | Would select reviewer security mode (step 8 — not yet implemented) |
| `confidence` | object `{ split, design, plan_mode, security }`, each 0-100 | Per-flag confidence; low confidence resolves to that flag's cautious default (`plan_mode → full`, `security_review_required → true`, `needs_design → true`) |
| `body_hash` | string | sha of issue title+body at classification time; staleness marker |
| `computed_at_phase` | `handle` \| `plan` \| `implement` \| `review` | Phase at which this route was computed |
| `revision` | number | Bumped on every re-route; never retroactively changes already-executed chain steps |

Also add one row to the existing top-level `### Field rules` table:

| Field | Values | Notes |
|-------|--------|-------|
| `route` | object \| absent | Optional (ADR-004); absent == today's behavior (`plan_mode: full`). See `### \`route\` object` subsection |

**Non-goal for this issue**: no orchestrator/agent logic reads or writes `route` yet — the
"would trigger" language above is documentation of future intent (steps 2-8), not a behavior
claim about the current codebase.

### 2. `config.json` — `adaptive_routing` kill switch + confidence thresholds

Add to the committed JSON template in `config-template.md`, after `auto_sync`:

```json
"adaptive_routing": true,
"router_confidence_thresholds": { "split": 70, "design": 70, "plan_mode": 70, "security": 70 }
```

Add two rows to the existing field table:

| Field | Required | Description |
|-------|----------|--------------|
| `adaptive_routing` | no | Emergency kill switch for ADR-004 router-agent routing (default `true`); when `false`, routing is inert regardless of `route` presence in `queue.json` |
| `router_confidence_thresholds` | no | Per-flag confidence thresholds keyed by `split`, `design`, `plan_mode`, `security` (matches `route.confidence` keys); each defaults to `70` when absent |

Both keys are additive/optional — `V-GROUND-01`'s "Required keys: `repo`, `target_branch`,
`forge`" in `ground-truth.md` is unaffected and must **not** be edited to add these (they are
optional, not required).

### 3. `findings-ledger.json` — routing-decision record shape

Add a new `## Routing decision records (ADR-004)` section to `findings-ledger.md`, documenting
a schema-only addition (no write logic ships in this issue — that lands in step 5, the
`router` agent). Mirror the existing `findings` array convention exactly rather than
overloading it with non-V-code rows (a `route` decision has no `vcode`/`severity`, so it does
not fit the existing row shape without weakening the `vcode` "required on every row" rule):

```json
{
  "id": "R-00001",
  "issue_ref": 298,
  "trigger": "initial",
  "route": {
    "needs_split": false,
    "needs_clarification": false,
    "needs_research": false,
    "needs_investigation": true,
    "needs_design": false,
    "task_type": "bugfix",
    "plan_mode": "quick",
    "security_review_required": false,
    "confidence": { "split": 95, "design": 80, "plan_mode": 70, "security": 90 },
    "body_hash": "<sha>",
    "computed_at_phase": "handle",
    "revision": 1
  },
  "created_at": "2026-07-04T12:00:00.000Z"
}
```

Document: new top-level `routing_decisions` array (sibling to `findings`), a new
`next_routing_id` counter (mirrors `next_id`), `id` format `R-NNNNN`. `trigger` enum:
`initial` \| `clarify-resolved` \| `research-landed` \| `investigation-landed` (matches the
ADR's three re-route checkpoints plus the initial pass). One entry appended per route
computation/revision — append-only, never mutated, for human spot-audit. Same `.tmp` + `mv`
atomic-write protocol as the existing `findings` write protocol section.

**Decision Record** (Hard Choice Protocol):
- **Context**: where does a routing decision live in the ledger?
- **Alternatives**: (a) reuse the `findings` array with a synthetic `vcode` like
  `V-ROUTE-DECISION`; (b) new sibling `routing_decisions` array with its own id prefix.
- **Choice**: (b).
- **Rationale**: (a) is the easy path but corrupts the ledger's existing invariant that every
  `findings` row is a V-code violation with `severity`/`status` state machine semantics; a
  routing decision is an audit-trail record, not a violation, and has no severity or
  fixed/deferred lifecycle. (b) costs one more counter/array but keeps both schemas coherent
  and keeps `scripts/verify.ts`'s future `findings`-shape assumptions untouched.
- **Confidence**: Medium — the ADR does not specify ledger internals; this is planner's design
  call, documented so step 5's implementer follows this shape rather than re-deciding it ad hoc.

## API Contract

Per ADR-030 format. All changes are additive (new optional fields) — **non-breaking**.

| Surface | Before | After | Breaking? |
|---------|--------|-------|-----------|
| `queue.json` `issues.<n>` | No `route` field | Optional `route` object (12 fields, see Schema section above) | No — absent `route` preserved as today's behavior |
| `config.json` | No `adaptive_routing` / `router_confidence_thresholds` keys | Two new optional keys, defaults `true` / `{70,70,70,70}` | No — omission falls back to documented defaults |
| `findings-ledger.json` | Only `findings[]` + `next_id` | Adds sibling `routing_decisions[]` + `next_routing_id` | No — existing `findings[]` consumers unaffected; new array is additive |
| `fixtures/queue.example.json` | Two issues, no `route` | Issue `301` gains a `route` object (illustrates the schema) | No — fixture only, `V-SCHEMA-01` has no closed-schema check that would reject it |

## Execution Strategy & Stop Conditions

- Edit only the 5 declared `src/`/`fixtures/` files — no agent, script, or orchestrator prose
  changes. If implementing this reveals that any behavior (not documentation) would need to
  change to make the schema "work," **stop** — that belongs to a later ADR-004 step (#92-#98),
  not this issue.
- After editing `src/references/*.md`, run `bun run build` to regenerate all mirrors, then
  `bun run verify`. If `V-SCHEMA-01`, `V-PHASE-01`, or `V-GROUND-01` fail, fix the `src/`
  source (never hand-edit a mirror) and rebuild.
- If `bun run verify` fails on a check unrelated to this diff (pre-existing failure), stop and
  report — do not attempt to fix unrelated failures under this issue's touch-paths.
- `ground-truth.md`: only edit if, during implementation, you find it already enumerates
  `queue.json` per-issue fields somewhere this plan's research missed. Otherwise leave
  untouched and note "verified — condition does not apply" in the PR description.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` and `bun run build` on the current
      baseline (`a60493b`) to confirm both are green before touching any file.
- [ ] **AC1 — `queue-dag.md` route contract**: Add the `### \`route\` object (optional —
      ADR-004)` subsection + field table (Schema Changes §1) after the existing `### Field
      rules` table; add the one-row `route` entry to the existing `### Field rules` table.
- [ ] **AC2 — `config-template.md` adaptive routing keys**: Add `adaptive_routing` and
      `router_confidence_thresholds` to the committed JSON template and the field table
      (Schema Changes §2).
- [ ] **AC3 — `findings-ledger.md` routing-decision record shape**: Add the `## Routing
      decision records (ADR-004)` section documenting the `routing_decisions` array, id
      format, `trigger` enum, and write protocol (Schema Changes §3).
- [ ] **AC4 — `ground-truth.md` conditional check**: Re-verify it does not enumerate
      `queue.json` per-issue fields; leave the file untouched; record the verification in the
      PR description.
- [ ] **AC5 — `fixtures/queue.example.json` example route**: Add a `route` object to issue
      `301` (currently `phase: handle`, `status: blocked` — matches `computed_at_phase:
      "handle"` semantics), using the exact field values from Schema Changes §1's example.
- [ ] **AC6 — Build + verify green**: Run `bun run build && bun run verify`; confirm exit 0 and
      no new `V-*` failures; confirm `V-PLAN-01` is untouched (no logic change to
      `checkPlanArtifacts`/plan-existence gating).
- [ ] **Verify Integrity**: Run `bun test` (full suite) to confirm no test that snapshots
      `src/references/*.md` or `fixtures/queue.example.json` content regresses.
- [ ] **Documentation cross-check**: Confirm `documentation/decisions/ADR-004-adaptive-phase-routing.md`
      needs no edit (it is the source of truth this plan implements from, not a target) and
      that `documentation/decisions/INDEX.md` already lists ADR-004 (no new ADR is being
      accepted by this issue — it was already `status: proposed` before this issue).

## Sprint Contract

Done when:
1. All 5 Touch-Path files reflect the Schema Changes exactly as specified above (or, for
   `ground-truth.md`, are verified untouched with evidence in the PR description).
2. `bun run build && bun run verify` exits 0 with the regenerated mirrors committed alongside
   the `src/` diff.
3. `bun test` passes (full suite, no regressions).
4. No behavior change anywhere outside documentation/fixtures — diff review confirms zero
   edits to `src/agents/*.md`, `src/references/phase-*.md`, or any `scripts/*.ts`.
5. PR description explicitly closes AC4 (`ground-truth.md`) with the "not applicable, verified"
   note rather than silence.
