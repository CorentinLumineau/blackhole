---
issue: #583
plan_base_commit: 63d170f
track: quick
task_type: docs
execution_mode: docs-only
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #583

## Objective
Correct two stale forward-looking claims in `src/references/blackhole-state.md` § "Consumers of
this section's manifest schema" (and one matching stale claim in `src/agents/implementer.md`)
that assert the ADR-021 D4 reviewer audit is unimplemented / future work. PR #582 implemented it
(`reviewer.md` §25, `V-AUTO-02` raised to BLOCK) and issue #468 is closed. Also correct a second,
independently-discovered stale claim in the same block: the "Residual gap (issue #474 follow-up)"
bullet describes the `ARCHITECTURE.md` append-row discriminator as unclosed, but issue #557
closed it and `implementer.md` §"Carry Staged Artifacts" (lines 345-351) now documents the
resolved discriminator. Both are `V-DOCFACT-01`-shaped: prose asserting a "not yet implemented"
state contradicted by repo-checkable evidence (a closed issue + shipped code).

## Claims Verified

| # | Claim checked | Evidence | Verdict |
|---|---|---|---|
| 1 | `blackhole-state.md:200-202` states the reviewer audit "is **not implemented** by this section — it is a separate deliverable (D4, tracked issue #468)" | `gh issue view 468` → `state: CLOSED`, title "ADR-021 D4: V-AUTO-02 to BLOCK, audited against the staged manifest (#443 leg 3)". `src/agents/reviewer.md:518` → `### 25. Staged Artifact Carry Audit (\`V-AUTO-02\`)`. `src/references/blackhole-vcodes.md:77` → `V-AUTO-02 \| ... \| BLOCK \| reviewer.md §25 (Staged Artifact Carry Audit)` | **Stale — confirmed false.** Audit is implemented and BLOCK-severity. |
| 2 | `blackhole-state.md:203-210`, "Residual gap (issue #474 follow-up)" bullet — the `ARCHITECTURE.md` append-row discriminator gap is "not re-implemented here" and remains `implementer.md`'s open responsibility | `gh issue view 474` → `state: CLOSED`. `gh issue view 557` → `state: CLOSED`, title "Carry-step append_row dedup can't handle ARCHITECTURE.md's bullet list; ADR-021 Components table missing 2 trigger rows". `src/agents/implementer.md:345-351` documents the resolved discriminator: `target_path === "ARCHITECTURE.md"` → dedup by the `(ADR-{NNN})`/`(analyze: issue #N)` citation suffix, reusing `planner.md` §4.8's near-duplicate check | **Stale — confirmed false.** The gap this bullet calls open was closed by #557; `implementer.md` now documents the resolution. |
| 3 | `implementer.md:376-378`, "`.blackhole/staged/<issue>/` ... remains ... so a **future** reviewer audit (#468) has stable data to diff against" | Same evidence as row 1 — #468 closed, audit live at `reviewer.md` §25 | **Stale — confirmed false, second site.** "Future" no longer describes it; the audit exists today. |
| 4 | `doc-governance.md:85` — "Scope-2 enforcement ... is a sibling concern tracked separately (issue #464), not implemented by this section" | `gh issue view 464` → `state: OPEN`, title "doc-governance: reviewer judgment audit for supersession-chain coherence (#442 leg 3)" | **Accurate — not stale.** #464 is still open; no edit needed. Checked because it is the same "tracked issue #N, not implemented" phrasing pattern as row 1, one line below the confirmed-false claim's fix template. |
| 5 | Sweep for other "not implemented"/"will consume"/"tracked issue #N"/"future ... (#N)" phrasing anywhere else in `src/` or `documentation/` | `grep -rn "not implemented\|will consume\|tracked issue\|future reviewer audit" src/ documentation/` → only the three sites in rows 1-3 plus the accurate row-4 site | No further stale sites found in `src/`. One `documentation/brainstorms/implement-side-quality-parity.md` hit is a brainstorm doc (idea-stage prose, not a live SSOT claim) — out of scope, not touched. |
| 6 | `V-DOCFACT-01` (reviewer.md §18) would have caught this at review time | `reviewer.md:336-344`: fires only when "the diff touches `documentation/**` or a root companion file" (diff-scoped), and its own "Scope limits" line explicitly excludes "forward-looking predictions" as a non-finding | **Confirms the issue's premise.** Even if PR #582's diff had touched this file, `V-DOCFACT-01` would not have fired — forward-looking claims are an explicit exclusion, not just an accidental miss. |
| 7 | `V-DOC-04` (docs kaizen hunt kind) would have caught this | `blackhole-vcodes.md:55`: scoped to `documentation/INDEX.md` row targets resolving to no file, or `supersedes:` resolving incorrectly — a structural-integrity check, not a claim-staleness check | **Confirms the gap.** Tree-wide but wrong shape — does not read prose for "cites a now-closed issue as future work." |

