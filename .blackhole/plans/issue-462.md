---
issue: #462
plan_base_commit: b2e764a
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #462

## Objective

Close leg 1 of epic #442 (ADR-021 D6 Scope 1 — "blackhole's own `documentation/` tree"): add
`scripts/checks/doc-health.check.ts` (glob-discovered by `scripts/verify.ts`, following the
`adr-status.check.ts` precedent) and extend `src/references/doc-governance.md` with the
doc-tree health thresholds (in blackhole's own words) and the INDEX.md maintenance obligation
(named owning agent + row format). This delivers owner ruling **R-001**
(`documentation/reference/product-principles.md`, `active`, `rulings_revision: 4` as of this
refresh — rechecked this turn; R-002 "merge_mode has no default" and R-003 "decision gates carry
an executive summary" were both added to the ledger since the prior plan version and neither
constrains this issue's scope): mercure's `documentation/` integration is a floor, not a
target — this plan brings blackhole's own tree to parity on the two obligations mercure has that
blackhole lacked (INDEX.md upkeep, doc-tree health signal), owned by no new agent (`implementer`,
reusing its existing ADR-021 D2 carry-step role).

**Explicitly out of scope** (sibling issues, verified current on `gh issue view` this turn):
`reviewer.md`'s judgment audit for consumer-repo trees (→ **#464**, "Blocked by #462" — judgment
side: supersession-chain coherence, no new V-codes); generating blackhole's own root
`documentation/INDEX.md`, backfilling the 8 ADRs missing `type:` frontmatter, and the
`docs_governance` config block on `.blackhole/config.json` (→ **#463**, "Blocked by #462" —
repo self-conformance data migration). Both siblings are explicitly gated on this issue landing
first. This plan's check must be green on a tree where none of that migration has happened
yet — see Execution Strategy.

**Why this is critical path (refresh context, unchanged from spawn — restated for the plan's own
record):** PR #487 (issue #467, ADR-021 D2 carry-step) is CI-green and mergeable but held with
`merge_after: [462]`. Its review returned a V-RULE-01 BLOCK. ADR-021 § Sequencing states D6
(this issue) is a **binding prerequisite** for D1/D2/D4, not a parallel track — "the tree must
be able to absorb growth before growth is authorised." In practice D1 (#475/3b229b6) already
shipped ahead of D6; the owner's decision was to hold D2 (#487) rather than widen it or grant an
exception, which is what makes landing #462 the unblocking action. See **## Design Decision:
#487 Carry-Step Gap** below for a residual gap this plan's scope does not close on its own.

## Design Decision: #487 Carry-Step Gap (finding for the orchestrator, not fixed by this plan)

Read directly against `implementer.md`'s Carry Staged Artifacts section as it stands in PR #487
(`git -C /tmp/blackhole-campaign/wt-467 diff 3b229b6..601591c -- src/agents/implementer.md`,
verified this turn) and against `blackhole-state.md` § Staging / `investigator.md` on
`origin/main`:

- The carry-step's INDEX-row logic only fires for a manifest entry whose `target_kind` is
  **`append_row`**. Today the **only** producer that stages a paired `append_row` entry is
  `planner.md` §4.8's design/ADR route, and it targets `documentation/decisions/INDEX.md` — a
  different file from the root `documentation/INDEX.md` this issue's schema governs.
- `investigator.md`'s `analyze`/`investigate` sub-modes (`blackhole-state.md` § Staging,
  confirmed on `origin/main`) each stage exactly **one** manifest entry —
  `target_kind: new_file`, no paired `append_row` entry for the root INDEX. The carry-step's
  `new_file` branch for `produced_by: investigator` only rewrites frontmatter; it never touches
  `documentation/INDEX.md`.
