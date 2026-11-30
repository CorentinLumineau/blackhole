---
issue: 490
plan_base_commit: c9d2338
track: standard
task_type: feature
ui_gate: null
rulings_checked_at: 4
ruling_conflicts: []
---

# Issue #490 — ADR-021 D2 fast-follow: carry-step must upsert a `documentation/INDEX.md` row

## Objective

Close the last mile blocking PR #487 (`V-RULE-01` BLOCK, ledger F-00067): the carry-step
promotes `new_file` targets under `documentation/` but never upserts a row into the root
`documentation/INDEX.md` for them. Decide between design (a) implementer self-derivation and
(b) investigator companion-staging **against the now-populated tree** (c9d2338, 31 rows), then
implement the chosen design, idempotently, with an end-to-end test.

## Design Decision: (b) — investigator stages a companion `append_row` entry

**Chosen.** Widen `src/agents/investigator.md`'s `analyze` and `investigate` sub-modes so each
also stages a companion `append_row` manifest entry targeting `documentation/INDEX.md`,
carrying an investigator-authored row (summary written by the agent with full context on the
note's content), mirroring the mechanism `planner.md` §4.8 already uses to stage an ADR's
`documentation/decisions/INDEX.md` row alongside its `new_file` entry.

### Evidence from the observed tree (not a prediction)

Read all 31 rows of `documentation/INDEX.md` (populated by #462/#463, current as of c9d2338)
against each doc's first `#` heading — the exact input design (a) would have to work from:

| Doc | First `#` heading (what (a) would produce) | Actual INDEX summary (what (b) produced) |
|---|---|---|
| `audits/documentation-framework-alignment.md` | `Documentation-Framework Alignment — blackhole vs mercure` | "Documentation-framework alignment audit **that identified the gaps this issue closes**" |
| `brainstorms/implement-side-quality-parity.md` | (title only) | "Early exploration of implement-side quality parity with mercure, **superseded by later ADRs**" |
| `audits/analysis-blackhole-adaptive-phase-routing.md` | `Blackhole Adaptive Phase Routing — Comparison Against mercure's x-auto` | "Comparative analysis of blackhole's fixed pipeline against mercure's x-auto router" |

The first row is the decisive case: the actual summary states **which issue's gap the audit
resolved** — campaign provenance no `#` heading anywhere in the doc can supply, because the
issue link is knowledge external to the doc's own content, held only by the agent that wrote it
in service of that issue. The second row states the doc's **lifecycle disposition**
(superseded), again not derivable from a heading. The third row is the closest case — heading
and summary nearly coincide — showing (a) is not *always* worse, but the ceiling of what a
first-heading derivation can produce is a title rewrite, never the "why this matters, right
now" framing the other 30 rows consistently carry. Empirically, the tree's summary quality is
judgment-bearing, not heading-mechanical — this is the axis design (a) was gambling would not
matter, and it does.

### Steelmanned case for the rejected option, (a)

(a) remains the cheaper *mechanism*: one file (`implementer.md`), no new agent obligation, and
it closes the gap for every `new_file` target uniformly with no per-sub-mode wiring. If future
promotion routes are added (a 4th, 5th target kind), (a) requires zero additional per-route
code — the derivation is generic over any `new_file` entry, where (b) requires each staging
producer to remember to author the companion row. (a) also removes a failure mode (b) has:
an investigator note landing in the manifest with a `new_file` entry but no matching
`append_row` (an authoring omission) is structurally impossible under (a), since the row is
computed unconditionally from what already exists, not authored separately and thus authorable
incorrectly-or-not-at-all. If summary quality is judged non-essential (a bare-title INDEX is
still discoverable, just less informative), (a)'s uniformity and immunity to authoring-omission
are real, non-trivial advantages that (b) sacrifices for a scanability gain.

### Cost correction, checked against the actual manifest schema

The issue framed (b)'s cost as "two files plus a manifest schema change." Reading
`src/references/blackhole-state.md` § Staging directly (not assumed): `entries[].route`
already includes `analyze`/`investigate`, and `entries[].target_kind` already includes
`append_row` — both enum members pre-exist for exactly this use, added when D1 shipped. **No
new enum value is required.** The only manifest-adjacent change is documentation: the existing
example JSON block only shows a `design` → `documentation/decisions/INDEX.md` `append_row`
row; it needs a second example showing `analyze`/`investigate` → `documentation/INDEX.md`. This
lowers (b)'s real cost below the issue's own estimate and is itself part of the evidence this
decision is grounded in the checked tree rather than the issue's original (pre-tree) framing.

### Why not (a), given the steelman above

The steelman's failure-mode argument (authoring omission) is answered structurally, not
dismissed: Task 5/6 below give the `append_row` branch a generic, reusable idempotent-append
primitive shared with the existing doc-health check (`parseRootIndexRows`), so a missing
companion row is independently *catchable* by `V-DOCHEALTH-02` (`findOrphanDocs`) — already
running in this repo's own `verify.ts` — rather than silently absent. That closes the specific
gap the steelman raises without giving up (b)'s summary-quality win. The uniformity argument
(new future target kinds need zero new code under (a)) is real but speculative — no such kind
is proposed anywhere in the current backlog (`V-YAGNI-01`: do not pay (a)'s summary-quality
cost today for a generality that has no current consumer).

## Composition note — branch this from `blackhole/issue-467`, not `origin/main`

**Critical, read before starting implementation.** `plan_base_commit` above is `c9d2338`
(`origin/main`), per the standard plan-authoring convention. But the two touch-paths this plan
edits most (`src/agents/implementer.md`'s `## Carry Staged Artifacts` section, and
`src/agents/investigator.md`'s already-updated stale-pointer text) **do not exist in that form
on `origin/main`** — they exist only on the unmerged branch `blackhole/issue-467` (PR #487,
currently HELD on the very F-00067 finding this plan resolves), tip commit `601591c`.
Verified directly: `grep -c "Carry Staged Artifacts" src/agents/implementer.md` on `c9d2338` is
`0`; on `601591c` it is present at line 231. Implementation must branch from or rebase onto
`601591c`, not `c9d2338` — a diff built against bare `origin/main` will not find the
`## Carry Staged Artifacts` section this plan's Task 4 amends, and will conflict when #487
eventually merges. This is exactly the "compose with what's already written" requirement from
the spawn context, made explicit as a plan instruction rather than left implicit.

## Touch-Paths

- `src/agents/investigator.md` (source; plus all generated dist trees per
  `scripts/lib/build/targets.ts`)
- `src/agents/implementer.md` (source; plus all generated dist trees per
  `scripts/lib/build/targets.ts`)
- `src/references/blackhole-state.md` (source; plus all generated dist trees per
  `scripts/lib/build/targets.ts`)
- `scripts/checks/doc-health.check.ts`
- `scripts/verify.doc-health.test.ts`

## Documentation Impact

None — this plan does not create or modify any file under `documentation/`. It changes agent
prompts and a checked-in reference doc under `src/references/` (already covered by its own
source/dist Touch-Path convention above, not `documentation/`'s governance), plus adds a pure
function and tests under `scripts/`. It changes **runtime** behavior: future campaign turns
using the updated `investigator.md` will write new rows into `documentation/INDEX.md` — those
future writes are the carry-step's existing, already-governed mechanism (search-before-write
and canonical naming are `doc-governance.md`'s concern for the *promoted* file itself, not for
this plan's own diff).

## Critical Files

| File | Why sensitive |
|---|---|
| `src/agents/implementer.md` § Carry Staged Artifacts | Shared, unconditional carry-step for every `route`; a wording error here changes idempotency behavior for the *existing* ADR `append_row` case (`documentation/decisions/INDEX.md`) as well as the new one — this section is not new to this plan, it is being generalized, so a regression here breaks design's already-shipped promotion path too |
| `.blackhole/staged/<issue>/manifest.json` schema (documented in `blackhole-state.md`) | Consumed by the implementer's carry-step at PR-open time; a malformed entry is caught by implementer's existing defensive shape guard (skip + `new_findings[]`), but a *schema documentation* error here would silently mis-teach every future producer |

## Codebase Conventions

| Concern | Convention | Source |
|---|---|---|
| Staging a `new_file` + companion `append_row` pair | `planner.md` §4.8 Design Track Gate — stage the ADR body (`new_file`) and its INDEX row (`append_row`) as two entries in the same manifest update, both `route: design` | `src/agents/planner.md` §4.8 (Design Track Gate) |
| Root-INDEX row schema (5 columns) | `path \| summary \| type \| status \| review_trigger`, same shape as `documentation/decisions/INDEX.md` | `scripts/checks/doc-health.check.ts:71-79` (`RootIndexRow`, `parseRootIndexRows`) |
| Frontmatter values for investigator-promoted docs (`type`, `status`, `review_trigger`) | `sub_mode → type: analysis` (both `analyze`/`investigate`); `status: current`; `review_trigger: "on file change"` | `src/agents/implementer.md` § Carry Staged Artifacts, frontmatter-rewrite mapping table (branch `601591c`, ~line 262) — the row fragment must use the **same** computed values, never re-derive them, so the file's own frontmatter and its INDEX row never disagree (`V-DRY-01`) |
| Idempotent row-append primitive | Reuse `parseRootIndexRows` rather than re-parsing the table (`V-INT-02`) | `scripts/checks/doc-health.check.ts` |
| Test fixture pattern for this file | `makeTempDir` / `write` / `FM` helpers already established in `verify.doc-health.test.ts` | `scripts/verify.doc-health.test.ts:20-46` |
| Manifest write protocol | Atomic `.tmp` + `mv`; a producer appends only its own entries in one update | `src/references/blackhole-state.md` § Write protocol extension |

## Task Breakdown

1. **Investigator `analyze` sub-mode — stage companion `append_row`.** In
   `src/agents/investigator.md`'s `analyze` sub-mode promotion paragraph (currently ~line 89-99
   on `origin/main`; verify against `601591c` per the composition note), after staging the
   `new_file` entry, also write a row fragment at `.blackhole/staged/<issue>/index-row.md`
   (investigator-authored `summary`; `type`/`status`/`review_trigger` computed via the
   Codebase Conventions row above) and append a second manifest entry
   (`route: analyze`, `sub_mode: analyze`, `target_kind: append_row`,
   `target_path: documentation/INDEX.md`) in the **same** atomic manifest update as the
   `new_file` entry.
   — **AC**: `grep -c "append_row" src/agents/investigator.md` increases from `0` (baseline,
   `origin/main` c9d2338) to at least `1` inside the `analyze` sub-mode section, and the new
   text names `documentation/INDEX.md` as the `target_path` and cites the frontmatter-rewrite
   mapping table for `type`/`status`/`review_trigger` values (no re-derivation).

2. **Investigator `investigate` sub-mode — stage companion `append_row`.** Same change,
   applied to the `investigate` sub-mode promotion paragraph (currently ~line 49-59).
   — **AC**: the `investigate` sub-mode section gains an equivalent `append_row` staging bullet;
   `grep -c "append_row" src/agents/investigator.md` after Tasks 1+2 is `2` (one occurrence per
   sub-mode section, verified by `grep -n` showing one hit under each `##` heading).

3. **Manifest documentation — second example, no schema change.** In
   `src/references/blackhole-state.md` § Staging, add a second `entries[]` example to the
   `manifest.json` code block showing an `analyze`/`investigate` → `documentation/INDEX.md`
   `append_row` pair, and update the `entries[].target_path` field description to state it may
   target either `documentation/decisions/INDEX.md` (design route) or `documentation/INDEX.md`
   (analyze/investigate routes) — explicitly note no new enum member was required for `route`
   or `target_kind`.
   — **AC**: the `manifest.json` example block in `blackhole-state.md` contains two distinct
   `target_path` values across its example entries (`documentation/decisions/INDEX.md` and
   `documentation/INDEX.md`); the `entries[].target_path` row in the field table names both.

4. **Generalize the carry-step's idempotency-guard wording.** In
   `src/agents/implementer.md` § Carry Staged Artifacts (branch `601591c`, ~line 259-261),
   change "check `target_path` ... for an existing row with the same discriminator (ADR
   number/slug) first" to "same discriminator (the row's `path` column value)" — the mechanism
   was always generic (it reads the staged fragment and compares against `target_path`'s
   existing rows), only the wording described it as ADR-specific.
   — **AC**: `git diff` on `src/agents/implementer.md`'s § Carry Staged Artifacts shows the
   phrase "ADR number/slug" replaced by "the row's `path` column value"; no other line in that
   section changes (scope discipline — this is a wording generalization, not new logic).

5. **Idempotent row-append primitive.** In `scripts/checks/doc-health.check.ts`, add
   `appendIndexRowIfAbsent(indexContent: string, row: RootIndexRow): { content: string;
   appended: boolean }`, built on the existing `parseRootIndexRows` (no re-parsing logic
   duplicated): if a row with the same `path` already exists, return `{ content: indexContent,
   appended: false }`; otherwise append a well-formed 5-column row line and return
   `{ content: <new content>, appended: true }`. Export it alongside the file's other exports.
   — **AC**: `bun test scripts/verify.doc-health.test.ts` (added in Task 6) passes; the function
   is exported and importable from `./checks/doc-health.check.ts`; calling it twice with the
   same `row.path` on the second call's output leaves `parseRootIndexRows(...)` length
   unchanged from the first call.

6. **End-to-end promotion test against a manifest fixture.** In
   `scripts/verify.doc-health.test.ts`, add a `describe('appendIndexRowIfAbsent ...')` block
   using the file's existing fixture helpers, covering:
   - a fresh 0-row fixture INDEX.md + one well-formed `RootIndexRow` → `appended: true`, 1 row,
     all 5 columns present and non-empty;
   - re-running the identical call on the *first* call's output → `appended: false`, row count
     still 1 (idempotency);
   - a fixture manifest-entry object (`{ route: 'analyze', sub_mode: 'analyze', produced_by:
     'investigator', target_kind: 'append_row', target_path: 'documentation/INDEX.md' }`) paired
     with a staged row fragment string, parsed via `parseRootIndexRows` (reusing the same
     parser for the staged fragment as for the target file — `V-INT-02`) and promoted through
     `appendIndexRowIfAbsent`, asserting the promoted row matches the staged fragment's 5
     fields exactly.
   — **AC**: `bun test scripts/verify.doc-health.test.ts` exits 0 with all new tests passing
   (fresh evidence required before claiming this task complete — quote the test runner output);
   the new describe block's assertions cover both first-append and idempotent-reapply paths.

## Execution Strategy (Stop Conditions)

- If the `## Carry Staged Artifacts` section is not found at the expected location on the
  branch actually checked out (composition note above), STOP — do not improvise a new carry-step
  section; confirm the correct base commit (`601591c` or later on `blackhole/issue-467`) before
  proceeding.
- If `parseRootIndexRows` does not exist or has a different signature than shown in the
  Codebase Conventions table, STOP — the primitive this plan reuses may have changed since
  this plan was written; re-verify against the live file rather than assuming the plan's
  citation is still accurate.
- Do not widen the `route`/`target_kind` enums in `blackhole-state.md` — Task 3 verified no new
  enum member is needed; adding one anyway is scope creep against this plan's own evidence.
- Resource-frugal gate before running `bun test`: check `free -m` `MemAvailable` (≥2500MB) and
  `load1 / nproc` (per `resource-frugal-testing.md`); prefer `with-test-lock bun test
  scripts/verify.doc-health.test.ts` if `with-test-lock` is on `PATH`.
- This plan does not itself resolve ledger finding F-00067 or clear PR #487's `V-RULE-01`
  BLOCK — that is the reviewer's re-audit once this diff lands, not an implementer action.

## Sprint Contract

Definition of done for every task above is its own `— **AC**:` line; there is no task in this
plan without a narrower AC than "tests pass" (Tasks 5/6 both name the specific test file/
assertions, not a blanket suite run).

## References

- **Issue**: #490 (this plan)
- **ADR**: `documentation/decisions/ADR-021-durable-artifact-staging.md` § D2 (carry-step
  location — extends the existing Stop condition), § D3 (unconditional promotion, R-001
  amendment), § D6 (doc-governance ownership split), § Sequencing (D6 before D3/D1/D2)
- **Ruling**: `documentation/reference/product-principles.md` R-001 (documentation-integration
  floor) — this plan is what makes R-001 true for the carry-step rather than aspirational; no
  exception entry needed
- **Prior plan**: `.blackhole/plans/issue-462.md` — origin of the `[NEEDS CLARIFICATION]`
  marker this plan resolves
- **Blocked PR**: #487 (branch `blackhole/issue-467`, tip `601591c`) — see Composition note
- **Related, explicitly out of scope**: #482 (manifest structural guard — not implemented
  here; this plan's Task 5/6 give the row-append path a *test*, not a schema validator), #464
  (not implemented here)
