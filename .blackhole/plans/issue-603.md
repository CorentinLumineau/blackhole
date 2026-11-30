---
issue: #603
plan_base_commit: 2a11d6c
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #603

## Objective

When the orchestrator authorizes a Touch-Paths change in a worker's spawn prompt (widening or
narrowing beyond the plan's declared `## Touch-Paths` list), that authorization currently exists
only in the ephemeral spawn prompt — the reviewer audits the diff against the durable plan
artifact (`.blackhole/plans/issue-N.md`), which never learns about it. The result is a correctly
functioning `V-SCOPE-02` check reporting a false positive against a change the orchestrator
itself authorized (concrete instance: PR #602 / issue #573, where the spawn prompt authorized
touching `scripts/checks/ground-truth.check.ts` but the plan's Touch-Paths list still named it
"Explicitly not touched").

Fix: give the orchestrator a durable, minimal channel — a dated `## Scope Amendments` entry
appended to the plan artifact **before** spawning — and give the reviewer's `V-SCOPE-02` audit
the instruction to read it. No new artifact, no `queue.json` schema change; the amendment lives
in the existing plan file the reviewer already reads via `PLAN_ABSOLUTE_PATH` (the same pattern
`reviewer.md` already uses to read `## Threat Model` (§16), `## Performance Budget` (§17), and
`## UI Interpretation Gate` (§21) directly from the plan file, beyond what the injected
`<PLAN_CONTEXT>` block carries verbatim).

## Scope boundary — this issue vs. the #606-class defect

Two reviewer false positives against orchestrator/planner behavior surfaced in the same recent
window, and they look similar but have different root causes and different remedies. This plan
covers **only** the first.

- **#603 (this plan)**: the orchestrator *authorized* a Touch-Paths change at spawn time, and
  that authorization was never recorded anywhere the reviewer reads. The remedy is a recording
  channel used by the orchestrator at dispatch time.
- **PR #606 / issue #449 (sibling, out of scope here)**: the *plan itself was incomplete* —
  declaring two files forced a mechanical third (`scripts/lib/build/facts.ts`, the row-count SSOT
  `V-GROUND-01` checks) that the planner never traced. Nobody authorized anything at spawn time;
  the gap is in plan-time completeness, not in a lost spawn-time authorization. The remedy for
  that class is the *planner* tracing the mechanical consequences of its own declared work before
  the plan is finalized — a different phase, a different actor, and a different fix shape than
  the one built here.

**Recommendation**: file a separate follow-up issue for the #606-class gap (a plan-completeness
check for mechanically-forced consequences of a declared Touch-Path) once this plan merges — do
not fold it into this issue's scope. Not filed here; plan-only per this spawn's scope boundary.

## Contention with issue #611

`src/references/orchestrator-dispatch.md` is also wanted by #611 (return-schema citation vs.
inlined JSON skeletons in spawn briefs — a distinct mechanism: ephemeral *schema* drift, not
ephemeral *scope* drift). The orchestrator already judged the two separate and serialized on the
shared file (`queue.json` issue #603 `notes`). Confirmed on inspection: #611's defect lives in the
**Output format** field of worker spawn contracts (inlined return-JSON skeletons); this plan's
change is a wholly new, self-contained `##` section plus a single **Scope boundaries**-field-only
edit in `reviewer.md` — no shared paragraph, no shared field. Agreeing with the orchestrator's
call: these should stay two plans. The new section in `orchestrator-dispatch.md` is additive
(appended, not interleaved with existing prose) to minimize merge-conflict surface with whichever
PR lands first.

## Touch-Paths
- `src/references/plan-template.md` — add the `## Scope Amendments` section format (with a
  worked example) to the Plan Output File Template.
- `src/references/orchestrator-dispatch.md` — add a new, self-contained `## Spawn-Time
  Touch-Paths Amendment (issue #603)` section: trigger condition, before-spawn write procedure,
  pointer to `plan-template.md` for the exact format (no duplicate format definition —
  `V-DRY-01`).
- `src/agents/reviewer.md` — extend §1's `V-SCOPE-02` bullet (5-Field Contract & Plan Compliance)
  to read a `## Scope Amendments` section from the plan file at `PLAN_ABSOLUTE_PATH` when
  present, honoring `widen`/`narrow` entries.
- `src/references/plan-template.md`, `src/references/orchestrator-dispatch.md`, and
  `src/agents/reviewer.md` are build sources; Touch-Paths additionally include all generated dist
  trees per `scripts/lib/build/targets.ts` (do not hand-enumerate `.cursor/`, `.claude/`,
  `skills/`, `codex-*`, `.agents/build/`, `plugins/` — the implementer runs the standard build
  step and those trees regenerate).

**Explicitly not touched**: `src/references/campaign-prompt.md` and
`src/references/orchestrator-delegation.md` (the `<PLAN_CONTEXT>` preamble definition). The fix
does not change what `<PLAN_CONTEXT>`'s injected `TOUCH_PATHS` field carries (still the
`queue.json touch_paths` array, unchanged) — it adds a second, independent read the reviewer
already has the mechanism for (reading additional named sections straight from the plan file at
`PLAN_ABSOLUTE_PATH`, per the existing §16/§17/§21 precedent). `src/references/phase-implement.md`
is also not touched — the trigger/procedure lives entirely in the new `orchestrator-dispatch.md`
section per the issue's own "phase-implement.md (or orchestrator-dispatch.md)" either/or framing,
chosen to keep the diff to files this concern actually needs and to reduce touch-path overlap
with #611.

## API/Schema Baseline

