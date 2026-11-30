---
issue: #743
plan_base_commit: 9f1d202b
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
---

# Plan - Issue #743

## Objective
`documentation/INDEX.md` is appended to at a single anchor (the end of the row block) by three
producers — `carry-staged-artifacts.ts`, `companion-file-sync.ts`, and (via the staged-manifest
path) `promote-review-artifact.ts` — all funneling through one shared primitive,
`appendIndexRowIfAbsent` (`scripts/lib/check-common.ts:121`). Every concurrent campaign PR that
carries an INDEX row therefore appends at the same line, guaranteeing a conflict whenever two
such PRs overlap. Change `appendIndexRowIfAbsent` to insert each row in path-sorted position
instead of at the end, so concurrent rows land at different offsets and merge cleanly in the
common case.

## Decision Record (Hard Choice Protocol)

**Context**: three candidate fixes were proposed in the issue — sorted insert, per-folder
indexes, generate-from-frontmatter. Fresh orchestrator evidence (queue.json notes, issue #743)
adds a discriminating data point beyond the issue body: the #778 collision was
`reviews/review-discovery-worktree-removal-guard-...` (main) against
`reviews/review-discovery-findings-ledger-...` (branch) — both rows already live under the same
folder.

**Verification performed** (this plan, not assumed from the orchestrator's framing):

1. Read `scripts/lib/check-common.ts:97-125` — `appendIndexRowIfAbsent` and
   `parseIndexTableRows` are the single shared primitive behind all three producers
   (`scripts/lib/carry-staged-artifacts.ts:190`, `scripts/lib/companion-file-sync.ts:211,218`,
   and indirectly `scripts/promote-review-artifact.ts` via its staged `index-row.md` fragment,
   which is carried by `carryManifest` → the same `appendPipeTableRowIfAbsent` call). One fix
   site closes all three producers.
2. `scripts/lib/carry-staged-artifacts.ts:181` already carries a comment: *"a future
   sorted-insert change (#743) is a one-line swap at that shared call site, not a rewrite
   here"* — the codebase already anticipated this exact fix landing in `check-common.ts`, not
   in `carry-staged-artifacts.ts` itself. No behavior or line in `carry-staged-artifacts.ts`
   needs to change; `appendPipeTableRowIfAbsent` keeps calling `appendIndexRowIfAbsent`
   unchanged.
3. **Per-folder indexes (candidate 2), tested against the actual #778 collision**: both
   colliding rows (`reviews/review-discovery-worktree-removal-guard-...` and
   `reviews/review-discovery-findings-ledger-...`) live under `reviews/`. A
   `documentation/reviews/INDEX.md` split would put both rows in the same file, at the same
   anchor — the collision reproduces exactly. Per-folder splitting only helps when the
   colliding rows are a plan-row/review-row pair from different folders, which is not what
   happened. **Rejected**: does not fix the observed failure mode, and per
   `doc-governance.md` § Doc-Tree Health Signal the root index (70 rows against a 200-row
   ceiling) is nowhere near the threshold that would otherwise motivate tiering — no
   independent justification for the added file (`V-YAGNI-01`, `V-KISS-01`).
4. **Generate-from-frontmatter (candidate 3)**: rejected as out of scope for this plan.
   `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md` R1′ established
   "declared once, verified two-sidedly" as a binding convention specifically *rejecting*
   generation-in-place for `src/references/`-adjacent tracked artifacts, on grounds that apply
   equally here (a generated file erodes the location⇒editability boundary, and a fully
   generated `INDEX.md` is a bigger surface change for a problem candidate 1 already solves at
   near-zero cost). Adopting candidate 3 would require reopening ADR-007's R1′ ruling — that is
   a Design Track decision, not something this Standard Track plan can quietly contradict.
   Flagged, not routed: the Pareto math does not justify it (candidate 1 is both cheaper and
   sufficient; see Priority calculation below).
5. **Sorted insert (candidate 1), tested against the actual current table**: sampled all 70
   live rows in `documentation/INDEX.md` (`cut -d'|' -f2 documentation/INDEX.md | sort`). Sorted
   by path, the two colliding #778 rows land three positions apart
   (`review-discovery-findings-ledger...` < `review-discovery-main-is-red...` <
   `review-discovery-promote-review-artifact...` < `review-discovery-worktree-removal-guard...`)
   — sorted insert would not have collided on this actual pair.
6. **Clustering risk, quantified rather than assumed away** (per spawn instruction — do not
   just adopt the orchestrator's reading): of the 69 adjacent pairs in the currently-sorted
   70-row table, 29 (42%) share a common path prefix longer than 15 characters (e.g.
   `plan-feat-*`, `review-discovery-*`, `review-fix-*` clusters from batched issue titles). This
   confirms the caution in the spawn prompt — prefix clustering from batch-filed issues is real
   and non-trivial. But it does not erase candidate 1's advantage: a conflict under sorted
   insert requires the *specific two concurrent rows in one wave* to be immediate alphabetic
   neighbors, which is a materially smaller set than "any two rows append at the same line"
   (the append behavior's actual, observed, 100% collision rate — 9+ of 9+ occurrences per the
   queue note). Sorted insert converts a guaranteed collision into a probabilistic one bounded
   by same-wave same-prefix pairing; it does not claim to eliminate conflicts entirely, and
   this plan does not oversell it as such (see Execution Strategy below for the residual-risk
   statement and stop condition).
7. **A structural side effect discovered during verification, not in the issue body — and
   corrected after the orchestrator caught a factual error in this plan's first draft**:
   `documentation/decisions/INDEX.md` (the ADR index) is appended through the *same* shared
   `appendPipeTableRowIfAbsent` call site in `carryManifest` (any `target_path !==
   'ARCHITECTURE.md'` routes through it — `scripts/lib/carry-staged-artifacts.ts:241-244`), so
   this fix also changes ADR-index insertion behavior. ADR filenames are zero-padded to a fixed
   3-digit width (`ls documentation/decisions/ | grep -oE '[0-9]+' | awk '{print length}' |
   sort -u` → `3` only), so path order and numeric order coincide — but the live file is **not**
   in path order: diffing the 28 extracted rows against their sorted form
   (`grep -oE '^\| ADR-[0-9]+-[a-z0-9-]+\.md' documentation/decisions/INDEX.md | sort` vs.
   as-is) shows three rows out of place — ADR-021 sits after ADR-022/023, and ADR-025 sits
   before ADR-024. The original draft of this Decision Record asserted the file was already
   sorted without running that check; it was wrong, and the orchestrator caught it.
   Consequence: this is **not** transparent as first claimed — sorted insert changes observable
   behavior here too, and without a matching one-time resort the *next* carry-step touching
   `decisions/INDEX.md` would reorder those 3 rows into some unrelated PR's diff, reproducing
   the exact displaced-migration failure mode Task 3 exists to prevent for the root index.
   **Fix**: extend Task 3's one-time resort to `documentation/decisions/INDEX.md` as well (now
   in Touch-Paths below). Considered and rejected the alternative of special-casing the shared
   call site to keep append-at-end for this one target: there is no evidence row order in this
   table carries meaning independent of the ADR number already encoded in the filename (unlike,
   say, a changelog, where entry order is the record) — the out-of-order rows read as a
   chronological-append artifact from historical PR merge order, not a deliberate convention.
   Special-casing would also mean the shared primitive is no longer uniform, undermining the
   "one fix site closes all producers" simplicity this plan chose candidate 1 for in the first
   place, and would leave `decisions/INDEX.md` exposed to the same class of collision this issue
   exists to close (rarer, since ADR rows land only via Design Track, but not zero when two
   Design Track PRs are concurrent).

**Choice**: Candidate 1 — sorted insert, implemented once in the shared primitive
`appendIndexRowIfAbsent`.

**Rationale**: cheapest fix (one function, ~15 lines), fixes the actual observed failure mode
(candidate 2 does not), does not require reopening an accepted ADR ruling (candidate 3 does).
Gain 7, Effort 3 (unchanged from the issue's own estimate — confirmed proportionate after
investigation), Priority = 7 × (11 − 3) = 56 ≥ 30 — passes the Pareto gate.

**Confidence**: High on the mechanism (verified against real data, not asserted). Medium on the
residual clustering risk being "small enough in practice" — this is a probabilistic claim that
can only be fully confirmed by observing conflict rates over the next several campaign waves;
the Execution Strategy section below states the fallback if it isn't.

## Touch-Paths
- `scripts/lib/check-common.ts` (`appendIndexRowIfAbsent` — sorted-insert rewrite)
- `scripts/lib/check-common.test.ts` (new coverage: mid-table insertion, start/end insertion,
  full-table resort, idempotency preserved, dedup preserved, no-table fallback preserved)
- `documentation/INDEX.md` (one-time migration: re-sort the existing 70 rows into path order,
  generated by the fixed function itself against the live file — not hand-edited; see Task 3)
- `documentation/decisions/INDEX.md` (one-time migration: re-sort the existing 28 rows into path
  order — same treatment as the root index, generated not hand-edited; see Task 3, amended per
  Decision Record point 7 after the orchestrator caught the file was not already sorted)
- `src/references/doc-governance.md` plus all generated dist trees per
  `scripts/lib/build/targets.ts` (§ INDEX.md Maintenance gains a one-line note that root-index
  *and* decisions-index rows are maintained in path-sorted order, not append/chronological order)

**Explicitly not touched**: `scripts/lib/carry-staged-artifacts.ts` — its
`appendPipeTableRowIfAbsent` call site needs no edit (verified in Decision Record point 2); its
pre-existing forward-reference comment to #743 stays stale-but-harmless rather than being
cleaned up here, specifically to keep this PR's diff surface on that file at zero (see Scope
Amendments interaction note below).

## Scope Amendments
(none at plan time)

**Interaction with in-flight work (per spawn instruction)**: issue #752 is in flight and
modifies `scripts/lib/carry-staged-artifacts.ts`'s `validateEntries()` (adding path-containment
checks) — a different function in a file this plan does not touch. No file-level overlap: this
plan's only script edit is in `scripts/lib/check-common.ts`, a file #752 does not touch. The
orchestrator does not need to sequence these two — they can land in either order or in
parallel. Issue #782 (planners declaring staged artifacts without writing manifests) is a
prompt/contract-discipline issue on the same carry pipeline; this plan declares no staged
artifacts of its own (see Documentation Impact below — the one doc touch is a direct Touch-Path
edit, not a staged/carried artifact), so there is no manifest obligation and no interaction to
absorb.

## Documentation Impact
`src/references/doc-governance.md` (§ INDEX.md Maintenance) gets a one-line addition recording
the new sorted-insert convention, per the issue's own AC ("record it with rationale, since it
changes a convention several agents depend on"). This is blackhole's own campaign
meta-documentation (a `src/references/` source file that builds to `.claude/rules/` and other
platform targets), not a write into a *consumer* repo's `documentation/` tree — it is therefore
not subject to `docs_governance.write_governance`'s kill switch, which scopes only to campaign
writes made *into* a target repo's `documentation/` tree during Handle/Plan/Design routes. No
other companion doc is affected: `documentation/decisions/INDEX.md`'s own governance section in
the same file is untouched (its ordering convention is unaffected, per Decision Record point 7).

## Critical Files
(none — `scripts/lib/check-common.ts` is a shared utility module, not a database client, auth
config, or comparable sensitive touchpoint; it is listed under Touch-Paths, not here, per the
"a file this plan is about to create/modify belongs under Touch-Paths, never here" rule — this
section is reserved for pre-existing *sensitive* files, which this one is not)

## Codebase Conventions
| Concern | Convention | Touchpoint |
|---|---|---|
| Row-shape parsing | `parseIndexTableRows` (`check-common.ts:97`) is the single parser for both `documentation/INDEX.md` and `documentation/decisions/INDEX.md` — reuse it for the sorted-insert rewrite's own row enumeration; do not hand-roll a second `.split('|')` pass (`V-INT-02`) | `scripts/lib/check-common.ts` |
| Dedup-before-insert | `appendIndexRowIfAbsent` already guards duplicate `path` values before touching content — preserve this exact short-circuit (`return { content: indexContent, appended: false }` unchanged) ahead of any sort/splice logic | `scripts/lib/check-common.ts:122` |
| Separator-row detection | `parseIndexTableRows` treats a cell matching `/^:?-+:?$/` as the header separator, not a literal `---` substring match — reuse the same idiom when locating the separator row for splice insertion, so a summary field that happens to contain `---` is never misdetected as the table header | `scripts/lib/check-common.ts:108` |
| Test fixture style | `check-common.test.ts`'s existing `describe('parseIndexTableRows', ...)` block uses inline template-literal fixture tables (`FIXTURE_TABLE`) — match this style for new `appendIndexRowIfAbsent` sort-order tests rather than reading from `documentation/INDEX.md` in the test | `scripts/lib/check-common.test.ts` |

## Execution Strategy & Stop Conditions
- **Migration ordering (real risk, not hypothetical — and the risk that caught this plan's own
  factual error)**: rewriting `appendIndexRowIfAbsent` to always emit a fully sorted row block
  means the *first* call after this PR lands will re-sort every out-of-order existing row in
  one diff (not just insert the new row) — because the function rebuilds the row block from
  `[...existingRows, newRow].sort(...)` every time. This applies to **both** target files: 70
  rows in `documentation/INDEX.md` (currently in append/chronological order throughout) and 28
  rows in `documentation/decisions/INDEX.md` (mostly path-ordered already, but 3 rows out of
  place — ADR-021, ADR-024, ADR-025 — per Decision Record point 7's corrected finding). If that
  first call for either file happens inside another in-flight PR's carry-step rather than
  inside this PR's own migration commit, that PR inherits an unplanned reorder diff. **Stop
  condition**: this plan performs the one-time resort of *both* files itself, in the same PR as
  the code fix (Task 3) — both live index files ship already sorted, so the *next* carry-step
  anywhere in the campaign, against either file, only ever diffs by the single row it adds. If
  review finds the migration commit and the code-fix commit landed in separate PRs, or finds
  only one of the two files resorted (should not happen under this plan's own task order, but
  is the failure mode to watch for), that is a BLOCK finding — halt and re-sequence rather than
  merge them apart.
- **Residual clustering risk (see Decision Record point 6)**: sorted insert is not a
  conflict-elimination guarantee. If conflict-rate observation over the next 5 campaign waves
  with 2+ concurrent INDEX-touching PRs shows collisions still occurring at a rate
  materially above the 42%-adjacent-prefix baseline computed in this plan (i.e., roughly one
  in three prefix-clustered waves), file a follow-up discovery issue re-opening candidate 2
  (per-folder split by prefix cluster, not by plan/review) rather than silently accepting a
  recurrence of the original bug. Do not re-litigate this in the current PR — this is a
  forward-looking observation trigger, not a blocking condition on this plan's own merge.
- **doc-health invariants unaffected**: `V-DOCHEALTH-01`/`V-DOCHEALTH-02`
  (`scripts/checks/doc-health.check.ts`) compare row *sets* against the file tree, never row
  *order* — confirmed by reading `findDanglingIndexRows`/`findOrphanDocs`, both of which
  `.map`/`.some` over `parseRootIndexRows(...)` with no positional assumption. If a future
  edit to those checks introduces an order dependency, that is out of scope for this plan and
  must not be silently absorbed.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run `bun test scripts/lib/check-common.test.ts
  scripts/verify.doc-health.test.ts` to confirm all existing tests pass before any edit. —
  **AC**: baseline suite run, pass/fail counts quoted in the completion evidence.
- [ ] **Write failing tests for sorted insertion** (`scripts/lib/check-common.test.ts`, new
  `describe('appendIndexRowIfAbsent — sorted insert', ...)` block): (a) insert into an empty
  table lands the single row correctly (regression guard for the existing 0-row case); (b)
  insert a row whose path sorts *before* an existing row lands it first, not appended after;
  (c) insert a row whose path sorts *between* two existing rows lands it in the middle,
  leaving both neighbors' lines otherwise byte-identical; (d) insert a row whose path sorts
  *after* all existing rows lands it last (parity with old append behavior for the common
  case); (e) idempotency: re-running the same insert on its own output is a no-op
  (`appended: false`, byte-identical content) — reuses the existing dedup guard, must still
  pass; (f) a 4-row full-resort case proves the *entire* block is rebuilt in sorted order, not
  just the new row's local neighbors; (g) the existing "no parseable table" fallback path
  (content with no separator line) still appends at the end rather than throwing. — **AC**: all
  seven new tests exist and fail (or are inapplicable-until-implemented) against the current
  append-only implementation before Task 2 lands; each failure reason matches its assertion,
  not an unrelated error.
- [ ] **Implement sorted insert** in `appendIndexRowIfAbsent`
  (`scripts/lib/check-common.ts:121`): keep the existing dedup short-circuit unchanged; on a
  genuine new row, parse the current row block via the same separator-detection idiom
  `parseIndexTableRows` already uses (`/^:?-+:?$/` on the first cell, not a `---` substring
  match — see Codebase Conventions), splice the *entire* contiguous row-line block
  (from immediately after the separator to the last consecutive `|`-prefixed line) with
  `[...existingRows, newRow].sort((a, b) => a.path.localeCompare(b.path))` rendered back to
  pipe-table lines; preserve the existing no-table fallback (append-at-end) for content with no
  detectable separator. — **AC**: all seven tests from the prior task pass; no existing test in
  `scripts/lib/check-common.test.ts` or `scripts/verify.doc-health.test.ts` regresses.
- [ ] **One-time migration of both live index files**: using the now-fixed
  `appendIndexRowIfAbsent` (or the sort step it performs), re-sort (a) the existing 70 rows in
  `documentation/INDEX.md` and (b) the existing 28 rows in `documentation/decisions/INDEX.md`
  into path order, and commit both results in this same PR — do not hand-edit either file's row
  order, generate both from the fixed function so the committed files are provably what the
  function itself would produce. Per Decision Record point 7, `decisions/INDEX.md` is **not**
  already sorted (3 rows out of place: ADR-021, ADR-024, ADR-025) and is in scope for this
  migration, correcting the plan's original (wrong) assumption that it needed no resort. —
  **AC**: `bun run scripts/checks/doc-health.check.ts`-equivalent invariants (`V-DOCHEALTH-01`,
  `V-DOCHEALTH-02`) and `scripts/checks/adr-status.check.ts`'s checks still pass after both
  resorts (same row *sets*, different order); `git diff --stat documentation/INDEX.md
  documentation/decisions/INDEX.md` shows only line-order changes in each file, zero
  content/row-count changes (`grep -c '^|' <file>` before and after are equal for both files).
- [ ] **Document the convention** in `src/references/doc-governance.md` § INDEX.md Maintenance:
  add one line stating both `documentation/INDEX.md` and `documentation/decisions/INDEX.md`
  rows are inserted in path-sorted order (not append/chronological) via the shared
  `appendIndexRowIfAbsent` primitive, citing this issue. Since ADR filenames are zero-padded to
  a fixed 3-digit width, path order and ADR-sequence order coincide for the decisions index — no
  separate ordering rule needed for that file. Rebuild generated dist trees (`bun run build`) per
  `scripts/lib/build/targets.ts`. — **AC**: `.claude/rules/doc-governance.md` (and other
  generated targets) reflect the new line after `bun run build`; `git diff` shows no
  hand-edited generated-tree drift.
- [ ] **Verify Integrity**: `bun test` (full suite) and the project's lint/typecheck commands
  green; `bun run verify` green (confirms `V-DOCHEALTH-01/02`, build-tree parity, and no
  unrelated regression). — **AC**: full suite green, lint clean, `bun run verify` green, all
  three quoted in the completion evidence.

## Sprint Contract
Definition of done for every task above is its own stated `AC` line. No task in this plan falls
back to the blanket "all tests and linters pass" default — every task carries a narrower,
machine-verifiable condition.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS — no DB/API schema in scope |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS — no `## Critical Files` entries to Glob |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS — no advisory findings |
| `ac_sweep_scope` | PASS — no advisory findings |
| `touch_paths_ssot_gap` | PASS — no advisory findings |