## Touch-Paths
- `src/references/blackhole-state.md` — lines 200-210 (two bullets in § "Consumers of this
  section's manifest schema")
- `src/agents/implementer.md` — lines 376-378 (one clause in § Carry Staged Artifacts)
- `src/references/blackhole-state.md` and `src/agents/implementer.md` are **build sources**;
  Touch-Paths additionally include all generated dist trees per `scripts/lib/build/targets.ts`
  (do not hand-enumerate `.cursor/`, `.claude/`, `skills/`, `codex-*`, `.agents/build/`,
  `plugins/` — the implementer runs the standard build step and those trees regenerate)

## Documentation Impact
Both edited files are themselves the SSOT documentation being corrected — no companion/consumer
doc beyond the generated dist trees already listed under Touch-Paths is affected.
`documentation/decisions/ADR-021-durable-artifact-staging.md` was consulted for context (D4
citation) but is not edited: it does not itself claim the audit is unimplemented, only
`blackhole-state.md` and `implementer.md` do.

## Task Breakdown
- [ ] **TDD Baseline Verification**: N/A — `execution_mode: docs-only` suppresses the
  failing-test-first mandate (`worker-schemas.md` / `phase-implement.md`). Substitute: confirm
  `main` is green before branching via the project's standard `bun run verify` gate (implementer
  runs this itself, subject to the resource-frugal test-execution rules already binding on that
  agent — not run during planning). — **AC**: baseline-green confirmation logged before the first
  edit.
- [ ] **Fix `blackhole-state.md:200-202`**: Replace the "not implemented by this section ... (D4,
  tracked issue #468) that will consume the manifest shape" sentence with prose matching the
  adjacent D2 bullet's already-correct pattern, e.g.: "The **reviewer audit** that diffs the
  staged manifest against the PR to detect a declared but never-carried artifact is implemented
  at `reviewer.md` §25 (Staged Artifact Carry Audit, `V-AUTO-02`, BLOCK) — this section only
  documents the manifest shape that audit consumes." — **AC**: line no longer contains "not
  implemented" or "tracked issue #468"; `grep -n "tracked issue #468" src/references/blackhole-state.md`
  returns zero matches.
- [ ] **Fix `blackhole-state.md:203-210`**: Update the "Residual gap (issue #474 follow-up)"
  bullet to state the discriminator gap is resolved, citing issue #557 and
  `implementer.md`'s § Carry Staged Artifacts (lines 345-351) as the closing implementation —
  e.g. retitle to "Resolved gap (issue #474 follow-up, closed by #557)" and replace "This section
  documents the manifest shape only; closing the carry-step's discriminator gap ... is
  `implementer.md`'s responsibility, not re-implemented here" with a statement that
  `implementer.md` now dedups the `ARCHITECTURE.md` bullet-list target by its `(ADR-{NNN})`/
  `(analyze: issue #N)` citation suffix. — **AC**: bullet no longer frames the gap as open;
  `grep -n "not re-implemented here" src/references/blackhole-state.md` returns zero matches.
- [ ] **Fix `implementer.md:376-378`**: Replace "so a future reviewer audit (#468) has stable
  data to diff against" with "so the reviewer audit (`reviewer.md` §25, `V-AUTO-02`) has stable
  data to diff against" — drop "future". — **AC**: `grep -n "future reviewer audit" src/agents/implementer.md`
  returns zero matches.
- [ ] **Rebuild dist trees**: run the project's standard build step so
  `.claude/`/`.cursor/`/`skills/`/`codex-*`/`.agents/build/`/`plugins/` copies of both edited
  files regenerate from `src/`. — **AC**: `git status --short` shows the corresponding generated
  files as modified alongside the two source files; no generated file left stale relative to its
  source.
- [ ] **Verify no residual stale claim**: re-run
  `grep -rn "not implemented\|will consume\|tracked issue\|future reviewer audit" src/ documentation/`
  and confirm the only remaining hits are the accurate `doc-governance.md:85` (#464, still open)
  and the out-of-scope brainstorm doc noted in Claims Verified row 5. — **AC**: no new
  false-forward-looking claim introduced by this diff; the two-file edit set matches the
  Touch-Paths declared above exactly.

## Sprint Contract
Done when both stale-claim sites are corrected to state the D4 audit and the #474/#557
discriminator gap are implemented (matching the adjacent D2 bullet's accurate phrasing style),
the corresponding generated dist trees are rebuilt, and a fresh sweep confirms no other
"not implemented / tracked issue #N / future ... (#N)" claim in `src/` or `documentation/`
references a now-closed issue. All tasks above carry their own AC; no task falls back to the
generic "tests and linters pass" definition of done since this is a docs-only, no-test-suite
change — the grep-based ACs above are this issue's test suite.

## Recurrence-Prevention Verdict
Neither existing mechanism covers this defect class:

- **`V-DOCFACT-01`** (reviewer.md §18) is diff-scoped by design (only fires when the diff touches
  `documentation/**` or a root companion file) *and* its own scope limits explicitly exclude
  "forward-looking predictions" as a non-finding — this class would be excluded even if the file
  had been in-diff.
- **`V-DOC-04`** (docs kaizen hunt kind) is tree-wide but structurally scoped to
  `INDEX.md`-row-resolves-to-no-file and `supersedes:`-resolves-incorrectly — it does not read
  prose for "cites a now-closed issue as future/unimplemented work."

The issue body's own suggested detector (grep `src/`/`documentation/` for a forward-looking
phrase near a `#NNN` reference, resolve issue state via the forge, flag closed ones for human
read) is real and would have caught all three sites fixed here. Building it is explicitly **out
of scope for this xs plan** — the issue's own Pareto note computes Priority = 30 (Gain 3 × (11 −
Effort 1)) for the narrow fix alone, exactly at the `V-PARETO-02` gate, and the issue text itself
flags `V-KISS-01`/`V-YAGNI-01` against over-building the general checker in the same pass.
**Recommendation: file a separate follow-up issue** for the mechanical "forward-looking claim +
closed issue number" detector once this plan merges — do not fold it into this issue's scope.
