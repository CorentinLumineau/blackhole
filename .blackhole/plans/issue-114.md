---
issue: #114
plan_base_commit: c1a5331
track: standard
---

# Plan - Issue #114

## Objective

Restore the two substantive checks x-docs' live gate actually performs, which #97 (merged PR
#104) dropped when it ported x-docs' *outcome* claim ("skip tests, restrict to `*.md` paths")
into `implementer.md`'s `execution_mode: docs-only` branch without x-docs' *mechanism*. This is
ADR-004's Amendment (Skill-Portage Fidelity Audit, 2026-07-08), corrected spec for
`execution_mode: docs-only` (x-docs parity) — the third and final fidelity-audit correction in
this family, immediately following #113 (merged PR #136, x-fix/x-refactor parity), whose
Decision-Record structure and rigor this plan mirrors per the task brief.

`execution_mode: docs-only` gains, before the implementer starts editing:

- **Staleness/drift check (unconditional gate)**: compare doc claims (signatures, examples,
  described behavior) against current code before editing — a lightweight version of x-docs'
  drift-detection table (API signature changed / new feature undocumented / behavior changed /
  file moved → required action), not full doc-maintenance tooling.
- **Example verification**: any code block being written or touched must be syntactically valid
  against the current API — cheap to check, catches the most common doc-rot failure mode.
- **Reviewer awareness**: `reviewer.md` currently has no `execution_mode` branch at all. Add one
  so a `docs-only` PR is checked against these two additions, not just "did it touch only `.md`
  files."

**Not new scope**: no new agent, no new planner track, no new `execution_mode`/`plan_mode` enum
value, no new JSON field on any worker contract (contrast #113, which added `task_type` +
`escalation_trigger` — this issue is prose/process-gate only, matching its `size: s` /
Pareto Gain 5 × (11 − 3) = 40 classification, smaller than #113's two-cluster Gain 8 × (11 − 5) =
48).

## Touch-Paths

Issue-declared, exactly as stated (see Decision Record 3 for why not extended):

- `src/agents/implementer.md` — extend the existing `### Execution Mode` section's `docs-only`
  bullet (in place, alongside `refactor-strict`'s own gate sub-bullets added one PR ago by
  #113) with the Staleness/Drift-Check gate and Example Verification check; extend step 7
  "Continuous Discovery" only if the drift-check/example-verification findings need a
  disposition note (see Task Breakdown — likely not needed, see Decision Record 4).
- `src/agents/reviewer.md` — new numbered audit section (`### 8. Docs-Only Execution Mode
  Compliance`) mirroring the existing 7 sections' structure (bullets tied to a compliance check
  and a severity), gated on self-detected `execution_mode: docs-only` (see Decision Record 2).
- `src/references/worker-schemas.md` — extend the existing `### execution_mode (optional —
  ADR-004)` subsection's `docs-only` line with a one-line pointer to the two new checks (content
  spec stays in `implementer.md` — `V-DRY`, mirroring how `task_type`/`escalation_trigger`
  subsections already cross-reference `implementer.md` § Bugfix Gate for their own content).

**Generated, not hand-edited** (commit alongside, produced by `bun run build`): the derived
per-target copies of all 3 files under `.cursor/`, `.claude/`, `.claude-plugin/`,
`.gemini-plugin/`, `codex-agents/`, `codex-skills/`, `plugins/`, root-level `agents/`/
`references/`/`skills/`, `.agents/build/`. `V-BUILD-01` fails the build if these are left dirty.

