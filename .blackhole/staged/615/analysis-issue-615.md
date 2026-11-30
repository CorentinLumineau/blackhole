---
issue: 615
sub_mode: analyze
type: analysis
status: current
review_trigger: on file change
confidence: 82
computed_at_revision: 1
---

## Conventions Catalog

Evidence gathered from the issue's declared touch-paths (`scripts/checks/plan-quality-gate.check.ts`, `src/agents/planner.md`) and their established integration neighbors. Usage counts are repo-wide occurrences in `scripts/` and `src/` (excluding generated dist trees).

| Pattern | Source | Usage count | Relevance to #615 |
|---|---|---:|---|
| **Planner performs check at Step 8; check module supplies pure, fixture-testable reference** | `plan-quality-gate.check.ts:6-13`, `planner.md:58-64` | 6 mechanical gate checks share this split (`critical_files_exist`, `mitigation_concrete`, `ac_sweep_conflict`, `ac_sweep_scope`, plus three `V-PLANGATE-*` grounding checks) | Any Touch-Paths completeness detector should follow the same split: prose + `## Quality Gate Results` row in `planner.md`, pure function + fixtures in `plan-quality-gate.check.ts`. |
| **Blocking vs advisory gate tier** | `planner.md:64`, `worker-schemas.md:66`, `plan-quality-gate.check.ts:82` | 5 blocking `failing_checks` values; 2 advisory-only (`ac_sweep_conflict`, `ac_sweep_scope`) | Issue AC3 prefers advisory framing. The #575 precedent is the binding template: export a pure finder, never add to `failing_checks`, surface as `ADVISORY:` in `## Quality Gate Results`. |
| **`extractBacktickPaths` for Touch-Paths / Critical Files parsing** | `plan-quality-gate.check.ts:22-25` | 3 call sites in this file (`findMissingCriticalFiles`, `findUnscopedSweepACs`, exported for tests) | Reuse for reading `## Touch-Paths` bullets — do not introduce a second backtick-path extractor (`V-INT-02`). |
| **`findMissingGateMarkers` grounding across two SSOT files** | `plan-quality-gate.check.ts:154-168`, `design-track.check.ts:55-72` | 8+ check modules import from `check-common.ts` | If a new advisory token is added (e.g. `touch_paths_ssot_gap`), `PLAN_QUALITY_GATE_REQUIRED_MARKERS` and `worker-schemas.md` § Plan quality gate checks must both name it — same `V-PLANGATE-01` shape. |
| **`## Quality Gate Results` table in Standard Track plans** | `plan-template.md:92-101`, `planner.md:62` | Required on every Standard Track plan; Quick Track omits the heading | A new advisory row belongs in this table as `PASS \| ADVISORY`, matching `ac_sweep_conflict` / `ac_sweep_scope`. Quick Track plans (#449 was Quick) would not display it unless template is extended — same section-presence gating as #459 AC3. |
| **`touch_paths_declared` is presence-only** | `planner.md:58`, `worker-schemas.md:62`, `phase-plan.md:70` | 1 gate token; no mechanical completeness function exists | Confirms the gap: Step 8 says "Ensure all Touch-Paths are declared explicitly" but performs no cross-file consequence scan. |
| **Hot-file lock awareness in plans** | `config.json:38-40`, `issue-611.md:133-142`, `issue-449.md:52-54` | 2 hot files (`facts.ts`, `blackhole-vcodes.md`) | Plans already cite hot-file contention in `## Critical Files` / Objective prose, but nothing ties a declared `blackhole-vcodes.md` edit to the paired `facts.ts` constant. |
| **`EXPECTED_CHECK_COUNT` bump discipline** | `facts.ts:139-147`, `issue-611.md:72-75`, `issue-611.md:240-245` | 3 primary citations in campaign plans; enforced at verify-time via `verify.ts:34-37` (warn only) | Establishes that planners *can* reason about SSOT constants — the failure mode is selective attention, not ignorance of the pattern. |

## Architecture Coherence

### Confirmed defect class

The plan quality gate validates **declaration presence**, not **declaration completeness**. Two confirmed instances share one root cause but expose different blind spots:

| Instance | Plan declared | Mechanically forced but omitted | Why gate missed it |
|---|---|---|---|
| **#606 / PR #606 (issue #449)** | `blackhole-vcodes.md`, `reviewer.md` only | `scripts/lib/build/facts.ts` (`VCODE_TABLE_ROW_COUNT`); `scripts/verify.ground-truth.test.ts` (hardcoded row literal) | `touch_paths_declared` PASS — section existed. Plan explicitly argued `EXPECTED_CHECK_COUNT` untouched because no new `scripts/checks/*.ts` module (`issue-449.md:24-25`) — considered the adjacent constant, missed `VCODE_TABLE_ROW_COUNT` named by `V-GROUND-01` (`ground-truth.check.ts:87`). |
| **#611 plan (inverse)** | `facts.ts` listed (for `EXPECTED_CHECK_COUNT` bump when adding `inline-schema-drift.check.ts`) | Same `facts.ts` line for `VCODE_TABLE_ROW_COUNT` (two new V-code rows in `blackhole-vcodes.md`, Tasks 4–5) | Would **not** surface as `V-SCOPE-02` — `facts.ts` was already in Touch-Paths; only the *purpose within the file* was incomplete. A diff-vs-plan detector alone cannot catch this. |

Both instances are logged in `queue.json` issue #615 `notes` and `findings-ledger.json` `F-00187` (resolved, fault attributed to plan not worker).

### Distinct from sibling issues

- **#603** (spawn-time Touch-Paths amendment): orchestrator widens scope ephemerally without plan record — different actor, different phase. `orchestrator-dispatch.md` § Spawn-Time Touch-Paths Amendment closes that path; #615 closes planner-side completeness.
- **#575** (AC satisfiability): same *shape* one field over — gate checks ACs exist, not that they are mutually satisfiable. #575's remedy (`ac_sweep_conflict`, `ac_sweep_scope` advisory heuristics in `plan-quality-gate.check.ts:70-103`) is the closest architectural precedent for #615's remedy.

### Recommended architectural fit (for planner to weigh)

Issue body offers three directions; evidence supports **direction 2 (narrow advisory SSOT-pair map)**, optionally supplemented by a short **direction 1 checklist bullet** in `planner.md` Step 8 — not all three.

Rationale:

1. **Direction 2** is mechanically narrow, fixture-testable, and matches #575 / `inline-schema-drift.check.ts` (#611) detective-backstop pattern. A declared map of trigger → forced companion paths would have caught #606 exactly (`blackhole-vcodes.md` row mint → `facts.ts` + `VCODE_TABLE_ROW_COUNT`).
2. **Direction 1 alone** (prose checklist) repeats the failure mode that produced #606 — the planner already reasoned about one constant and missed its neighbor. Prose without a pure reference function drifts silently (`V-PLANGATE-01` exists precisely to prevent that).
3. **Direction 3** (accept + implementer self-declaration) worked once because the implementer was instructed to flag deviations; it is not enforced and produced hot-file contention (`facts.ts` locked to #482 while #449's implementer also needed it — constants ~116 lines apart, no hunk collision by luck).

### Module boundary constraints

| Concern | Boundary |
|---|---|
| **Do not duplicate `V-GROUND-01`** | `ground-truth.check.ts` runs at `bun run verify` after implementation. #615 is plan-time, pre-implement. |
| **Do not block on `failing_checks`** | Issue AC3: advisory preferred; false positives on legitimate single-side edits. |
| **Do not conflate with `critical_files_exist`** | That check Globs `## Critical Files` for *existence on disk* of pre-existing sensitive files (`planner.md:137-138`). `facts.ts` is often correctly listed in Critical Files (#611) while still missing the right constant — different question. |
| **Touch-paths within declared file** | #611 shows completeness is not only "file X missing from list" but "right edit site within declared file X". Initial detector should flag **missing companion files**; constant-level completeness inside an already-declared `facts.ts` is a second-order extension (higher false-positive risk, out of scope for cheapest fix). |
| **`worker-schemas.md` headroom** | At 941/950 LOC (`issue-611.md:87-88`). Prefer extending `plan-quality-gate.check.ts` + minimal `planner.md` Step 8 bullet over a large `worker-schemas.md` expansion. |

### Proposed SSOT-pair map (seed set for advisory check)

These relationships are **documented in check prose** today — discoverable without inventing new infrastructure:

| Trigger (plan declares editing…) | Mechanically forces also declaring… | Independent guard that names the link |
|---|---|---|
| `src/references/blackhole-vcodes.md` when task text indicates **row add/mint** (`mint`, `new row`, `insert.*table row`, `V-.*row`) | `scripts/lib/build/facts.ts` (for `VCODE_TABLE_ROW_COUNT` bump) | `V-GROUND-01` (`ground-truth.check.ts:85-88`); `facts.ts:30-31` comment; `ground-truth.md:8-11` |
| `scripts/checks/*.check.ts` **new file** or task text indicates **new check module** | `scripts/lib/build/facts.ts` (for `EXPECTED_CHECK_COUNT` bump) | `verify.ts:34-37`; `facts.ts:139-145` |

Optional third pair (lower priority, more false positives):

| Trigger | Forces | Guard |
|---|---|---|
| `src/agents/*.md` add/remove | `scripts/lib/build/facts.ts` (`AGENT_NAMES`) + `AGENTS.md` roster | `V-GROUND-01`, `V-DOCTABLE-01` |

The #606 worked test (issue AC2): a fixture plan whose `## Touch-Paths` lists only `` `src/references/blackhole-vcodes.md` `` and `` `src/agents/reviewer.md` `` with Task Breakdown text "Mint two new V-code rows" must produce an advisory finding naming the missing `` `scripts/lib/build/facts.ts` `` companion.

False-positive guardrails to preserve (issue AC3):

- Editing `blackhole-vcodes.md` for **severity/wording-only** changes with no row-add language → no finding.
- Plan already lists `facts.ts` → no finding (covers #611's declared-file case; does not catch wrong-constant-within-file — acceptable deferral).
- Quick Track plans without `## Quality Gate Results` → advisory computed in Step 8 but surfaced only if section exists, or extend Quick template (planner decision).

### Suggested artifact shape

```
plan-quality-gate.check.ts:
  TOUCH_PATH_SSOT_PAIRS: { triggerPattern, forcedPath, advisoryCode }[]
  findTouchPathSsotGaps(touchPathsSection, planBody): { trigger, missing, reason }[]

planner.md Step 8:
  * touch_paths_ssot_gap (advisory): run findTouchPathSsotGaps on ## Touch-Paths + ## Task Breakdown

verify.plan-quality-gate.test.ts:
  #606 fixture → flags missing facts.ts
  facts.ts already declared → no finding
  blackhole-vcodes wording-only edit → no finding
```

New `V-PLANGATE-*` grounding check only if a new marker string is introduced — follow #534 split pattern.

## Performance Baselines

No measurable runtime baseline exists for plan-quality gate parsing — all functions are pure in-memory string scans with no I/O in the hot path (`plan-quality-gate.check.ts:27-33` injects `exists` for testability only).

Relevant **static budgets** that constrain how much logic can land in the touch-paths:

| Surface | Budget | Current pressure | Source |
|---|---|---|---|
| `scripts/checks/*.check.ts` (any single file) | 218 LOC file / 68 LOC per `check*()` fn | `plan-quality-gate.check.ts` is 219 lines — already at the glob-class ceiling | `facts.ts:109`, `CONTENT_GATE_BUDGETS` |
| `src/agents/planner.md` | 712 LOC file / 350 LOC max `##` section | Step 8 is dense; new bullet should be one advisory item, not a new `##` section | `facts.ts:106-107` |
| `src/references/worker-schemas.md` | 950 LOC file | 9 lines headroom — avoid large schema edits | `issue-611.md:87-88` |

Verify suite scale (context only, not a plan-gate latency concern): `EXPECTED_CHECK_COUNT = 64` domain checks at implementation time (`facts.ts:147`).
