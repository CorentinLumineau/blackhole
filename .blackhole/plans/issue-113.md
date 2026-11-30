---
issue: #113
plan_base_commit: 7c32c17
track: standard
---

# Plan - Issue #113

## Objective

Restore the process-discipline mechanisms x-fix and x-refactor's live gates existed to produce,
which #94 (merged PR #101) dropped when it ported their *outcome* claims into `planner.md`'s
Quick track and `implementer.md`'s `execution_mode: refactor-strict` branch without their
*mechanism*. This is ADR-004's Amendment (Skill-Portage Fidelity Audit, 2026-07-08), the
corrected specs for `task_type: bugfix` + `plan_mode: quick` (x-fix parity) and
`execution_mode: refactor-strict` (x-refactor parity).

**Two AC clusters, one PR (see Decision Record 4 for why not split)**:

- **x-fix parity**: `plan_mode: skip` stays a distinct, deterministic "no code change needed"
  bypass — never x-fix's job. The real x-fix analog, Quick track for a bug fix, gains an
  unconditional **Root-Cause Verification gate** (short Decision Record — root cause,
  alternatives considered, why this fix — before any edit, same "no bypass" shape as
  `needs_design`), **escalation triggers** (2 failed fix attempts → signal for re-route via
  `investigator.investigate`; Touch-Paths overrun (3+ files) → signal to escalate `plan_mode` to
  `full`), and a **Scout Check** (one in-scope improvement to touched code, recorded as an
  Improvement Record in the PR description).
- **x-refactor parity**: `execution_mode: refactor-strict` gains an unconditional **Refactoring
  Verification gate** (Decision Record — deep vs. shallow choice, coupling-impact assessment —
  before the first edit, reusing the same Decision-Record mechanism as the bugfix gate above),
  **per-step commit/rollback** (each incremental change tested and committed before the next; a
  failing step reverts to the last known-good commit), and **Scout Check restored as in-scope**
  — `implementer.md`'s current "Continuous Discovery" step (step 7) inverts x-refactor's actual
  "leave it better than you found it" discipline by telling the worker *not* to fix what it
  notices. For `refactor-strict` specifically (and bugfix-quick above), one in-scope improvement
  is expected and recorded, not deferred.

**Not new scope**: no new agent, no new planner track, no new `execution_mode`/`plan_mode`
enum value. This issue extends the *existing* Quick track and the *existing*
`refactor-strict` branch with the discipline ADR-004 always intended them to carry.

## Touch-Paths

Issue-declared, exactly as stated (no extensions this issue — see Decision Record 4):

- `src/agents/planner.md` — Quick Track section (light touch: a `task_type` awareness note +
  frontmatter stamp instruction + one clarifying sentence distinguishing Skip from Quick-bugfix)
  and Skip Track section (one clarifying cross-reference sentence, AC1).
- `src/agents/implementer.md` — new "Bugfix Gate" subsection, extended "Execution Mode" section
  (refactor-strict bullet gains the Refactoring Verification gate + per-step commit/rollback),
  step 7 "Continuous Discovery" made conditional (Scout Check restored as in-scope for the two
  gated cases only), return-format prose gains two new optional fields.
- `src/references/worker-schemas.md` — Implementer contract field table gains `task_type` and
  `escalation_trigger` (both optional), each with a short explanatory subsection mirroring the
  existing `execution_mode` subsection's "Non-goal for this issue" disclaimer style. One-line
  cross-reference to the Scout Check / Improvement Record convention (content spec stays in
  `implementer.md` — `V-DRY`).
- `src/references/phase-implement.md` — "`execution_mode` branches" section gains a parallel
  `task_type` / Bugfix Gate subsection; the "Worker prompt must include" § Tool guidance bullet
  extended to carry `task_type` + Decision Record + Scout Check expectations alongside the
  existing `execution_mode` carry-through.

**Generated, not hand-edited** (commit alongside, produced by `bun run build`): the derived
per-target copies of all 4 files under `.cursor/`, `.claude/`, `.claude-plugin/`,
`.gemini-plugin/`, `codex-agents/`, `codex-skills/`, `plugins/`, root-level `agents/`/
`references/`/`skills/`, `.agents/build/`. `V-BUILD-01` fails the build if these are left dirty.