**Explicitly out of scope** (do not touch):
- `src/references/phase-implement.md` — its existing `docs-only` table row ("Failing-test-first
  suppressed; Touch-Paths restricted to documentation paths") is a compact pointer, not an
  exhaustive restatement of every implementer-side sub-check (mirrors how its `task_type` /
  Bugfix Gate row is likewise a compact pointer, not a restatement of `implementer.md` § Bugfix
  Gate's full prose). Not misstated, so not a fidelity gap this issue must close. Also: issue
  #137 (`phase: handle`, `status: blocked`) already has `src/references/phase-implement.md` in
  its own declared Touch-Paths — touching it here would create a live conflict risk with a
  currently-queued issue.
- `src/agents/orchestrator.md` — no dispatch logic passes `execution_mode` to implementer or
  reviewer at spawn time yet (confirmed: `orchestrator.md`'s Tool Guidance field already carries
  the `docs-only` TDD-suppression mandate for implementer spawn, but nothing wires
  `execution_mode` into a reviewer spawn prompt). Out of this issue's declared scope; see
  Decision Record 2 for how `reviewer.md` copes without it.
- `src/references/review-core.md` — its existing "Docs-only PRs: Orchestrator may perform direct
  review... but must still run `review-aggregate.ts`" note is a known interaction risk with this
  issue's own AC3 (see Decision Record 5) but is not touched here — flagged as a follow-up
  candidate, not fixed in this PR.
- `scripts/validate-worker-json.ts`, its test file, `fixtures/worker-json/*` — no JSON field
  added by this issue, so no validator change is needed (contrast #113 Decision Record 4, which
  deferred validator hardening for fields it *did* add — this issue adds none).
- `documentation/decisions/ADR-004-adaptive-phase-routing.md` — read-only reference; its
  corrected-spec section already describes the target state this issue implements. Not edited.

## Critical Files

- `src/agents/implementer.md` — drives every code-writing worker spawn in the campaign. The
  `docs-only` bullet's two new sub-gates must be scoped to `execution_mode: docs-only` only —
  verify by re-reading the full `### Execution Mode` section after editing that `standard` and
  `refactor-strict` bullets are byte-for-byte unchanged, and that the new sub-gates read as
  unconditional ("no bypass") for `docs-only` specifically, matching the Bugfix Gate /
  Refactoring Verification gate's established "no bypass" shape from #113.
- `src/agents/reviewer.md` — read-only agent (`disallowedTools: [Write, Edit, Delete]`); this is
  the **first edit to this file in the ADR-004 fidelity-audit sequence** (#113 explicitly left it
  untouched). Verify the new §8 does not alter or weaken any of the existing 7 sections' BLOCK/WARN
  severities — this is a pure addition, not a restructuring (`V-SCOPE-01`, no refactoring of
  untouched sections).

## Codebase Conventions

| Concern | Established pattern | Where |
|---|---|---|
| Unconditional "no bypass" gate shape | `needs_design` (planner), Bugfix Gate / Refactoring Verification gate (#113) | `implementer.md` § Bugfix Gate, § Execution Mode `refactor-strict` bullet |
| Decision-Record-shaped artifact location: PR description, not a new file or plan-file section | #113 Decision Record 2 | `implementer.md` § Bugfix Gate / `refactor-strict` bullet |
| "Scout Check" / "Improvement Record" terminology for in-scope, recorded (not deferred) findings | Already this campaign's vocabulary | `implementer.md` step 7; `.blackhole/plans/issue-97.md`, `issue-113.md` |
| Optional worker-JSON field / execution-mode-branch subsection cross-referencing implementer.md for content, avoiding duplication | `task_type`/`escalation_trigger` subsections' one-line pointer to `implementer.md` § Bugfix Gate | `worker-schemas.md` § Implementer |
| Reviewer audit section shape: numbered `###` heading, bullets each tied to a named compliance check and a severity/V-code | Existing reviewer.md §§ 1–7 | `reviewer.md` |
| Reviewer detects mode without explicit spawn-time wiring, via diff/file-path self-inspection (same "non-goal for this issue" disclaimer pattern used for unwired fields elsewhere) | `execution_mode`'s own "no orchestrator/agent logic computes or passes `execution_mode` yet" disclaimer | `worker-schemas.md` § `execution_mode` |
| Structural verify-check / cross-file follow-up deferral pattern | New behavior lands in prose first; infra/other-file hardening deferred to a follow-up issue when not mechanically required for correctness | #113 Decision Record 4 → filed #135; #115 Decision Record 2 → filed #130 |
| Decision Record shape (Context / Alternatives / Choice / Rationale / Confidence) | mercure's Hard Choice Protocol, reused verbatim by every prior ADR-004-sequence plan (#93–#98, #111, #113, #115, #119, #130) | This plan's own Decision Records below |

**Convention this issue must reuse, not reinvent** (`V-INT-01`): the Decision Record shape above,
and the "PR description is the landing place for process-gate artifacts" convention #113 already
established for the Bugfix Gate / Refactoring Verification gate — do not invent a second
artifact-location convention for the Drift-Check Table / Example Verification confirmations.

## Database/API Schema Changes

None. This issue adds process-gate **prose** to `implementer.md` and an audit **section** to
`reviewer.md`; it does not add, rename, or change the shape of any field on the implementer,
reviewer, planner, or router JSON contracts (`worker-schemas.md`). The only edit to
`worker-schemas.md` is a one-line pointer sentence inside the existing `docs-only` bullet of the
already-existing `### execution_mode (optional — ADR-004)` subsection — no table row changes, no
new enum values. Contrast #113, which added two new optional fields (`task_type`,
`escalation_trigger`) — this issue's Pareto scope (`size: s`, Gain 5 × (11 − 3) = 40) is
deliberately smaller and schema-free.

## Execution Strategy & Stop Conditions

- If the Drift-Check Table's "compare doc claims against current code" step starts requiring
  deep multi-file investigation beyond the touched doc section's immediate, locally-verifiable
  claims — **STOP**. The Amendment's own text calls this "a lightweight version... not full
  doc-maintenance tooling." Keep each row a short, mechanically checkable comparison; do not
  inflate it into a project-wide doc audit.
- If writing `reviewer.md` §8 reveals that self-detecting `execution_mode: docs-only` from the
  diff's file paths is unreliable in some case (e.g. a PR mixing doc and non-doc files, which
  is itself already a `V-SCOPE-02` Touch-Paths violation caught by §1) — do not weaken §1's
  existing Touch-Paths BLOCK to compensate; §8 only ever adds checks on top of, never in place
  of, §1.
- If implementing this reveals `reviewer.md` genuinely cannot function without
  `orchestrator.md` passing an explicit `execution_mode` flag at spawn time — **STOP**. That is
  out of this issue's declared scope (Decision Record 2 documents the path-heuristic fallback
  as the interim mechanism, mirroring `execution_mode`'s own existing "not yet orchestrator-wired"
  disclaimer). Document the gap; do not widen Touch-Paths to `orchestrator.md`.