None. No `queue.json`/`findings-ledger.json` schema field is added or changed — the `## Scope
Amendments` entries live entirely inside the existing `plans/issue-N.md` markdown file, written
via the plan file's existing atomic `.tmp` + `mv` write protocol (`blackhole-state.md` § Write
protocol). No V-code table row changes: `V-SCOPE-02`'s severity (`WARN`) and enforcement-site
citation (`reviewer.md §1`) in `blackhole-vcodes.md` are unchanged by this fix — only §1's audit
*procedure* gains a new read step, not a new code or a new citation target.

## Documentation Impact

None — all three Touch-Paths are `src/agents/*.md` / `src/references/*.md` build sources (the
protocol's own SSOT, not `documentation/`). No `ARCHITECTURE.md`, `DESIGN.md`, or
`documentation/decisions/INDEX.md` touchpoint applies to a dispatch/audit-procedure bugfix.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` before touching any file to confirm a
  clean baseline. — **AC**: exits 0; note the printed check count for comparison in the
  post-change verification task below (this issue adds zero `scripts/checks/*.check.ts` files, so
  the count must be unchanged before vs. after).
- [ ] **Add `## Scope Amendments` to `plan-template.md`**: Add a new subsection to the Plan Output
  File Template (after `## Touch-Paths` in the Standard/Quick combined template block) specifying:
  it is appended by the orchestrator post-approval, not authored by the planner in Step 7; format
  `- <date> — widen|narrow — \`<path>\` — <one-sentence reason>`, one line per amendment, newest
  last; `widen` = a path added beyond the plan's original `## Touch-Paths` list, `narrow` = a path
  removed from it. Include one worked example using the PR #602 / issue #573 concrete instance
  (`scripts/checks/ground-truth.check.ts`, widen, stale decision-record comment). — **AC**:
  `grep -n "## Scope Amendments" src/references/plan-template.md` returns exactly one match; the
  worked example cites `scripts/checks/ground-truth.check.ts` and the word `widen`.
- [ ] **Add the Spawn-Time Touch-Paths Amendment section to `orchestrator-dispatch.md`**: New,
  self-contained `## Spawn-Time Touch-Paths Amendment (issue #603)` section, appended (not
  interleaved into existing prose), stating: (a) trigger — the orchestrator is about to authorize
  a Touch-Paths change in a spawn prompt that diverges from the plan's declared `## Touch-Paths`;
  (b) procedure — before spawning, append the dated `## Scope Amendments` entry to
  `.blackhole/plans/issue-N.md` (create the section on first use) via the same atomic `.tmp` +
  `mv` write already governing that file; (c) the spawn prompt alone is never sufficient
  authorization — an unamended spawn-time change is exactly the case `V-SCOPE-02` is meant to
  catch, and correctly does; (d) pointer to `plan-template.md`'s `## Scope Amendments` subsection
  for the exact format (no re-definition here — `V-DRY-01`). — **AC**: `grep -n "## Spawn-Time
  Touch-Paths Amendment" src/references/orchestrator-dispatch.md` returns exactly one match,
  positioned as a new top-level section (not inside an existing one); the section does not
  restate the bullet-format string verbatim (cites `plan-template.md` instead).
- [ ] **Extend `reviewer.md` §1's `V-SCOPE-02` bullet**: Add one sentence to the existing
  `V-SCOPE-02` bullet in § 1 (5-Field Contract & Plan Compliance): when the plan file (read at
  `PLAN_ABSOLUTE_PATH`) carries a `## Scope Amendments` section, treat each `widen` entry's path
  as in-scope in addition to `## Touch-Paths`, and each `narrow` entry's path as out-of-scope even
  if it appears in `## Touch-Paths`; a file outside both remains a `BLOCK`\* finding exactly as
  today (\*`V-SCOPE-02`'s table severity is `WARN` per `blackhole-vcodes.md` — match that
  severity, do not introduce a stricter one). — **AC**: `grep -n "Scope Amendments"
  src/agents/reviewer.md` returns exactly one match, inside § 1's existing `V-SCOPE-02` bullet
  (no new numbered subsection added).
- [ ] **Rebuild dist trees**: Run `bun run build`. — **AC**: `grep -rl "Scope Amendments"
  .claude/skills/blackhole/references/plan-template.md .cursor/skills/blackhole/references/plan-template.md
  skills/blackhole/references/plan-template.md codex-skills/blackhole/references/plan-template.md
  .agents/build/skills/blackhole/references/plan-template.md
  plugins/*/skills/blackhole/references/plan-template.md` matches every listed path (repeat the
  same existence check against the corresponding `orchestrator-dispatch.md` and `reviewer.md`
  dist copies per `scripts/lib/build/targets.ts`'s actual current target list).
- [ ] **Verify Integrity**: Run `bun run verify`. — **AC**: exits 0; printed check count unchanged
  from the baseline task.
- [ ] **PR body**: Include `Closes #603`; state the scope boundary decision (this plan covers only
  the lost-spawn-authorization class, not the #606-class plan-incompleteness gap) and the
  recommendation to file a follow-up issue for that sibling gap.

## Sprint Contract

Every task above carries its own machine-verifiable AC; no task falls back to the unscoped "tests
and linters pass" definition of done. Definition of done: `## Scope Amendments` is specified once
(in `plan-template.md`, with a worked example), the orchestrator has a documented before-spawn
write procedure that cites that spec rather than restating it, `reviewer.md`'s `V-SCOPE-02` audit
honors `widen`/`narrow` entries from the plan file, all three source edits are present in every
generated dist tree, `bun run verify` passes with an unchanged check count, and the PR links
`Closes #603` and states the scope-boundary decision above.