**Explicitly out of scope** (do not touch):
- `src/agents/orchestrator.md` — no dispatch logic computes or passes `task_type`/`plan_mode`
  to implementer at spawn time yet; that's `router` agent output consumption, still future work
  (mirrors `phase-implement.md`'s own existing "Non-goal for this issue: no orchestrator
  dispatch logic reads `route.task_type` or selects `execution_mode` yet" disclaimer for
  `execution_mode`, extended identically to `task_type` here — see Decision Record 4).
- `src/agents/reviewer.md` — Scout Check / Improvement Record *consumption* by the reviewer
  (checking the PR description actually contains one) is not touched. `execution_mode:
  docs-only` parity is a separate, deliberately-sequenced-after issue (#114 — `depends_on: [113]`
  in `queue.json`, shares these same two files, serialized to avoid conflicts).
- `scripts/validate-worker-json.ts`, its test file, `fixtures/worker-json/*` — no new enum
  validation added for `task_type`/`escalation_trigger` on the implementer contract. See
  Decision Record 4.
- `documentation/decisions/ADR-004-adaptive-phase-routing.md` — read-only reference; its
  corrected-spec sections already describe the target state this issue implements. Not edited.

## Critical Files

- `src/agents/implementer.md` — drives every code-writing worker spawn in the campaign. A
  malformed conditional in step 7 or the Execution Mode section could silently make the Scout
  Check inversion apply too broadly (e.g. to `standard`/`full`-track work, which must keep
  today's log-only behavior) or too narrowly (never firing for the two gated cases). Edit the
  "Bugfix Gate" subsection, the "Execution Mode" section's `refactor-strict` bullet, and step 7
  as a matched set — verify by re-reading all three together that the *only* two conditions that
  invert step 7 are `task_type: bugfix` on a `track: quick` plan, and `execution_mode:
  refactor-strict`.
- `src/references/worker-schemas.md` — the structural-validation SSOT other tooling reads.
  Adding `task_type`/`escalation_trigger` as documented-but-unvalidated optional fields (Decision
  Record 4) must not contradict `scripts/validate-worker-json.ts`'s actual permissive behavior
  for `status: blocked` (verified: `validateImplementer()` applies zero field checks when
  `status !== 'complete'` — confirmed by reading `scripts/validate-worker-json.ts:171-205`).
  If a future edit to that validator tightens `blocked`-status checks, this plan's fields must be
  re-verified against it — flagged here so the drift is traceable.

## Codebase Conventions

| Concern | Established pattern | Where |
|---|---|---|
| Optional worker-JSON field with a "documentation of future intent, not yet orchestrator-wired" disclaimer | `execution_mode` field precedent (added #97/PR #104) | `worker-schemas.md` § Implementer, `execution_mode` subsection |
| `failing_checks`-style "why blocked" signal | Planner's `failing_checks: string[]` on `status: blocked` | `worker-schemas.md` § Planner "Plan quality gate checks" — **not** reused verbatim here, see Decision Record 3 for why |
| Route-object-first, content-fallback classification pattern | Design Track subsection 1 (Requirements Framing): read `route.task_type` when a `route` object exists in `queue.json`; else self-assess from issue content, unchanged from current behavior | `planner.md` § Design Track |
| Plan-frontmatter passthrough field for downstream-worker signaling | Skip Track's `route: <spawn-context route metadata, or null>` frontmatter field | `planner.md` § Skip Track file template |
| Decision Record artifact convention ("Hard Choice Protocol") reused as the gate mechanism itself, not just a planning-time record | ADR-004 Amendment's own text: refactor-strict's gate "reuses the same Decision-Record mechanism as the Root-Cause Verification gate above" | ADR-004 Amendment §§ x-fix parity, x-refactor parity |
| `TASK_TYPES` enum | `['feature', 'bugfix', 'refactor', 'docs']` | `scripts/validate-worker-json.ts:21` (read-only reference, reused verbatim if a `task_type` enum is documented — `V-INT-01`) |
| "Scout Check" / "Improvement Record" terminology | Already this campaign's own vocabulary for "one in-scope improvement, recorded, not deferred" | `.blackhole/plans/issue-97.md` Task Breakdown's own Scout Check step; mercure's global Scout Protocol |
| Structural verify-check deferral pattern | New behavior lands in prose first; `scripts/verify.ts` hardening deferred to a follow-up issue when not mechanically required for correctness | #115/PR#127 Decision Record 2 → filed as #130 |

**Convention this issue must reuse, not reinvent** (`V-INT-01`): the Decision Record shape
(Context / Alternatives / Choice / Rationale / Confidence) mercure's own Hard Choice Protocol
already defines, and which every prior blackhole plan in this ADR-004 sequence (#93, #94, #95,
#96, #98, #111, #115, #119, #130) already uses for exactly this kind of mechanism-ambiguity
resolution — do not invent a second "process discipline record" shape for the Root-Cause/
Refactoring Verification gates when one is already standing.

## Database/API Schema Changes

Two new **optional** fields on the implementer JSON contract (`worker-schemas.md` § Implementer),
both backward-compatible with every existing implementer worker-JSON payload:

| Field | Type | When present | Enum / shape |
|---|---|---|---|
| `task_type` | string, optional | Spawn prompt carries it (manually today; `route.task_type`-derived once router dispatch lands, #93/#95-adjacent future work) | `feature \| bugfix \| refactor \| docs` — reused verbatim from `TASK_TYPES` (`scripts/validate-worker-json.ts:21`) |
| `escalation_trigger` | string \| null, optional | Only on `status: blocked` when the block reason is one of the two ADR-004 escalation triggers | `failed_attempts \| touch_paths_overrun` |

Both carry the same "Non-goal for this issue" disclaimer style already established for
`execution_mode` (`worker-schemas.md` § `execution_mode`, current text): no orchestrator or
router logic computes/passes `task_type` to implementer yet, and no orchestrator logic reads
`escalation_trigger` to actually re-route via `investigator.investigate` or escalate `plan_mode`
to `full` yet — this issue lands the field + prose plumbing on the implementer side only, exactly
mirroring #97's own precedent for `execution_mode`.

`scripts/validate-worker-json.ts`'s `validateImplementer()` applies **zero** field checks when
`status !== 'complete'` (verified by reading the function, lines 171-205) — so neither new field
requires a validator change to avoid silently accepting malformed values worse than today's
baseline (today's baseline for `status: blocked` is already unchecked). See Decision Record 4 for
why validator hardening is deferred rather than folded in.

No changes to the planner JSON return envelope (`worker-schemas.md` § Planner) — `task_type` is
stamped in the **plan file's frontmatter** (mirroring Skip Track's `route:` field), not in
planner's JSON envelope; downstream consumers already read the plan file directly for Touch-Paths/
Codebase Conventions extraction, so this reuses an existing data path rather than adding a new one.

## Execution Strategy & Stop Conditions

- If implementing this reveals that `src/agents/orchestrator.md` needs edits to actually compute
  and pass `task_type` to implementer at spawn time — **STOP**. That is out of this issue's scope
  (Decision Record 4); document it as a follow-up issue instead of widening Touch-Paths.
- If the Bugfix Gate's Decision Record starts requiring deep codebase investigation beyond a
  *short* record (a few sentences per field) — **STOP**. Quick track is deliberately the fast
  tier; inflating its gate into Standard-track-depth analysis defeats ADR-004's own tiering
  rationale. Keep it short; that is the gate's entire point (parity with x-fix's actual P4.5
  gate, which is also short).
- If per-step commit/rollback's "step" granularity is ambiguous while writing the
  `refactor-strict` prose — reuse the existing step-4 "Incremental Implementation" cadence
  verbatim (one focused change = one step); do not invent a second, competing definition of
  "step" for refactor-strict specifically.
- If `bun run verify` fails on a check outside the 4 declared `src/` files (e.g.
  `ground-truth.md`'s `verify_check_count`, or any `scripts/*.ts` diff) — **STOP**. That signals
  scope crept past a content-only fix; do not patch infra files to make counts line up. Escalate.
- If `bun run build` regenerates files unrelated to the 4 touched agents/references — **STOP**
  and investigate; do not commit unrelated regenerated output (likely pre-existing drift from
  another in-flight campaign issue, not this PR's concern).
- If the temptation appears to also fix `execution_mode: docs-only`'s parity gap while in these
  same files — **STOP**. That is #114, already queued and deliberately sequenced after this issue
  specifically because it shares `implementer.md`/`worker-schemas.md` — resist the urge to bundle
  it in "since the files are already open."

### Decision Records (Hard Choice Protocol)

**Decision Record 1 — Decision Record ownership: `implementer`, not `planner`**
- **Context**: ADR-004's corrected spec allows either: "before any fix, `planner`'s Quick track
  (or `implementer`, if diagnosis happens at implementation time) must produce a short Decision
  Record." Someone has to own writing it.
- **Alternatives**: (a) `planner.md`'s Quick Track section produces the Root-Cause Decision
  Record into the plan artifact at plan time, mirroring how the Design Track front-loads its
  analytical substance; (b) `implementer.md` produces it at fix time, immediately before the
  first edit, recorded in the PR description.
- **Choice**: (b).
- **Rationale**: Quick track's entire purpose is to stay fast — planner's own Step 2 criterion
  for Quick is "simple bugs" with deliberately lighter codebase analysis than Standard. Forcing
  planner to identify the *true* root cause before any code investigation has happened would
  either be guesswork (undermining the gate's actual value) or require Standard-track-depth
  analysis at plan time (silently converting every bugfix into a slower tier, defeating ADR-004's
  own tiering intent). This also matches how mercure's own `x-fix` — the skill this issue
  restores parity with — actually works: its Root Cause Verification is gate **P4.5**, an
  implementation-time gate that happens after diagnosis and before the edit, not a planning-time
  artifact (`mercure-hard-choice-protocol.md` reference table: `x-fix | Root Cause Verification
  (P4.5)`). (a) is the easy-looking path that actually contradicts both ADR-004's stated tiering
  goal and the real x-fix mechanism this issue restores parity with.
- **Confidence**: High.

**Decision Record 2 — Decision Record location: PR description, not a new file or plan-file section**
- **Context**: given Decision Record 1, the Root-Cause/Refactoring Verification gate's output
  needs a landing place. The Scout Check's Improvement Record already has an issue-specified
  location ("recorded... in the PR description").
- **Alternatives**: (a) a new section appended to the plan file at implementation time (but
  `implementer.md` has no established convention of writing back into `plans/issue-N.md` — that
  file is planner's write surface, not implementer's); (b) the PR description, same artifact
  Scout Check's Improvement Record already uses.
- **Choice**: (b).
- **Rationale**: one output artifact, one convention, for two related process-discipline records
  produced by the same agent in the same session — avoids inventing a second write-surface
  contract for implementer (which currently writes code + PR only) and keeps both records
  reviewable in the one place a human actually looks at merge time (the PR itself). ADR-004's own
  text already signals this reuse intent ("reuses the same Decision-Record mechanism as the
  Root-Cause Verification gate above").
- **Confidence**: High.

**Decision Record 3 — New field name `escalation_trigger` (nullable string), not a reuse of planner's `failing_checks` (array)**
- **Context**: implementer needs a structured way to signal "stop, escalate" for the two ADR-004
  escalation triggers. Planner already has a `failing_checks: string[]` field for its own
  `status: blocked` case — reusing the exact field name would be maximal `V-INT-01` compliance.
- **Alternatives**: (a) reuse `failing_checks: string[]` on implementer, add two new
  implementer-scoped enum values (`escalate_investigation`, `escalate_full_plan`); (b) a new,
  implementer-only field `escalation_trigger: string | null`, singular, with values
  `failed_attempts | touch_paths_overrun`.
- **Choice**: (b).
- **Rationale**: planner's `failing_checks` is legitimately multi-valued — several independent
  plan-quality-gate checks can fail simultaneously in one `status: blocked` return. Implementer's
  escalation is a single terminal stop condition per session (the worker stops at the *first*
  trigger it hits; it does not keep working to accumulate a second one). Force-fitting a
  single-valued concept into a multi-valued array field would read as "multiple things went
  wrong" when only one did, and blurs two semantically distinct "why blocked" vocabularies under
  one name (a `V-INT-03` new-pattern-variant risk in the *other* direction — same field name,
  quietly different meaning, is its own drift). A new, clearly-scoped field name is the more
  honest reuse: implementer already has `execution_mode` as its own distinct optional field
  (not shoehorned into any planner field), and this follows that exact precedent.
- **Confidence**: Medium — a reviewer could reasonably prefer (a) for field-count minimalism;
  flagging for visibility rather than treating as closed.

**Decision Record 4 — No `scripts/validate-worker-json.ts` / fixtures / `orchestrator.md` changes in this PR**
- **Context**: #97's own precedent (adding `execution_mode`) *did* extend Touch-Paths to the
  validator + fixtures, justified as "leaving it unmodified would let a mistyped `execution_mode`
  value silently pass structural validation — a real correctness gap." The same logic could
  apply to `task_type`/`escalation_trigger`.
- **Alternatives**: (a) extend Touch-Paths to `scripts/validate-worker-json.ts`,
  `scripts/validate-worker-json.test.ts`, and new `fixtures/worker-json/` pairs, mirroring #97
  exactly; (b) stay inside the issue's declared 4-file Touch-Paths; defer validator hardening.
- **Choice**: (b).
- **Rationale**: #97's gap was on the **happy path** (`status: complete`, actively exercised by
  every implementer completion today) — a wrong `execution_mode` there silently passes structural
  validation on real traffic. This issue's two new fields live on an **edge path**
  (`status: blocked`, escalation-only) that is *already* completely unvalidated by
  `validateImplementer()` for any field, today, before this issue (`status !== 'complete'` skips
  all field checks — verified by reading the function). Adding unvalidated-but-documented fields
  to an already-unvalidated status branch is not a regression in the way #97's gap was on the
  happy path; it is a smaller, honest step matching `worker-schemas.md`'s own established
  "documentation of future intent, not a behavior claim" framing for `execution_mode`, and the
  same framing this issue already needs for orchestrator non-wiring. Widening Touch-Paths here
  would also pull in `orchestrator.md` (to make `task_type` actually reach implementer at spawn
  time) — a materially larger, out-of-declared-scope change this issue's own Pareto math (Gain 8
  × (11−5) = 48) was computed against the smaller, declared scope.
- **Confidence**: Medium (like #115's analogous Decision Record 2) — flagging for reviewer
  visibility. File a follow-up issue for validator hardening once/if `task_type` dispatch
  actually lands (#93/#95-adjacent), not before — hardening a field nothing produces yet has no
  test-writable behavior to protect.

**Decision Record 5 — Bugfix classification fallback (no `route` object present): reuse planner's existing "simple bugs" Step-2 criterion**
- **Context**: `task_type: bugfix` is nominally a router-computed field. Today's queue mostly
  has no `route` object populated (router just landed, hasn't re-triaged existing queue entries —
  same staleness noted in #111's Decision Records 2-3). Planner's Quick Track still needs to know
  "is this a bugfix" to decide whether to stamp `task_type: bugfix` in the plan frontmatter.
- **Alternatives**: (a) only ever stamp `task_type: bugfix` when `route.task_type` is explicitly
  present in `queue.json` — gate stays dormant for the entire campaign until router dispatch
  lands; (b) mirror Design Track subsection 1's already-established fallback: read
  `route.task_type` when present, else self-assess using the exact same "Simple bugs" language
  Quick Track's own Step 2 already uses to select the Quick track in the first place.
- **Choice**: (b).
- **Rationale**: (a) would make this entire issue's restoration inert for every issue in today's
  queue (none carry a populated `route` object yet), directly contradicting the issue's own "no
  bypass" framing — a gate that never fires is a bypass. (b) reuses a pattern this exact ADR-004
  sequence already established and shipped in #115/PR#127 for the identical problem
  (`route`-first, content-fallback), so this is not a new heuristic — it's the standing one,
  applied to a second flag.
- **Confidence**: High.

## Task Breakdown

- [ ] **TDD Baseline Verification**: `bun test && bun run verify` on `7c32c17` (this plan's base
      commit) — confirm both fully green before any edit. Record the pass counts as the
      regression baseline.
- [ ] **Write Failing Tests** *(adapted — prose/contract change, no new application logic; see
      Decision Record 4)*: no new automated test is added in this PR. Verification is (1) the
      AC-mapping table below, self-audited against the edited prose, and (2) the unchanged
      `bun test` + `bun run verify` passing after the edit, proving the JSON-envelope/structural
      contracts this content sits inside were not disturbed.
- [ ] **`planner.md` Skip Track clarifying sentence (AC1)**: add one sentence to the Skip Track
      section's intro explicitly cross-referencing that `task_type: bugfix` is a distinct
      mapping handled by Quick Track's Bugfix Gate below, not Skip Track's job.
- [ ] **`planner.md` Quick Track section extension**:
  1. Add a short "Bugfix classification" note: when `queue.json`'s issue entry carries a `route`
     object with `task_type: bugfix`, or (no `route` object present) the issue is self-evidently
     a bug fix per this section's own "Simple bugs" criterion (Decision Record 5), stamp
     `task_type: bugfix` in the plan's frontmatter.
  2. Cross-reference (not duplicate — `V-DRY`): "See `implementer.md` § Bugfix Gate for the
     Root-Cause Verification gate, escalation triggers, and Scout Check this stamp activates."
  3. One clarifying sentence distinguishing this from Skip Track (mirrors AC1's other half).
- [ ] **`planner.md` Plan Output File Template**: add optional `task_type: bugfix | null` to the
      Quick/Standard frontmatter block (mirrors Skip Track's existing `route:` field exactly).
- [ ] **`implementer.md` new "Bugfix Gate" subsection** (task_type: bugfix, Quick track;
      Decision Records 1, 2, 3, 5):
  - **Root-Cause Verification gate (unconditional)**: before the first edit, produce a short
    Decision Record (Root cause identified / Alternatives considered / Why this fix), recorded in
    the PR description. No code path skips this when `task_type: bugfix` is present on a
    `track: quick` plan — same "no bypass" shape as `needs_design`.
  - **Escalation triggers**: after 2 distinct failed fix attempts within the session (a fix
    applied, tests still failing, tried again, tests still failing) — stop, do not attempt a
    third approach; return `status: blocked`, `escalation_trigger: "failed_attempts"`. If the fix
    has touched (or would need to touch) 3+ files beyond the plan's declared Touch-Paths — stop;
    return `status: blocked`, `escalation_trigger: "touch_paths_overrun"`.
  - **Scout Check**: after a successful fix, one in-scope improvement to the touched code,
    applied and recorded as an Improvement Record in the PR description (not deferred to
    `new_findings`).
- [ ] **`implementer.md` "Execution Mode" section — `refactor-strict` bullet extended**
      (x-refactor parity; Decision Records 1, 2):
  - **Refactoring Verification gate (unconditional)**: before the first edit, a short Decision
    Record (deep vs. shallow restructuring choice, coupling-impact assessment), recorded in the
    PR description. Same "no bypass" shape, explicitly reusing the Bugfix Gate's Decision-Record
    mechanism (ADR-004's own text).
  - **Per-step commit/rollback**: extends the existing "capture baseline test file list... before
    editing, then again after" text — each incremental change (step-4 cadence, unchanged
    granularity) is tested **and committed** before the next; a failing step `git reset --hard`s
    to the last known-good commit, not just "stop and diagnose."
- [ ] **`implementer.md` step 7 "Continuous Discovery" made conditional**: default behavior
      (log unrelated smells to `new_findings`, do not fix inline) stays **unchanged** for
      `standard`/`docs-only` execution modes and non-bugfix Quick/Standard/full plan work. For
      `task_type: bugfix` (Quick track) and `execution_mode: refactor-strict` specifically, invert:
      one in-scope improvement to already-touched code is expected and recorded as an Improvement
      Record (the Scout Check from the two subsections above), not deferred. State this explicitly
      as the corrected inversion ADR-004's audit flagged — do not silently drop the general
      log-only default for the untouched cases.
- [ ] **`implementer.md` return-format prose**: add `task_type` (optional) and
      `escalation_trigger` (optional, only meaningful on `status: blocked`) to the JSON example
      and field description, mirroring `execution_mode`'s existing presentation exactly.
- [ ] **`worker-schemas.md` Implementer contract**: add `task_type` and `escalation_trigger` rows
      to the field table (Database/API Schema Changes above has the exact shape); add a short
      `### task_type (optional — ADR-004)` and `### escalation_trigger (optional — ADR-004)`
      subsection each, mirroring the existing `### execution_mode (optional — ADR-004)`
      subsection's structure and "Non-goal for this issue" disclaimer wording. One-line
      cross-reference to Scout Check / Improvement Record (content spec stays in `implementer.md`
      — `V-DRY`).
- [ ] **`phase-implement.md` "`execution_mode` branches" section extended**: add a parallel
      `task_type` / Bugfix Gate mention (table row or short paragraph, matching the existing
      table's format) and extend the "Worker prompt must include" § Tool guidance bullet to also
      carry `task_type` + the Decision Record / Scout Check expectation, alongside the existing
      `execution_mode` carry-through sentence.
- [ ] **AC-mapping self-audit**: for each of the issue's 6 AC checkboxes (3 x-fix parity, 3
      x-refactor parity), record the exact file/section satisfying it in a table in the PR
      description — required for the `ac_mapping` quality gate.
- [ ] **`bun run build`**: regenerate all derived per-target agent/reference copies from the 4
      edited `src/` files; commit the generated diff alongside the source edit.
- [ ] **Verify Integrity**: `bun run verify` green — in particular `V-BUILD-01` (no drift after
      build), `V-DELEG-01` (worker-schemas cross-reference present for `implementer.md`),
      `V-AGENT-01`, `V-VCODE-01`, `V-PHASE-01`. `bun test` green — confirm
      `scripts/validate-worker-json.test.ts`'s existing implementer/planner fixtures still pass
      unmodified (envelope backward-compatible per Database/API Schema Changes above).
- [ ] **Scout Check** *(meta — this PR's own diff, per the Scout Protocol)*: after the diff is
      complete, re-read the 4 touched `src/` files once for 1 in-diff improvement opportunity
      (naming, stale cross-reference, redundant phrasing) within the touched hunks only; produce
      the Improvement Record (or "code already clean") in the PR description. Do not touch code
      outside this diff's hunks.
- [ ] **File follow-up issue** (do not implement in this PR): `scripts/validate-worker-json.ts`
      hardening for `task_type`/`escalation_trigger` enum validation on the implementer contract,
      to land alongside (or after) whichever future issue actually wires orchestrator-side
      `task_type` computation/dispatch (#93/#95-adjacent). Reference Decision Record 4 in the
      filed issue body.
- [ ] **PR**: branch `blackhole/issue-113`; body includes `Closes #113` (`V-GIT-01`); confirm
      diff is restricted to the 4 declared `src/` files + their generated build-output copies
      (`V-SCOPE-02`).

## Sprint Contract

Done when:
- `bun run build && bun run verify` both exit 0, with no drift left uncommitted (`V-BUILD-01`).
- `bun test` exits 0, including the existing (unmodified) `scripts/validate-worker-json.test.ts`
  implementer/planner fixture cases — proving backward compatibility of the two new optional
  fields.
- All 6 issue AC checkboxes (3 x-fix parity, 3 x-refactor parity) map to a specific file/section
  via the PR description's AC-mapping table.
- `implementer.md`'s new "Bugfix Gate" subsection and its extended `refactor-strict` bullet both
  describe an unconditional Decision Record gate (no code path skips it when the triggering
  condition is present) — verified by inspection, mirroring how #115 verified `status: blocked`
  had no bypass path for `track: design`.
- `implementer.md` step 7's inversion is scoped to exactly two conditions (`task_type: bugfix` +
  `track: quick`, and `execution_mode: refactor-strict`) — the default log-only behavior is
  provably unchanged for every other case (standard/full/docs-only), verified by inspection.
- Both new implementer JSON fields (`task_type`, `escalation_trigger`) are optional and
  backward-compatible — no existing fixture or test needed edits to keep passing.
- No file outside `src/agents/planner.md`, `src/agents/implementer.md`,
  `src/references/worker-schemas.md`, `src/references/phase-implement.md`, and their
  `bun run build` output is touched.
- A follow-up issue for validator hardening (Decision Record 4) is filed before this PR is marked
  done.
- PR description contains `Closes #113`.