- If `bun run verify` fails on a check outside the 3 declared `src/` files (e.g.
  `ground-truth.md`'s `verify_check_count`, or any `scripts/*.ts` diff) — **STOP**. That signals
  scope crept past a content-only fix; do not patch infra files to make counts line up. Escalate.
- If `bun run build` regenerates files unrelated to the 3 touched agents/references — **STOP**
  and investigate before committing; do not commit unrelated regenerated output.
- If the temptation appears to also touch `src/references/phase-implement.md`,
  `src/references/review-core.md`, or `src/agents/orchestrator.md` "since docs-only is discussed
  there too" — **STOP**. All three are explicitly out of scope (see Touch-Paths section); two of
  them (`phase-implement.md`, `orchestrator.md`) are already claimed by the currently-queued
  issue #137 — bundling in this PR creates a real merge-conflict risk, not just a scope-creep
  risk.

### Decision Records (Hard Choice Protocol)

**Decision Record 1 — Drift-Check artifact shape: a table, not the 5-field Decision Record**
- **Context**: #113 established "PR description, Decision-Record-shaped artifact" as the
  landing convention for the Bugfix Gate / Refactoring Verification gate. This issue's
  staleness/drift check needs its own landing artifact — should it reuse the same 5-field
  (Context/Alternatives/Choice/Rationale/Confidence) shape, or something else?
- **Alternatives**: (a) reuse the 5-field Decision Record shape verbatim; (b) a distinct
  "Drift-Check Table" — one row per touched doc claim, columns `Doc claim | Current code state |
  Drift type | Required action`, matching the Amendment's own literal description
  ("drift-detection table").
- **Choice**: (b).
- **Rationale**: the 5-field Decision Record shape exists to record a *choice under ambiguity*
  (alternatives weighed, one selected, confidence stated) — that is what the Root-Cause/
  Refactoring Verification gates are for (x-fix/x-refactor both make a judgment call). The
  staleness/drift check is not a judgment call; it is an evidentiary comparison ("does this doc
  claim match this code, yes or no, and if no what's the required action"). Force-fitting a
  comparison into a "Choice"/"Confidence" shape would produce hollow, restated fields (e.g.
  "Choice: use the current signature" has no real alternative to weigh). The Amendment's own
  text already names the target shape ("drift-detection table"), so (b) is not inventing a new
  convention — it is implementing the one the Amendment specifies, landing in the same PR
  description location #113 established for related-but-distinct artifacts.
- **Confidence**: High.

**Decision Record 2 — Reviewer's `docs-only` detection: self-inspect diff file paths, not a spawn-time flag**
- **Context**: `reviewer.md` needs to know a given PR is `execution_mode: docs-only` to apply §8.
  No orchestrator/router logic passes `execution_mode` into a reviewer spawn prompt today (only
  implementer's own Tool Guidance carries it, per `orchestrator.md` line 29) — same "not yet
  wired" state `worker-schemas.md` already discloses for `execution_mode` generally.
- **Alternatives**: (a) §8 only activates when an explicit `execution_mode: docs-only` value is
  present in `<PLAN_CONTEXT>` or the PR body — dormant until orchestrator wiring lands (mirrors
  Decision Record 5's rejected option (a) in #113's plan: "gate stays dormant for the whole
  campaign," which that plan explicitly rejected for the same inertness reason); (b) `reviewer.md`
  self-detects by checking whether every file in the PR diff matches a documentation path pattern
  (`**/*.md`, `documentation/**`) — the same detection signal §1's Touch-Paths audit already
  needs to compute for any docs-restricted PR, reused here as a trigger rather than introduced
  fresh.
- **Choice**: (b).
- **Rationale**: the issue's own framing is explicit that the *current* problem is a reviewer
  that checks only "did it touch only `.md` files" — meaning that path-based signal is already
  the de facto detection mechanism in practice (informally, via orchestrator's ad hoc direct
  review per `review-core.md`). The fix isn't to stop using that signal; it's to stop *stopping*
  at that signal. (b) keeps the one detection mechanism that already works today (and requires no
  new wiring or Touch-Paths extension into `orchestrator.md`) and adds the two substantive checks
  behind it. (a) would make this issue's own AC3 ("docs-only PR is checked against these two
  additions") true only in a hypothetical future where wiring exists — inert today, same failure
  mode #113's Decision Record 5 already rejected once in this exact issue family.
- **Confidence**: High.

**Decision Record 3 — Stay inside the issue's declared 3-file Touch-Paths; do not extend to `phase-implement.md`/`review-core.md`**
- **Context**: both `phase-implement.md` (compact `docs-only` table row) and `review-core.md`
  (the "orchestrator may perform direct review for docs-only PRs" note) touch on this issue's
  subject matter and could arguably be enriched for full fidelity.
- **Alternatives**: (a) extend Touch-Paths to include one or both files, matching #97's own
  precedent of widening scope when a real correctness gap is found; (b) stay inside the issue's
  declared 3 files; note the adjacent files as out of scope.
- **Choice**: (b).
- **Rationale**: `phase-implement.md`'s existing row is a *pointer*, not a misstatement — nothing
  there becomes incorrect after this issue lands, only less detailed than it could be (a
  `V-PARETO-01` "more thoroughness for marginal gain" case, not a fidelity gap). `review-core.md`'s
  direct-review note is a genuine interaction risk (Decision Record 5, below) but fixing it would
  require touching `orchestrator.md`'s dispatch logic too — a materially larger change outside
  this issue's `size: s` / Gain 5 × (11−3) = 40 Pareto math, and #137 already claims both
  `phase-implement.md` and `orchestrator.md` in its own declared Touch-Paths today, creating a
  live conflict risk if this PR touches either file concurrently.
- **Confidence**: High.

**Decision Record 4 — No change to `implementer.md` step 7 "Continuous Discovery"**
- **Context**: #113 made step 7 conditional, inverting its log-only default for exactly two
  cases (`task_type: bugfix` + Quick track, `execution_mode: refactor-strict`). Should
  `docs-only`'s new drift-check/example-verification findings become a third inversion case?
- **Alternatives**: (a) extend step 7's inversion to `docs-only` too — any doc drift found
  becomes an in-scope fix, recorded as an Improvement Record; (b) leave step 7 unchanged — drift
  findings are handled entirely within the Drift-Check Table's own `Required action` column
  (which already directs the fix, since the doc *is* the Touch-Path here), not step 7's
  unrelated-codebase-smell mechanism.
- **Choice**: (b).
- **Rationale**: step 7's inversion exists for findings *outside* the current fix's direct scope
  (x-fix/x-refactor's own Scout Check: "one in-scope improvement to code you're already touching,
  beyond the fix itself"). A stale doc claim found by the Drift-Check Table is not an unrelated
  smell — it is the exact defect `docs-only` mode exists to fix, already inside Touch-Paths, and
  already directed to a `Required action` by the table itself. Routing it through step 7's
  Scout-Check machinery would be a needless indirection for something the Drift-Check Table
  already resolves directly. Step 7 stays scoped to its existing two conditions.
- **Confidence**: High.

**Decision Record 5 — `review-core.md`'s direct-review bypass: flag, file a follow-up issue, do not fix here**
- **Context**: `review-core.md` § "Docs-only PRs" states "Orchestrator may perform direct review
  for docs-only PRs" — i.e. the orchestrator can skip spawning the `reviewer` agent entirely for
  a `docs-only` PR, running `review-aggregate.ts` on its own ad hoc findings instead. If that
  bypass is taken, `reviewer.md`'s new §8 (built by this issue) never executes for that PR.
- **Alternatives**: (a) silently ignore the interaction and assume it works itself out; (b) flag
  it explicitly in the PR description and file a follow-up issue for `review-core.md`
  (+ possibly `orchestrator.md`) to require the same §8-equivalent checks even on the direct-review
  path, mirroring #113 Decision Record 4's own "file a follow-up issue rather than widen
  Touch-Paths" pattern.
- **Choice**: (b).
- **Rationale**: this issue's own AC3 only asks that `reviewer.md` "gains an execution_mode
  branch... so a docs-only PR is checked" — it does not ask to guarantee every docs-only PR is
  routed through `reviewer.md` rather than the orchestrator's direct-review shortcut. That
  routing question belongs to `orchestrator.md`/`review-core.md`, both out of this issue's
  declared Touch-Paths (Decision Record 3). Silently ignoring the gap (a) would leave a real
  coverage hole undocumented; explicitly flagging it and filing a follow-up (b) keeps this
  issue's own scope honest while not losing the finding, the same trade-off #113 made for
  validator hardening.
- **Confidence**: Medium — a reviewer could reasonably argue the bypass note in `review-core.md`
  should be tightened in this same PR since it is directly adjacent; flagging for visibility
  rather than treating as closed.

## Task Breakdown

- [ ] **TDD Baseline Verification**: `bun test && bun run verify` on `c1a5331` (this plan's base
      commit) — confirm both fully green before any edit. Record the pass counts as the
      regression baseline.
- [ ] **Write Failing Tests** *(adapted — prose/audit-checklist change, no new application logic,
      no new JSON field; mirrors #113's own adaptation for the same reason)*: no new automated
      test is added in this PR. Verification is (1) the AC-mapping table below, self-audited
      against the edited prose, and (2) the unchanged `bun test` + `bun run verify` passing after
      the edit, proving no other contract was disturbed.
- [ ] **`implementer.md` — extend the `### Execution Mode` section's `docs-only` bullet**
      (Decision Records 1, 4):
  - **Staleness/drift check gate (unconditional)**: before editing any doc, compare the doc's
    existing claims (signatures, examples, described behavior) against the current code they
    describe. Produce a Drift-Check Table in the PR description — one row per touched doc claim:
    `Doc claim | Current code state | Drift type (none | api-signature-changed |
    new-feature-undocumented | behavior-changed | file-moved) | Required action`. Same
    "no bypass" shape as the Bugfix Gate / Refactoring Verification gate — the table is produced
    even when every row resolves to `none`.
  - **Example verification**: every code block written or touched in the diff must be
    syntactically valid against the current API — verify the referenced symbol/signature against
    its actual current source location (parameter names, return shape, import path). Record a
    one-line confirmation per verified block in the PR description.
- [ ] **`reviewer.md` — new `### 8. Docs-Only Execution Mode Compliance` section**
      (Decision Records 2, 5), mirroring the existing 7 sections' bullet/severity structure:
  - **Detection**: every file in the PR diff matches a documentation path pattern (`**/*.md`,
    `documentation/**`) — the same signal §1's Touch-Paths audit already computes. When true,
    apply this section *in addition to* §1 (never in place of it).
  - **Drift-Check Table present**: PR description contains a Drift-Check Table (one row per
    touched doc claim). Missing table → `BLOCK`.
  - **Drift-Check Table accuracy spot-check**: sample at least one row's "Current code state"
    claim against the actually-cited current source; a misrepresented row → `BLOCK`, with the
    correct state noted in the finding.
  - **Example verification confirmations present**: every touched code block in the diff has a
    matching one-line confirmation in the PR description. A missing confirmation → `BLOCK`.
  - **Example verification accuracy spot-check**: independently re-verify at least one confirmed
    code block against its cited source. A mismatch → `BLOCK`.
- [ ] **`worker-schemas.md` — extend the `### execution_mode (optional — ADR-004)` subsection's
      `docs-only` line**: add a one-line cross-reference to the two new checks (content spec
      stays in `implementer.md` — `V-DRY`), mirroring `task_type`/`escalation_trigger`'s own
      one-line pointer to `implementer.md` § Bugfix Gate.
- [ ] **AC-mapping self-audit**: for each of the issue's 3 AC checkboxes (staleness/drift check,
      example verification, reviewer execution_mode branch), record the exact file/section
      satisfying it in a table in the PR description — required for the `ac_mapping` quality gate.
- [ ] **`bun run build`**: regenerate all derived per-target agent/reference copies from the 3
      edited `src/` files; commit the generated diff alongside the source edit.
- [ ] **Verify Integrity**: `bun run verify` green — in particular `V-BUILD-01` (no drift after
      build), `V-DELEG-01`, `V-AGENT-01`, `V-VCODE-01`, `V-PHASE-01`. `bun test` green — confirm
      no existing fixture or test needed edits (no JSON contract changed by this issue).
- [ ] **Scout Check** *(meta — this PR's own diff, per the Scout Protocol)*: after the diff is
      complete, re-read the 3 touched `src/` files once for 1 in-diff improvement opportunity
      (naming, stale cross-reference, redundant phrasing) within the touched hunks only; produce
      the Improvement Record (or "code already clean") in the PR description. Do not touch code
      outside this diff's hunks.
- [ ] **File follow-up issue** (do not implement in this PR, per Decision Record 5):
      `review-core.md`'s "Orchestrator may perform direct review for docs-only PRs" bypass means
      a docs-only PR can skip `reviewer.md` §8 entirely. Reference Decision Record 5 in the filed
      issue body; scope it to `review-core.md` (+ possibly `orchestrator.md` dispatch) requiring
      the same checks even on the direct-review path.
- [ ] **PR**: branch `blackhole/issue-114`; body includes `Closes #114` (`V-GIT-01`); confirm
      diff is restricted to the 3 declared `src/` files + their generated build-output copies
      (`V-SCOPE-02`).

## Sprint Contract

Done when:
- `bun run build && bun run verify` both exit 0, with no drift left uncommitted (`V-BUILD-01`).
- `bun test` exits 0 with the same pass count as the freshly-captured baseline — proving no
  existing contract (implementer/reviewer/planner/router JSON, fixtures) needed edits.
- All 3 issue AC checkboxes map to a specific file/section via the PR description's AC-mapping
  table.
- `implementer.md`'s `docs-only` bullet describes both the Staleness/drift-check gate and the
  Example verification check as unconditional (no code path skips them when `execution_mode:
  docs-only` is present) — verified by inspection, mirroring how #113 verified its own two gates
  had no bypass path.
- `reviewer.md` §8 exists, self-detects `docs-only` PRs via file-path pattern (no dependency on
  unwired `execution_mode` spawn-time plumbing), and audits both new checks with `BLOCK` severity
  on absence or inaccuracy.
- `worker-schemas.md`'s `docs-only` line cross-references the two checks without duplicating
  their content (`V-DRY`).
- No file outside `src/agents/implementer.md`, `src/agents/reviewer.md`,
  `src/references/worker-schemas.md`, and their `bun run build` output is touched.
- A follow-up issue for the `review-core.md` direct-review bypass (Decision Record 5) is filed
  before this PR is marked done.
- PR description contains `Closes #114`.