- **Consequence**: once #463 creates the root `documentation/INDEX.md` and this issue's
  `V-DOCHEALTH-02` (orphan-file detection, **blocking**) ships, any future `analyze`/`investigate`
  artifact carried by #487's mechanism lands in `documentation/` with no INDEX row — reproducing,
  mechanically, the exact defect #442 exists to close. `V-DOCHEALTH-02` will eventually *catch*
  this (next `bun run verify` after #463 lands), but the carry-step does not *prevent* it, which
  is the narrower behavior the reviewer's V-RULE-01 finding on #487 named.
- **This plan's Touch-Paths deliberately exclude `implementer.md` and `investigator.md`** (owned
  by neither #462, #463, nor #464 per the current epic decomposition — a genuine gap in #442's
  three-way split, not an oversight in this plan). Landing #462 satisfies the textual/procedural
  reading of the V-RULE-01 finding (the obligation, schema, and enforcement mechanism now exist,
  restoring ADR-021's binding D6-before-D2 sequencing) but does **not** close the behavioral gap
  in #487's carry-step for non-ADR docs.

[NEEDS CLARIFICATION: closing the #487 carry-step gap has two candidate designs — (a) extend
`implementer.md`'s carry-step to self-derive a root-INDEX row for any `new_file` target under
`documentation/` lacking a paired `append_row` entry, computed from the frontmatter it already
rewrites (`type`, `status`) plus a one-line summary taken from the doc's first `#` heading — no
`investigator.md` change needed; or (b) widen `investigator.md`'s staging contract so
`analyze`/`investigate` also stage a companion `append_row` entry targeting
`documentation/INDEX.md`, mirroring planner's ADR pattern, which requires investigator to author
an INDEX summary line at staging time. (a) is more surgical (one file, no manifest schema
change) but pushes summary-authoring responsibility onto implementer at carry time; (b) keeps
summary-authoring with the agent that has the fullest context on the doc's content but touches
two files and the manifest schema. Recommend filing this as a fast-follow issue once #462/#463
land and `V-DOCHEALTH-02` is live to confirm the gap is real on a populated tree, rather than
guessing at a fix now.]

## Touch-Paths

- `scripts/checks/doc-health.check.ts` (new)
- `scripts/verify.doc-health.test.ts` (new)
- `src/references/doc-governance.md` (extend) — plus all generated dist trees per
  `scripts/lib/build/targets.ts`
- `scripts/lib/build/facts.ts` — the `EXPECTED_CHECK_COUNT` constant, plus new exported
  doc-tree-health threshold constants (SSOT — see Codebase Conventions). Issue #447, which
  previously reserved this file via a concurrent edit, **closed** (merged as PR #470,
  `8de7f7f`) since the prior plan version — this is no longer a live collision, but the general
  risk (any concurrently-implementing issue touching `facts.ts`) still applies; treat
  `EXPECTED_CHECK_COUNT`'s value as unstable and always re-read it live (see Execution
  Strategy #1).
- `documentation/reference/check-utils-blast-radius.md` — maintenance update only (append
  `doc-health.check.ts` as a consumer row; the file's own "Maintenance" section requires this
  after adding any `scripts/checks/*.check.ts` module). Not a behavioral change to
  `check-utils.ts` itself.

Not touched, and must not be: `src/references/blackhole-vcodes.md`,
`src/references/worker-schemas.md`, `src/references/orchestrator-runtime.md`,
`scripts/lib/build/trees.ts`, `templates/hooks/**`; `src/agents/implementer.md`,
`src/agents/investigator.md`, `src/agents/reviewer.md`, `documentation/INDEX.md`,
`documentation/decisions/ADR-*.md`, `.blackhole/config.json` (owned by #463/#464, or — per the
Design Decision above — by neither sibling and deferred to a fast-follow issue).

## Critical Files

- `scripts/checks/check-utils.ts` — shared `root`/`read()`/`CheckResult` primitives, **22**
  direct import consumers as of this refresh (`git grep -l "from './check-utils" origin/main --
  scripts/checks/`, verified this turn — was cited as 21 in the prior plan version and in
  `check-utils-blast-radius.md`'s own "Change-impact summary" table, both now stale by one).
  Reuse read-only; do not modify `check-utils.ts` itself. Adding `doc-health.check.ts` makes it
  the **23rd** consumer — update `check-utils-blast-radius.md`'s consumer table and its "21
  direct consumers" references accordingly (Task Breakdown).
- `scripts/lib/build/facts.ts` — no longer reserved by #447 (closed). Touch only the
  `EXPECTED_CHECK_COUNT` line plus the new threshold-constant export; minimal diff.
- `scripts/lib/build/content.ts` — reuse `parseMdFrontmatter`/`parseFrontmatterFields`; do not
  reimplement frontmatter parsing (`V-INT-02`).
- `scripts/verify.ts` — glob-discovers `*.check.ts` files at runtime; do **not** edit it, the new
  check file is auto-discovered by its filename alone. Imports `EXPECTED_CHECK_COUNT` from
  `facts.ts` for its non-blocking mismatch warning (`verify.ts:2,44` on `origin/main`).

## Codebase Conventions

| Concern | Convention | Evidence |
|---|---|---|
| Check-file shape | Pure exported helper functions (`find*`/`check*` naming) + thin `check*` wrapper returning `CheckResult` + a `runChecks(): CheckResult[]` domain entrypoint, glob-discovered, no central registry | `scripts/checks/adr-status.check.ts`, `scripts/checks/parity-matrix.check.ts` |
| Absent-file SKIP | `if (!fs.existsSync(X)) return { id, ok: true }` — no read/parse attempted | `parity-matrix.check.ts:148-150` (binding precedent named in the spawn prompt) |
| Frontmatter parsing | `parseMdFrontmatter` / `parseFrontmatterFields` from `../lib/build/content.ts` | `adr-status.check.ts:3` |
| File globbing | `Bun.Glob(pattern).scanSync({ cwd })`, no added dependency | `verify.ts:14` |
| Test naming | `scripts/verify.<domain>.test.ts` | `verify.adr-status.test.ts`, `verify.parity-matrix.test.ts` |
| Content-size gate | `scripts/checks/*.check.ts` wildcard budget — `maxFileLoc: 218`, `maxSectionLoc: 68` per `check*` function — applies automatically to any new file matching the glob; no `facts.ts` `CONTENT_GATE_BUDGETS` table edit needed | `content-gates.check.ts`, `facts.ts` `CONTENT_GATE_BUDGETS` table (`origin/main`) |
| Check-specific V-code IDs | IDs minted for internal repo-hygiene checks (`V-ADR-*`, `V-PMATRIX-*`, `V-AGENTDIR-*`, `V-DOCTABLE-*`, etc.) live **only** in the check file and its adjacent reference doc — never restated in `blackhole-vcodes.md`, which is the agent-facing table for campaign findings on consumer repos | Grepped every `id: 'V-...'` across `scripts/checks/*.check.ts` against `blackhole-vcodes.md`'s table — zero overlap for any check-specific ID |
| Root-INDEX row format | Reuse the 5-column schema already in production at `documentation/decisions/INDEX.md` (`path \| summary \| type \| status \| review_trigger`) — do not invent a second schema for the root index (`V-INT-03`) | `documentation/decisions/INDEX.md:1-4` (verified unchanged on `origin/main` this refresh) |
| Numeric-fact SSOT | A fact consumed by more than one file (a check + a prose description, or a check + a test) is declared **exactly once** as an exported constant in `scripts/lib/build/facts.ts`, never restated as an inline literal at any consumption site — `doc-health.check.ts`'s four thresholds follow the exact pattern `CONTENT_GATE_BUDGETS`/`EXPECTED_CHECK_COUNT` already establish. `doc-governance.md`'s prose states the same four numbers narratively (required by the issue's own AC) but cites `facts.ts`'s export by name as the canonical source, and a dedicated assertion in `verify.doc-health.test.ts` parses the four numbers back out of the compiled `doc-governance.md` prose and diffs them against the live constants — the same "declared once, independently verified" discipline `facts.ts`'s own header comment describes for `V-GROUND-01` | `facts.ts` header comment (`origin/main`): "declared exactly once (ADR-007 T3/R1′) ... never restate any of these as an inline literal at a consumption site" |
| `EXPECTED_CHECK_COUNT` current live value | **39** on `origin/main` as of this refresh (was 36 at the prior plan version; #447's 3 hook checks landed via PR #470 in between). Treat as a moving target, not a fact to hardcode — see Execution Strategy #1 | `scripts/lib/build/facts.ts:117` on `origin/main` |

## Database/API Schema Changes (check-result contract baseline)

`V-API-01` baseline for this diff — the `CheckResult` ids `doc-health.check.ts` introduces.
None touch `blackhole-vcodes.md`: two reuse existing WARN-severity `V-DOC-GOV` codes, three are
freshly minted following the `V-ADR-*`/`V-PMATRIX-*` precedent (see Codebase Conventions row
above).

| id | Concern | Blocking? | SKIP / non-fire condition |
|---|---|---|---|
| `V-DOC-GOV-02` (reused) | Lifecycle frontmatter (`type:`/`status:` keys present) on every `documentation/**/*.md` file, excluding any file named `INDEX.md` and `documentation/milestones/_archived/**` | **No** — `ok: true` always; `detail` lists violating files when found. Honors the code's existing WARN severity in `blackhole-vcodes.md` and avoids hard-failing `bun run verify` (a `.github/workflows/verify.yml` push+PR gate) on the 8 ADRs #442 already measured as missing `type:` (backfilled by sibling #463, not this issue) | none — always runs |
| `V-DOC-GOV-03` (reused) | Canonical filename — no `-YYYY-MM-DD` suffix; `ADR-*.md` and `INDEX.md` exempt | **No** — same non-blocking rationale as above (WARN severity; current tree is measured clean on this axis, but the non-blocking design is a deliberate, not accidental, choice for consistency) | none — always runs |
| `V-DOCHEALTH-01` (new) | Every row in `documentation/INDEX.md` resolves to an existing file on disk (dangling-reference detection — mirrors mercure's structural-staleness rule, which blackhole cannot reuse the `V-DOC-04` id for since that id already means something else here) | **Yes** — `ok: false` on any unresolved row | `documentation/INDEX.md` absent → `ok: true`, no read attempted (binding precedent: `parity-matrix.check.ts`'s `checkParityMatrix`; #463 has not created this file yet, confirmed still absent on `origin/main` this refresh) |
| `V-DOCHEALTH-02` (new) | Every `documentation/**/*.md` file — excluding `documentation/decisions/**` (governed separately by its own `INDEX.md` + `adr-status.check.ts`), any `INDEX.md` file, and `documentation/milestones/_archived/**` — has a corresponding row in `documentation/INDEX.md` (orphan-file detection; operationalizes the new INDEX.md Maintenance obligation below). See the Design Decision section above — this is the code that will eventually catch #487's residual carry-step gap for non-ADR docs, once #463's root INDEX.md exists | **Yes** — `ok: false` on any orphan | Same SKIP as `V-DOCHEALTH-01` |
| `V-DOCHEALTH-03` (new) | Aggregated doc-tree health thresholds: 400-line single-doc ceiling (excludes `INDEX.md` files, which have their own row ceiling instead), 200-row root-INDEX ceiling, 500-file tree-size advisory, 90-day deprecation window (`status: deprecated` docs whose `last_updated` exceeds 90 days) — numeric values imported from `facts.ts`'s new export, never hardcoded in the check (see Codebase Conventions "Numeric-fact SSOT") | **No** — `ok: true` always; `detail` lists every threshold crossed. Mirrors mercure's own framing for this exact signal — mercure has no CI-blocking equivalent either; it surfaces via a SessionStart hook, not a hard gate | 200-row sub-assessment contributes nothing to `detail` when `documentation/INDEX.md` is absent; the other three sub-assessments run unconditionally against the live tree |

**Root-INDEX row-path contract** (binding on sibling #463, which creates the file — stated here
because this plan's check enforces it): rows use paths **relative to `documentation/`** (e.g.
`decisions/ADR-021-durable-artifact-staging.md`, `audits/foo.md`) — distinct from
`documentation/decisions/INDEX.md`'s existing convention of bare filenames relative to its own
directory (a per-folder index, unambiguous within one folder alone; the root index spans many
folders and needs the folder-prefixed form, matching mercure's own row example).

## Dependency Blast-Radius

Trigger met: extending `src/references/doc-governance.md` with two new `##` sections
(`## Doc-Tree Health Signal`, `## INDEX.md Maintenance`) touches an interface with **5** distinct
consumer files, above the 3-consumer threshold (`planner.md` § Standard Track). Grep-verified
this turn (`git grep -n "doc-governance.md" origin/main -- src/`):

| Consumer | Classification | Note |
|---|---|---|
| `src/agents/implementer.md:74,216` | TRANSPARENT | Generic pointer ("apply per `doc-governance.md`") — picks up the new sections' meaning textually; no wording in the citing file needs to change |
| `src/agents/planner.md:119,285` | TRANSPARENT | Same generic-pointer pattern; cites `doc-governance.md`'s search-before-write and Repo Convention Precedence sections, both untouched by this diff |
| `src/references/artifact-contract.md:6,15,27` | TRANSPARENT | Cites the kill switch and Repo Convention Precedence; this diff adds new sections, does not alter those |
| `src/references/hunt/parity.md:66` | TRANSPARENT | Presence/well-formedness check against the file as a whole; additive sections do not change well-formedness |
| `src/references/plan-template.md:29` | TRANSPARENT | Same generic-pointer pattern as implementer.md/planner.md |

All five are TRANSPARENT because the two new sections are purely additive — no existing section's
heading, meaning, or content changes (enforced as an explicit AC on the doc-governance.md task
below). No BREAKING or DEPRECATION consumers identified.

## Execution Strategy & Stop Conditions

1. **`EXPECTED_CHECK_COUNT` — never hardcode, always re-read live.** Issue #447 (the prior
   plan's cited collision) is now closed (PR #470, `8de7f7f`), and the live value has already
   moved once as a result — 36 → 39 — since the prior plan version. Do not treat 39 as fixed
   either. At implementation time: run `bun run verify` (or read `scripts/lib/build/facts.ts`
   directly) to get the *current* live value, count the exact length of `doc-health.check.ts`'s
   `runChecks()` return array (expected 5 per the contract table above), and set
   `EXPECTED_CHECK_COUNT` to their sum. If the implemented array length differs from 5, that's a
   design change mid-implementation — flag it to the reviewer rather than silently adjusting the
   increment. This constant has now caused two separate PR collisions across the campaign; treat
   any concurrent edit to `facts.ts` as a rebase trigger, not a merge-and-hope.
2. **Transient CI risk on the 400-line ceiling.** 6 files in the current tree already exceed
   400 lines (#442's measured baseline, worst 443; not re-measured this refresh — re-verify at
   implementation time since the tree has grown across three merges since the prior plan
   version). `V-DOCHEALTH-03` is deliberately non-blocking specifically to avoid `bun run verify`
   (a hard push+PR gate per `.github/workflows/verify.yml`) going red on `main` for a
   pre-existing condition this issue didn't create and isn't scoped to fix. Do not change any
   threshold sub-assessment to blocking without re-opening this stop condition with the
   reviewer/orchestrator first.
3. **`documentation/INDEX.md` absence is the expected starting state.** Reconfirmed absent on
   `origin/main` this refresh. `V-DOCHEALTH-01` and `V-DOCHEALTH-02` MUST SKIP (`ok: true`, no
   `fs.readFileSync` call) exactly like `parity-matrix.check.ts`'s `checkParityMatrix` when the
   file doesn't exist — verify this with a dedicated test against a fixture directory lacking the
   file, never against the live tree (whose current absence is itself sibling #463's job to
   resolve, not a fact to hardcode into a test assertion).
4. **No merge-order dependency on #463 is required by this design** — `V-DOC-GOV-02`'s frontmatter
   scan will legitimately report the 8 known ADR violations in `bun run verify`'s console output
   regardless of merge order, but never fails the build (see contract table). If a future change
   makes any of these checks blocking, that reintroduces a real sequencing dependency — flag it
   explicitly rather than assuming it away.
5. **No `blackhole-vcodes.md` edit, by design, not by omission.** This plan mints
   `V-DOCHEALTH-01/02/03` but does not add them to the reserved `blackhole-vcodes.md` table
   (currently 64 rows on `origin/main`, up from 62 at the prior plan version — this issue does
   not touch that count either way), following the established precedent that internal-hygiene
   check ids never appear there (see Codebase Conventions). If a reviewer decides these belong
   in the agent-facing table, that is new scope — do not force the reserved file to unblock this
   plan.
6. **Content-gate budget.** `doc-health.check.ts` must fit the `scripts/checks/*.check.ts`
   wildcard budget (218 LOC file, 68 LOC per `check*` function), enforced automatically by the
   pre-existing `V-CONTENTGATE-01` check. If the 5-`CheckResult` design doesn't fit, consolidate
   further (e.g. fold `V-DOCHEALTH-01`/`02` into one combined INDEX-integrity `CheckResult`)
   rather than treating the budget as negotiable (`V-KISS-01`).
7. **`INDEX.md` maintenance obligation is stated as rule text only in this plan's scope.**
   `src/agents/implementer.md` is not a Touch-Path here, so the new obligation is not yet wired
   into implementer's numbered steps as an explicit checklist item — its existing citations of
   `doc-governance.md` are generic pointers to "the obligations in this file" and will pick up
   the new section's meaning textually (see Dependency Blast-Radius above), but procedural
   wiring (an explicit INDEX-upsert step in the carry-step) is a follow-up, not this issue's AC.
   **See "Design Decision: #487 Carry-Step Gap" above** — this refresh sharpened this stop
   condition from a general note into a concretely evidenced gap against PR #487's actual diff.
8. **Threshold numeric SSOT.** Per the Codebase Conventions "Numeric-fact SSOT" row: declare the
   four doc-tree-health thresholds exactly once as an exported constant in
   `scripts/lib/build/facts.ts`. Do not let `doc-health.check.ts` and `doc-governance.md`'s prose
   independently hardcode the same four numbers — the prose states them narratively (required by
   the issue AC) but must cite `facts.ts` and be checked against it by a dedicated test, not
   simply eyeballed for agreement at review time.
9. **`check-utils-blast-radius.md` maintenance is part of this issue's diff, not a side effect.**
   That file's own "Maintenance" section requires an update "after adding ... a
   `scripts/checks/*.check.ts` module" — this issue adds one. Bump its "21 direct consumers"
   references (now 22 before this issue, 23 after) and append a `doc-health.check.ts` row to its
   consumer table.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `with-test-lock bun test` to confirm the existing suite
  is green before any edit. — **AC**: baseline pass/fail counts quoted in the completion
  evidence.
- [ ] **Write failing tests** in `scripts/verify.doc-health.test.ts` using synthetic fixture
  directories/content only (never the live `documentation/` tree, which has known pre-existing
  violations that must not leak into test assertions): (a) frontmatter-presence violation + a
  clean case, (b) canonical-filename date-stamp violation + an ADR-exempt case, (c) a dangling
  INDEX row, (d) an orphan file, (e) each of the 4 thresholds crossed + an under-threshold case,
  (f) `documentation/INDEX.md` absent → both INDEX-dependent checks SKIP with no read attempted,
  (g) a test asserting `doc-governance.md`'s stated threshold numbers match `facts.ts`'s exported
  constants (Execution Strategy #8). — **AC**: all listed tests exist and fail for the expected
  reason (module not yet implemented) before any implementation code is written.
- [ ] **Implement `scripts/checks/doc-health.check.ts`**: pure exported helper functions (one per
  concern, `find*` naming mirroring `adr-status.check.ts`) plus a `runChecks(): CheckResult[]`
  domain entrypoint returning exactly the 5 `CheckResult`s from the contract table, reusing
  `check-utils.ts` (`root`, `read`, `CheckResult`), `content.ts`
  (`parseMdFrontmatter`/`parseFrontmatterFields`), and `facts.ts`'s new threshold export (no
  inline threshold literals). — **AC**: `bun test scripts/verify.doc-health.test.ts` fully
  green; file ≤218 LOC; each `check*` function ≤68 LOC.
- [ ] **Add doc-tree-health threshold constants to `scripts/lib/build/facts.ts`**: one exported
  constant (or a small record, mirroring `CONTENT_GATE_BUDGETS`'s shape) carrying the 400-line
  ceiling, 200-row ceiling, 500-file advisory, and 90-day deprecation window, with a header
  comment following the file's existing SSOT convention ("declared exactly once ... never
  restate as an inline literal at a consumption site"). — **AC**: `doc-health.check.ts` imports
  this export and contains zero inline numeric-threshold literals (grep-verifiable:
  `grep -n "400\|200\|500\|90" scripts/checks/doc-health.check.ts` returns no threshold-literal
  hits outside the import).
- [ ] **Extend `src/references/doc-governance.md`**: add `## Doc-Tree Health Signal` (the 4
  thresholds in blackhole's own words, citing `facts.ts`'s new export by name as the numeric
  SSOT, citing `doc-health.check.ts` as the Scope-1 enforcer for this repo's own tree, and
  forward-referencing #464's reviewer judgment audit as the Scope-2 enforcer for consumer-repo
  trees, per ADR-021 D6) and `## INDEX.md Maintenance` (obligation statement; owning agent
  `implementer`, justified by its existing ADR-021 D2 carry-step role — no new agent, fleet
  stays at 8; row format = the existing 5-column schema; the root-index
  path-relative-to-`documentation/` contract; a one-sentence forward-reference to the residual
  carry-step gap documented in this plan's Design Decision section, so a future reader of
  `doc-governance.md` alone is not misled into thinking the obligation is already fully wired).
  State explicitly that Scope-1 enforcement (this repo, via `bun run verify`) is unconditional
  and does not consult `docs_governance.write_governance`, while Scope-2 (consumer-repo
  judgment, #464) is gated by it — consistent with this file's existing gate framing for the
  other five obligations. — **AC**: both new `##` sections are present under
  `src/references/doc-governance.md`; all 4 numeric thresholds are stated as blackhole prose
  (not a verbatim copy of mercure's table) and match `facts.ts`'s export exactly (enforced by
  the test in the prior task's fixture); no existing section's meaning changes (Dependency
  Blast-Radius AC).
- [ ] **Bump `EXPECTED_CHECK_COUNT`** in `scripts/lib/build/facts.ts` per Execution Strategy #1.
  — **AC**: `bun run verify`'s check-count line matches the actual live total with no console
  mismatch warning.
- [ ] **Update `documentation/reference/check-utils-blast-radius.md`** per Execution Strategy #9:
  append a `doc-health.check.ts` row to the direct-consumers table and bump every "21 direct
  consumers" reference to the correct live count (22 before this issue's own addition, 23 after).
  — **AC**: `grep -c "21 direct consumers\|All 21 direct" documentation/reference/check-utils-blast-radius.md`
  returns `0` after the edit; the new row is present and matches the table's existing column
  format.
- [ ] **Rebuild**: `bun run build` (regenerates every dist tree per `scripts/lib/build/targets.ts`
  — do not hand-enumerate `.cursor/`, `.claude/`, `skills/`, `codex-*`, `.agents/build/`,
  `plugins/`). — **AC**: `git status --porcelain` is clean after a second `bun run build` run
  (no drift).
- [ ] **Verify Integrity**: `with-test-lock bun run verify` and `with-test-lock bun test` (full
  suite). — **AC**: full suite green, lint clean; `bun run verify`'s exit code is `0` and its
  console output includes the new `V-DOC-GOV-02`/`03`/`V-DOCHEALTH-01/02/03` lines (both quoted
  in the completion evidence, per Execution Strategy #2/#4 — a nonzero exit here means a
  design regression against this plan's non-blocking contract, not an acceptable outcome).

## Sprint Contract

Every task above carries its own `— **AC**:` condition; "done" means every listed test passes,
`doc-health.check.ts` sits within its content-gate budget, `bun run verify`'s live check count
matches `EXPECTED_CHECK_COUNT` with no mismatch warning, `bun run verify` exits `0` on the
current tree (per the non-blocking design in the contract table — a nonzero exit signals a
regression against this plan, not a pass), `check-utils-blast-radius.md`'s consumer table and
count references are current, and `git status --porcelain` is clean after `bun run build`. No
task falls back to a blanket "tests and linters pass" — each has its own machine-verifiable
condition (`ac_mapping`).

## References

- `documentation/decisions/ADR-021-durable-artifact-staging.md` § D6 ("Doc-governance
  ownership" — Scope 1/Scope 2 split, no new agent) and § Sequencing ("D6 is a prerequisite for
  D3 ... D6 first ... D1/D2/D4 next") — chosen approach: scope-then-decidability split;
  rejected: the original D6 draft that assigned mechanical enforcement to the consumer repo
  (superseded by the "Post-acceptance amendments, A1" note in the same ADR).
- `documentation/reference/product-principles.md` R-001 (`rulings_revision: 4` as read this
  turn) — the ruling this issue delivers.
- Issue #442 (epic), #463 and #464 (siblings, both "Blocked by #462" per `gh issue view` this
  turn), #467/PR #487 (the blocked consumer, diff read directly from
  `/tmp/blackhole-campaign/wt-467` this turn), #447 (closed, PR #470 — no longer a live
  `facts.ts` collision).
