# Worker Return Schemas

Structured JSON contracts for campaign worker agents. The orchestrator validates worker output against these shapes before mutating state.

Optional: consumers may install the Cursor SubagentStop hook documented in [`hook-schemas.md`](hook-schemas.md) for machine-enforced structural validation at subagent handoff.

On a harness with a native orchestration primitive (Pattern C, see
[claude-code-native.md](claude-code-native.md)), a `schema:` option on the fan-out tool call can
mechanically enforce these same contracts at the tool-call layer — the JSON shapes below are the
schema source, unchanged. This complements, not replaces, the SubagentStop hook / `validate-worker-json.ts`
path documented in [`hook-schemas.md`](hook-schemas.md) for harnesses without a native fan-out primitive.

See [`hook-schemas.md`](hook-schemas.md) for the Cursor SubagentStop validate/resume hook
install specs and the removed-PreToolUse note (split out, issue #473).

See [`implementer-schemas.md`](implementer-schemas.md) for the `implementer` worker's JSON
return contract (split out, issue #802), and [`reviewer-schemas.md`](reviewer-schemas.md) for the
`reviewer` worker's (`## Reviewer`, `recheck`, `verification`, `verification_legs` and the shared
Finding shape).

## Planner (`planner`)

```json
{
  "status": "ready",
  "plan_path": "plans/issue-298.md",
  "track": "standard",
  "failing_checks": [],
  "clarification_markers": 0,
  "reformulation": {
    "understood": "What the planner understood the issue requires.",
    "assumed": "Assumptions taken to proceed without live confirmation.",
    "if_wrong": "What would change if an assumption is wrong — enough for an owner veto."
  }
}
```

| Field | Values | Required |
|-------|--------|----------|
| `status` | `ready` \| `blocked` \| `error` | yes |
| `plan_path` | string | when `ready`, **or** when `blocked` and `track: design` |
| `track` | `quick` \| `standard` \| `skip` \| `design` \| `brainstorm` | when `ready`, or when `blocked` and caller knows the track |
| `failing_checks` | string[] | when `blocked` |
| `clarification_markers` | number | when `ready` or `blocked` |
| `reformulation` | object — `reformulation.understood`, `reformulation.assumed`, `reformulation.if_wrong` (each non-empty string) | when `status: ready` and `track` is `quick` or `standard` — async veto surface; orchestrator posts per `phase-plan.md` § Reformulation posting (`confidence-gates.md`); absent when `blocked`; exempt for `skip`/`design`/`brainstorm` |
| `rulings_checked_at` | number | no — present only when the ledger was read |
| `ruling_conflicts` | `ruling_conflict[]` | no — defaults to `[]`; required (possibly empty) when `rulings_checked_at` is present — see § Rulings ledger (planner read-input) below |

```json
{
  "status": "blocked",
  "plan_path": ".blackhole/plans/issue-298-design.md",
  "track": "design",
  "failing_checks": ["design_pending_approval"],
  "clarification_markers": 0
}
```

### Plan quality gate checks

When `status: blocked`, `failing_checks` lists failed items:

- `low_roi` — the planner's Priority estimate is below 30 and no exemption applies (`planner.md` Step 5); no `plan_path`, `clarification_markers: 0`. Not a quality-gate failure; handling: `phase-plan.md` § Planner return format
- `touch_paths_declared` — Touch-Paths section present (`V-SCOPE-02`)
- `schema_baseline` — API/schema changes specified for standard track (`V-API-01`)
- `tdd_tasks` — TDD baseline and failing-test tasks present (`V-TEST-01/02`)
- `ac_mapping` — acceptance criteria mapped to tasks; sibling mechanical checks `critical_files_exist` / `mitigation_concrete` — Critical Files Glob-miss and Execution Strategy vague-mitigation (Standard track only, mercure `x-plan` parity, issue #459); all three computed by `bun run --cwd <repo_root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/plan-quality-gate.ts --plan-file <path> --repo-root <repo_root>` (issue #716; `--repo-root` required as of issue #891), copied verbatim into `failing_checks`
- `member_ac_mapping` — only on a plan carrying `## Issues` or the older `## Member Criteria` (group plans, `plan-template.md`): at least two members, each with at least one criterion (`#N.k:` or `AC<k>:`); added to the same CLI output. `scripts/group-check.ts` (members, criterion-to-test map, `## Group Size` budgets) is a separate CLI and never a `failing_checks` key
- `ac_sweep_conflict` / `ac_sweep_scope` / `ac_facts_literal_bump` / `touch_paths_ssot_gap` — advisory-only plan-time heuristics (sweep/retain overlap, unscoped sweep AC, frozen `facts.ts` count, Touch-Paths SSOT gaps), printed by the same CLI under `advisories` when it finds any — `ADVISORY:` rows or Quick Track `## Touch-Paths Completeness Advisory`; never `failing_checks` (#575)
- `plan_over_budget` — advisory-only: `plan-quality-gate.ts --budget` reports `plan_budget.over`, the budgets (`max_files`, `max_domains`, `max_criteria` as task count) the plan exceeds: the fixed `PR_SIZING_BUDGETS`, or those of its milestone when the queue entry carries an `initiative` (`sizingForIssue`); an `ADVISORY:` row, never `failing_checks`
- `clarification_limit` — at most 2 `[NEEDS CLARIFICATION]` markers
- `base_commit` — `plan_base_commit` stamped in frontmatter from `origin/<target_branch>` after fetch (must be an ancestor of `origin/<target_branch>`, never an unmerged local `HEAD`)
- `design_pending_approval` — design track artifact produced at `plan_path`; blocked pending the
  **mandatory** human gate (ADR-004: "no confidence bypass, human always decides"). Not a
  quality-gate failure: while `autonomy.design_autonomy` is `false`, the design track is blocked however
  complete or unambiguous the design note is. The artifact at `plan_path` carries the full
  analytical substance (Options + trade-off matrix, adversarial evaluation via multiplicity,
  component decomposition, design principles validation, refactoring impact analysis, assumption
  audit) per `planner.md`'s Design Track template — content only, no JSON field change.
  **ADR-010 D4 amendment** (dispatch still needs a recorded owner approval, ADR-069): when `autonomy.design_autonomy` is not `false`, this
  check is replaced by `scripts/design-aggregate.ts`'s deterministic verdict — see
  `planner-tracks/04-design-track.md` §4.8 and the `design-aggregate` schema below. `design_pending_approval` remains
  the outcome whenever that sub-flag is `false` or the verdict is not `ready`.
- `brainstorm_confidence_below_threshold` — brainstorm track composite confidence
  (`confidence-gates.md`) fell below the fixed threshold `80`; `blocking_question` names
  the specific product ambiguity (see § Brainstorm track below).
- `ui_pending_approval` — Quick/Standard track plan produced a `## UI Interpretation Gate`
  section (mockup + Owner said/I interpreted/Open ambiguities); blocked pending the owner's
  review of the interpretation, stamped `ui_gate: pending` in frontmatter (ADR-017). **Narrower
  than `design_pending_approval`**: that one blocks regardless of plan completeness; `ui_pending_approval` fires only when
  `route.ui: true` **and** the issue is above trivial size (`size:xs` exempt) — the plan itself
  is otherwise complete and ready, the block is narrowly on the human interpretation-review, not
  on plan quality generally. The orchestrator, not the planner, flips `ui_gate: pending` →
  `ui_gate: approved` after the owner signals approval via the existing clarify gate, or, with
  `decisions.resolve: recommended`, after it records the recommended option (`decision-parking.md` § Switch: this
  gate is not owner-gated) — see `orchestrator-delegation.md` § Planner gate. Decide mode enforces it with `scripts/plan-gate.ts`,
  which parks a plan that skipped the gate.

### Brainstorm track (optional — ADR-010 D3)

```json
{
  "status": "ready",
  "plan_path": ".blackhole/plans/issue-298-brainstorm.md",
  "track": "brainstorm",
  "artifact_path": "documentation/brainstorms/cashflow-v3-idea.md",
  "children": [
    {
      "title": "Add CSV export for cashflow ledger",
      "body": "Users need to export the cashflow ledger as CSV for offline analysis.",
      "acceptance_criteria": [
        "Export button present on the ledger view",
        "CSV includes date, amount, category columns"
      ],
      "size_estimate": "s",
      "suggested_route": { "task_type": "feature", "plan_mode": "quick" },
      "gain": 6,
      "effort": 3
    }
  ],
  "failing_checks": [],
  "clarification_markers": 0
}
```

| Field | Values | Required |
|-------|--------|----------|
| `artifact_path` | string | when `status: ready` and `track: brainstorm` |
| `children` | `child[]` | when `status: ready` and `track: brainstorm` |

`children[]` field shape (`validateBrainstormChild`, `scripts/validate-worker-json.ts`):

| Field | Values | Required |
|-------|--------|----------|
| `title` | non-empty string | yes |
| `body` | non-empty string | yes |
| `acceptance_criteria` | non-empty string[] | yes |
| `size_estimate` | `xs` \| `s` \| `m` \| `l` \| `xl` | yes |
| `suggested_route` | object `{ task_type, plan_mode }` — values from the existing `TASK_TYPES`/`PLAN_MODES` enums | yes |
| `gain` | integer 1-10 | yes |
| `effort` | integer 1-10 | yes |

```json
{
  "status": "blocked",
  "track": "brainstorm",
  "blocking_question": "Should the cashflow forecast be per-account or aggregated across all accounts?",
  "failing_checks": ["brainstorm_confidence_below_threshold"],
  "clarification_markers": 0
}
```

| Field | Values | Required |
|-------|--------|----------|
| `blocking_question` | non-empty string | when `status: blocked` and `track: brainstorm` |

### Rulings ledger (read-input)

`planner.md` § Step 3 reads `documentation/reference/product-principles.md` (the owner-rulings
ledger; entries are `### <slug>` under `## Rulings` or the older `## Ruling: <slug>`) as read-input when
present, whenever `docs_governance.enabled` resolves `true`. A plan conflicting
with an `active`-status ruling still surfaces as a `[NEEDS CLARIFICATION]` marker in the plan
output, counted by the existing `clarification_markers` field above.

**Issue #422 — ruling watermark + phase-gate re-validation** adds two optional fields, consuming
the § Step 3 read above rather than a second read path (`V-DRY-01`), so the orchestrator can stamp
a per-issue watermark and aggregate an owner-facing conflict list:

```json
{
  "status": "ready",
  "plan_path": ".blackhole/plans/issue-422.md",
  "track": "standard",
  "failing_checks": [],
  "clarification_markers": 0,
  "rulings_checked_at": 7,
  "ruling_conflicts": [
    {
      "ruling_id": "R-007",
      "summary": "Plan task T4 adds expense rows to the monthly TODO; ruling R-007 excludes expenses from the TODO.",
      "suggested_disposition": "amend"
    }
  ]
}
```

`ruling_conflicts[]` field shape (`validateRulingConflictEntry`, `scripts/lib/worker-json/validators/planner.ts`):

| Field | Values | Required |
|-------|--------|----------|
| `ruling_id` | string matching `^R-\d{3}$` | yes |
| `summary` | non-empty string | yes |
| `suggested_disposition` | `close` \| `amend` \| `proceed` (`RULING_DISPOSITIONS`) | yes |

`rulings_checked_at` is the frontmatter `rulings_revision` the planner read (absent means the
ledger was not read). An empty `ruling_conflicts` alongside `rulings_checked_at` is the explicit
all-clear that authorizes the orchestrator to stamp `queue.json`'s `rulings_checked_at` watermark
(§ Barrier triage below; `queue-dag.md` field rules); a non-empty array instead sends the issue to
`status: blocked`, `notes: awaiting-ruling-recheck`. The owner's answer `proceed` to every listed conflict
is an all-clear too: it stamps the same number.

## Design Track Critic (blind sub-invocation)

Spawned by the caller (the `campaign-chains` workflow, or the Pattern B or unharnessed orchestrator) when the planner cannot spawn them, otherwise by the planner. Returned by the Design Track's two critique-only sub-invocations described in `planner-tracks/04-design-track.md` §4.3
(Adversarial Evaluation) — **not** a new agent identity: still `subagent_type: planner`, no
`disallowedTools`/matcher change to the SubagentStop hook. Extracted from the sub-invocation's
final plain-text response using the same fenced-block-first / brace-balanced-fallback order
documented in `hook-schemas.md` (SubagentStop hook § Extraction order, `hook-schemas.md:11`).

```json
{
  "per_option_scores": {
    "Option A": { "Risk": 4, "Maintainability": 3 },
    "Option B": { "Risk": 2, "Maintainability": 5 }
  },
  "findings": [
    {
      "option": "Option A",
      "tag": "discriminating",
      "severity": "CRITICAL",
      "note": "Option A introduces an unreviewed auth bypass under concurrent writes"
    }
  ],
  "adr_citations": [
    { "adr": "ADR-007", "option": "Option A", "amendment_acknowledged": true }
  ]
}
```

| Field | Values | Required |
|-------|--------|----------|
| `per_option_scores` | `{ [option]: { [column]: number } }` — one entry per option in the primary's provisional trade-off matrix (stripped of the primary's Chosen field before spawn), scored 1-5 against `design-rubric.md`'s fixed columns/weights for this decision's type | yes |
| `findings` | `{ option, tag, severity, note }[]` | yes (empty array = no findings) |
| `adr_citations` | `{ adr, option, amendment_acknowledged }[]` — one entry per ADR a `findings[].note` cites as evidence (`planner-tracks/04-design-track.md` §4.3's ADR citation check, issue #775); critics score independently and cannot rely on the primary planner having done this check | no (omit when no finding cites an ADR; explicit `null` or non-array is rejected as `malformed-input`) |

### Finding shape (Design Track Critic)

| Field | Values | Required |
|-------|--------|----------|
| `option` | string, matches a key in `per_option_scores` | yes |
| `tag` | `discriminating` \| `domain-inherent` | yes |
| `severity` | `CRITICAL` \| `NOTABLE` \| `MINOR` | yes |
| `note` | string | yes |

Consumed by `scripts/design-aggregate.ts` (see below) as one of the 2 blind-critic inputs
alongside the primary's own weighted matrix — never as free-text critique. A `discriminating` +
`CRITICAL` finding tagged on the winning option blocks the verdict; a `domain-inherent` +
`CRITICAL` finding on the winner does not (see the `design-aggregate` schema's reasons vocabulary
below).

## Plan Critic (fresh-context sub-invocation)

A `planner` spawned to critique a plan it did not write (`orchestrator-dispatch.md` § Plan Critic). Critique-only, like the Design Track
Critic: it writes no file, changes no state and spawns nothing. It reads the title and body of the issue (each issue of a group plan) with `scripts/issue-text.ts`, the
plan file, and the repo at the plan's `plan_base_commit`; the planner's return and reasoning are not in its prompt. One pass, three lenses:

| `lens` | What to report |
|--------|----------------|
| `comprehension` | Write for yourself, in 2-5 sentences, what the plan proposes and how it says the existing code works. A paraphrase that contradicts the issue or the code is a finding |
| `implementation-readiness` | A step where the implementer must still make a design decision (API shape, error handling, data format, migration), or a claim about existing code you cannot confirm by reading it |
| `reuse` | A new helper, module or abstraction whose equivalent already exists (cite its path), and scope beyond the issue |

```json
{
  "findings": [
    {
      "lens": "implementation-readiness",
      "severity": "major",
      "plan_section": "Task Breakdown, T2",
      "evidence": "src/sync/client.ts:41 throws on a 429; the plan calls it without naming a retry or a caller that catches",
      "note": "What the sync does on a 429 is left to the implementer"
    }
  ]
}
```

| Field | Values | Required |
|-------|--------|----------|
| `lens` | `comprehension` \| `implementation-readiness` \| `reuse` | yes |
| `severity` | `blocker` (built as written, the plan does the wrong thing) \| `major` (the implementer has to guess, or duplicates code) \| `nit`; stored in the ledger as `BLOCK`, `WARN` and `INFO` | yes |
| `plan_section`, `evidence`, `note` | non-empty string; `evidence` quotes the plan or cites `path:line` | yes |

When `scripts/issue-text.ts` prints no text of an issue, return `{"findings": [], "not_read": "<what it said>"}`: the audit did not run.
Without `not_read`, an empty `findings` list means the plan holds. The record step (`orchestrator-dispatch.md` § Plan Critic) refuses any other shape; the
SubagentStop hook accepts a critic return in place of the planner contract. A ledger row names the lens's V-code (`comprehension`
`V-DOCFACT-01`, `implementation-readiness` `V-API-01`, `reuse` `V-INT-02`) but keeps the severity the critic gave, not the one of the V-code
table: that table rates a defect in delivered code, the critic a gap in a plan.

## Router (`router`)

<!-- shape: exhaustive -->
```json
{
  "status": "routed",
  "route": {
    "needs_split": false,
    "needs_clarification": false,
    "needs_research": false,
    "needs_investigation": true,
    "needs_design": false,
    "needs_brainstorm": false,
    "needs_analysis": false,
    "task_type": "bugfix",
    "plan_mode": "quick",
    "security_review_required": false,
    "docs_impact": false,
    "ui": false,
    "confidence": { "split": 95, "design": 80, "plan_mode": 70, "security": 90, "docs": 85, "brainstorm": 20, "analysis": 70, "ui": 85 },
    "body_hash": "<sha256 hex digest — see queue-dag.md § body_hash algorithm for the exact convention>",
    "computed_at_phase": "handle",
    "revision": 1
  },
  "trigger": "initial",
  "local_analyze": null,
  "rationale": "plan_mode confidence 55 is below threshold 70; cautious full plan_mode default applies pending local-analyze scan."
}
```

| Field | Values | Required |
|-------|--------|----------|
| `status` | `routed` \| `error` | yes |
| `route` | object | when `routed` (`null` when `error`) |
| `trigger` | `initial` \| `clarify-resolved` \| `research-landed` \| `investigation-landed` \| `analysis-landed` \| `adoption` | when `routed` |
| `local_analyze` | object \| `null` | when `routed` (`null` when `error`, or when the confidence-boost mechanism did not trigger) |
| `rationale` | string (≤500 chars, non-empty when present) | no — when any `route.confidence.<flag>` is below its threshold; orchestrator copies verbatim into `routing_decisions` |
| `error` | string | when `status: error` |

`route`'s own field names, enum values, and types are frozen — see `queue-dag.md` § `route`
object (not re-tabulated here). `local_analyze`'s shape (`triggered`, `reason`,
`touch_paths_scanned`, `matches[]`, `security_review_required_raised`,
`plan_mode_confidence_boosted`) is frozen — see `findings-ledger.md` § "Routing decision
records" (not re-tabulated here). The router never writes `queue.json` or
`findings-ledger.json` directly (single-writer-orchestrator invariant, `blackhole-state.md` §
Single-writer invariant): the orchestrator constructs and appends the `routing_decisions`
ledger row — assigning `id` from `next_routing_id`, `issue_ref` from spawn context, and
`created_at` = now — from this returned JSON, at triage time (`orchestrator-runtime.md` § Triage).

```json
{
  "status": "error",
  "route": null,
  "trigger": "initial",
  "local_analyze": null,
  "error": "gh issue view failed: not found"
}
```

## Investigator (`investigator`)

```json
{
  "status": "complete",
  "note_path": "plans/issue-298-investigation.md",
  "sub_mode": "investigate",
  "confidence": 85,
  "computed_at_revision": 2
}
```

Analyze sub-mode example:

```json
{
  "status": "complete",
  "note_path": "plans/issue-298-analysis.md",
  "sub_mode": "analyze",
  "confidence": 75,
  "computed_at_revision": 1
}
```

| Field | Values | Required |
|-------|--------|----------|
| `status` | `complete` \| `blocked` \| `error` | yes |
| `note_path` | string | when `complete` or `blocked` |
| `sub_mode` | `research` \| `investigate` \| `analyze` | when `complete` or `blocked` |
| `confidence` | number 0-100 | when `complete` or `blocked` |
| `computed_at_revision` | number (= `route.revision` at spawn time; `0` = route not yet recorded, decide-mode) | when `complete` or `blocked` |
| `escalation_trigger` | `hypotheses_exhausted` | when `blocked` (`investigate` sub-mode's only blocked path) |
| `error` | string | when `status: error` |

```json
{
  "status": "error",
  "note_path": null,
  "sub_mode": "investigate",
  "confidence": null,
  "computed_at_revision": null,
  "error": "gh issue view failed: not found"
}
```

The note file itself (not this JSON envelope) carries its own fixed frontmatter — `issue`,
`sub_mode`, `confidence`, `computed_at_revision` — plus required sections per sub-mode
(`investigate` → Symptoms/Hypotheses/Root Cause/Resolution; `research` → Executive
Summary/Findings/Sources; `analyze` → Conventions Catalog/Architecture Coherence/Performance
Baselines). Full behavioral spec: `investigator.md` (not duplicated here).

**Path convention**: `plans/issue-N-research.md` (research sub-mode),
`plans/issue-N-investigation.md` (investigate sub-mode), or `plans/issue-N-analysis.md` (analyze
sub-mode) — co-located with `plans/issue-N.md`, mirroring `planner.md`'s Design Track
sibling-artifact convention (`plans/issue-N-design.md`).

### `escalation_trigger` (required when `blocked` — `investigate` sub-mode only, issue #454)

Shares the Implementer section's field/shape (`V-INT-03`). Always set to `hypotheses_exhausted`
when the ranked hypothesis set — including the regenerated attempt (`investigator.md` §
`investigate` sub-mode) — is fully refuted without a confirmed root cause; `note_path` is still
present (the investigator always writes its note). The investigator never omits this field and
never tracks its own escalation history — it reports exhaustion identically every time. Whether
this is a first or bounded second exhaustion is orchestrator-side state, tracked solely via
`queue.json` `notes` by `orchestrator-dispatch.md` § Investigator Escalation Dispatch, and never
signaled through this field's presence or absence.

```json
{
  "status": "blocked",
  "note_path": "plans/issue-298-investigation.md",
  "sub_mode": "investigate",
  "confidence": 40,
  "computed_at_revision": 2,
  "escalation_trigger": "hypotheses_exhausted"
}
```

## Hunter (`hunter`)

```json
{
  "status": "complete",
  "kind": "quickwins",
  "wave": 3,
  "territory": {
    "bands_scanned": ["src/agents", "src/references"],
    "exhausted": false
  },
  "findings": [
    {
      "kind": "quickwins",
      "file": "src/agents/orchestrator.md",
      "line": 88,
      "summary": "Dead conditional branch never reached after ADR-004 routing landed",
      "evidence_snippet": "if (route.needs_split && false) { ... }",
      "rationale": "The `&& false` makes this branch unreachable; safe deletion reduces confusion for future readers",
      "gain": 4,
      "effort": 1,
      "severity": "LOW",
      "verification": "CONFIRMED"
    }
  ]
}
```

| Field | Values | Required |
|-------|--------|----------|
| `status` | `complete` \| `error` | yes |
| `kind` | one of `kaizen.kinds` (e.g. `quickwins`, `best-practices`, `coverage`, `refactor`, `bug`) | yes |
| `wave` | number | yes — the number given at spawn time, printed by `scripts/hunt-wave.ts` |
| `territory.bands_scanned` | string[] | yes — only a band whose rows or files you read in full this wave, merged into `hunt_state.kinds.<kind>.bands_done` on completion; leave out a band whose list came back truncated or failed to load |
| `territory.exhausted` | boolean | yes — whether no unscanned bands remain for this kind |
| `findings` | finding[] | yes (empty array = nothing found this wave) |
| `degraded` | boolean | when `true`: no heuristic of the kind could run (e.g. no test runner), so `findings` and `territory.bands_scanned` are empty and `territory.exhausted` is `false`. Such a wave is not a dry one (`phase-loop.md` § Kaizen hunt dispatch, step 5) |
| `error` | string | when `status: error` |

### Finding shape (Hunter)

| Field | Values | Required |
|-------|--------|----------|
| `kind` | matches envelope `kind` | yes |
| `file` | string | yes |
| `line` | number | yes |
| `summary` | string | yes |
| `evidence_snippet` | string | yes — verbatim excerpt proving the finding is real, not hypothetical |
| `rationale` | string | yes |
| `gain` | integer 1-10, per the kind's calibration table | yes |
| `effort` | integer 1-10, per the kind's calibration table | yes |
| `severity` | `LOW` \| `MEDIUM` \| `HIGH` \| `BLOCK` | yes |
| `verification` | `CONFIRMED` \| `STALE` | yes |

Two gaps of one kind at the same `file` and `line` are one finding whose `summary` names each: the
ledger keeps one row per location, so a second finding there would be dropped as a duplicate.

The hunter runs its verification pass unconditionally before returning: only `CONFIRMED`
findings may be filed as issues — filing an unverified finding is `V-HUNT-01` (BLOCK).
`STALE` findings (evidence no longer matches current source) are dropped, never filed.
`gain`/`effort` are integers 1-10, anchored by the kind's calibration table (`src/references/hunt/`,
issue #198) — the hunter itself does not compute `Priority`; the orchestrator computes
`Priority = Gain * (11 - Effort)` and gates filing against the fixed `30` priority floor and `10`-issue wave cap — a wave that files
more than `10` issues, or below `30`, is `V-HUNT-02` (WARN). One wave per spawn: the hunter never loops
internally across waves.

```json
{
  "status": "error",
  "kind": "quickwins",
  "wave": null,
  "territory": null,
  "findings": [],
  "error": "gh issue view failed: not found"
}
```

## Review aggregate (`scripts/review-aggregate.ts`)

Orchestrator invokes after `reviewer` completes. Not a worker agent — deterministic script output:

```json
{
  "status": "approved",
  "findings": [],
  "blockers_count": 0,
  "lgtm": true,
  "pareto_candidates": [],
  "unresolved_recheck": []
}
```

| Field | Values | Required |
|-------|--------|----------|
| `status` | `approved` \| `changes_requested` \| `rethink` \| `error` | yes — `rethink` is not LGTM (`review-core.md` § Review convergence) |
| `findings` | finding[] | yes |
| `blockers_count` | number | yes |
| `lgtm` | boolean | yes |
| `pareto_candidates` | `{ summary, priority, file }[]` | yes (may be empty) |
| `unresolved_recheck` | `{ finding_id, verdict, reason }[]` | yes (may be empty) — issue #485: a `recheck[]` `verdict: fixed` entry whose `finding_id` could not be linked to one prior finding: none has that ledger `id`, or a state merge renumbered findings and it can name two (`findings-ledger.md` § Status transitions); non-empty forces `lgtm: false` |
| `criteria_gaps` | `{ issue, reason, criterion? }[]` | only on a batch PR (two or more members from `--pr-body-file` and `--group-members`) — `reason` is `no-verdicts` (member has no `criteria[]` row), `missing-criterion` (a criterion the plan's `## Issues` lists has no row) or `unmet` (row `verdict: FAIL`); non-empty forces `lgtm: false`. A group member with no `Closes` line is a `V-GIT-01` BLOCK finding instead |
| `rechecked` | `{ ledger_id, vcode, file }[]` | only with `--review-iteration` — fresh findings dropped as repeats of an already-ledgered root cause |
| `error` | string | when `status: error` |

Each `findings[]` entry additionally carries `issue_ref: number` and `pr_ref: number | null`
stamped by the script (issue #754) — never present on the raw `reviewer` input's Finding shape
(`reviewer-schemas.md` § Finding shape (shared)), only on this aggregator's stamped output.

CLI: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/review-aggregate.ts --reviewer-file <path> --issue-ref <N> [--pr-ref <P>] [--prior-file <ledger-rows.json>] [--verification-file <verification-entries.json>] [--review-iteration <N>] [--base-ref <PR base branch>] [--repo-dir <PR worktree>] [--head <PR head ref>] [--pr-body-file <path>] [--group-members <a,b,...>] [--plan-file <path>] --audit-context-file <audit-context.json> --reviewer-agent <agent type spawned> [--direct-review]`

`--audit-context-file` (built by `scripts/audit-context.ts`) is required and the CLI exits non-zero without it (V-AUDIT-01); `--direct-review` (an orchestrator review that spawned no reviewer) is accepted only with that context and only for a docs-only diff on which no other module trigger holds; otherwise the CLI exits non-zero.

`--base-ref` (ADR-134) enables the slop citation check. Without it, or when it does not resolve, every `V-UX-09`/`V-UX-10` `BLOCK` downgrades with an `[unverified slop citation: no-base-ref]` or `ref-unresolved` caveat.

`--pr-body-file` names the PR description, passed on every PR: an AI attribution line in it, or in a commit message on `--base-ref..--head` (read from `origin/<base>` when that resolves), is a `V-GITATTR-01` BLOCK finding. Only a line that starts with the attribution counts; in the PR body a closed fenced code block is skipped, while a commit message is read whole. A source the script cannot scan (no `--pr-body-file`, an unresolvable base) is a stderr warning, not a pass. To clear a commit hit, reword that commit and push the PR branch with `--force-with-lease`; GitHub's squash merge would otherwise carry the trailer onto `main`. Its `Closes`/`Fixes`/`Resolves #N` lines (one keyword per issue) are the member set. `--group-members` adds the queue's `group_members`; `--plan-file` supplies the criterion ids from the plan's `## Issues` (a row may name `#N.k` or `AC<k>`; the older `## Member Criteria` is still read). Both are omitted for a single-issue PR, whose one-member set audits nothing.

`--verification-file` (issue #439, § `verification` above) points to the independent security
verification spawn's own `verification[]` array, serialized as a plain JSON array — omitted
entirely on a review pass that spawned no verification (`review-core.md`
§ Independent security verification step 1), with no
change to `AggregateOutput`'s shape either way.

## Design aggregate (`scripts/design-aggregate.ts`)

Orchestrator/planner invokes when `autonomy.design_autonomy` is not `false`
(`planner-tracks/04-design-track.md` §4.8, ADR-010 D4). Not a worker agent — deterministic script output the planner
reads but never overrides:

```json
{
  "status": "blocked",
  "winner": null,
  "reasons": ["dominance"],
  "scorer_results": [
    { "scorer": "primary", "winner": "Option A", "margin": 20 },
    { "scorer": "critic_a", "winner": "Option A", "margin": 20 },
    { "scorer": "critic_b", "winner": "Option A", "margin": 20 }
  ]
}
```

| Field | Values | Required |
|-------|--------|----------|
| `status` | `ready` \| `blocked` | yes |
| `winner` | string \| `null` — the winning option name when `ready`; always `null` when `blocked` | yes |
| `reasons` | `("dominance" \| "disagreement" \| "critical-finding" \| "breaking-consumer" \| "unverified-adr-citation" \| "malformed-input")[]` — every failed condition, `[]` when `ready` | yes |
| `scorer_results` | `{ scorer: "primary" \| "critic_a" \| "critic_b", winner: string \| null, margin: number \| null }[]` — `[]` on `malformed-input` (scoring never ran) | yes |
| `detail` | string | when a `malformed-input` reason needs a human-readable diagnostic |

`unverified-adr-citation` (issue #775) fires when any declared `adr_citations[]` entry — primary
or either critic — names an ADR whose ground-truth `has_amendment` (resolved from the live ADR
tree by the CLI entrypoint's `resolveAdrAmendmentTruth`, never self-reported) is `true` while
`amendment_acknowledged` is `false`. No new V-code — same convention as the four other reasons,
none of which carry one either.

`malformed-input` fails closed on structural anomalies rather than normalizing or throwing:
`adr_citations` on `primary` or either critic must be omitted (absent/`undefined`) when empty or a
valid `{ adr, option, amendment_acknowledged }[]` array — an explicit `adr_citations: null` or any
non-array value is preserved through `resolveAdrAmendmentTruth` and returns `status: "blocked"`
with `reasons: ["malformed-input"]`. Likewise, passing a non-array `critics` value to
`resolveAdrAmendmentTruth` + `aggregateDesign` passes through without throwing and yields the
same fail-safe `blocked` / `malformed-input` output (the CLI entrypoint also rejects a top-level
non-array `critics` envelope with exit 1).

CLI: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/design-aggregate.ts --input-file <path> [--repo-root <path>]`

## Auditor (`auditor`)

Returned by the audit route (`audit-route.md`); the run is read-only against the audited repo's source.

| Field | Values | Required |
|-------|--------|----------|
| `status` | `complete` \| `blocked` \| `error` | yes |
| `issue` | the audit issue number | yes |
| `audited_repo` | `owner/name` from the issue, not `config.json` `repo` | when `complete` |
| `dimension` | a dimension of the vendored audit contract | when `complete` |
| `mode` | the audit mode from the issue title | when `complete` |
| `report_path`, `findings_path` | repo-relative paths in the audited repo | when `complete` |
| `pr` | `{number, url, draft}` with `draft` always `true`, or `null` | when `complete` |
| `remediations` | `{finding_id, issue, dedup}`: `dedup` is `new` (issue filed) \| `open-issue` \| `prior-run` \| `ledger` \| `below-threshold` (Priority under the filing floor; `issue` is `null` for every value but `new`) | when `complete` |
| `note` | string | when `blocked` or `error` |

The `findings.json` shape is the vendored contract's (`scripts/lib/audit-findings.ts`), not a second
schema here.

## Partial result (`status: partial`, `stop --now` leg B, issue #492)

A worker's answer to the Flush Request (`orchestrator-handoff.md` § Flush request) — the response shape that
section deliberately left undefined. `status: partial` is now a valid value on every role's
status enum (`planner`, `implementer`, `reviewer`, `router`, `investigator`, `hunter`, `auditor`) via one
shared `PARTIAL_STATUS` constant appended to each role's enum array
(`scripts/lib/worker-json/constants.ts`) — composed onto each role's existing return shape,
never a parallel schema (`V-DRY-01`, the issue's own framing: "a partial result is not a
smaller complete result").

```json
{
  "status": "partial",
  "phase_reached": "implement",
  "partial_result": {
    "work_done": "Implemented the endpoint and its unit tests; PR not yet opened.",
    "work_remaining": "Open PR, run lint, write PR description.",
    "worktree_disposition": "pushed",
    "branch": "blackhole/issue-492"
  }
}
```

| Field | Values | Required |
|-------|--------|----------|
| `status` | `partial` | yes |
| `phase_reached` | `handle` \| `plan` \| `implement` \| `review` (`queue-dag.md`'s phase enum, reused) | yes |
| `partial_result.work_done` | non-empty string | yes |
| `partial_result.work_remaining` | non-empty string | yes |
| `partial_result.worktree_disposition` | `pushed` \| `clean` \| `dirty-uncommitted` | yes |
| `partial_result.branch` | string \| `null` | required when `worktree_disposition: pushed`, else `null` |

**Not a smaller `complete`.** `evidence` and `sprint_contract_status`/`ac_results[]` (§§ above)
stay absent — both hold conditions key on `status: complete` specifically
(`phase-implement.md` §§ Unverified-claim hold, Sprint Contract hold), which a partial return
never claims. The honesty bar is narrative (`work_done`/`work_remaining` non-empty,
structurally enforced by `scripts/validate-worker-json.ts`), deliberately weaker than
`evidence`'s `{command,result}` pair: a worker mid-flush inside its 20-minute grace window
(`phase-stop.md` § `stop --now` tier step 2) cannot always re-run verification before
returning.

**`worktree_disposition: dirty-uncommitted`** names the genuinely-incomplete case the issue
calls out — the Flush Request's obligation 3 ("commit and push whatever is already changed")
was not satisfiable in the grace window. It never authorizes worktree removal:
`blackhole-protocol.md` § Branch & Worktree Hygiene's dirty-check refusal applies exactly as to
any other dirty tree.

**Consumer**: `orchestrator-runtime.md` § Triage's Partial-result ingest procedure — queue
phase never advances past `phase_reached`; disposition and branch are recorded via the
existing free-form `notes` convention (`queue-dag.md`), never a new queue schema field.
<!-- GENERATED by scripts/build.ts from src/references/worker-schemas.md — do not hand-edit -->
