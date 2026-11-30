---
issue: #779
plan_base_commit: a5a7d6f8
track: standard
task_type: docs
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
rulings_checked_at: 5
ruling_conflicts: []
resume_context: design_approved
---

# Plan - Issue #779

## Objective

Execute ADR-038's Decision (staged, not yet committed, at
`.blackhole/staged/779/ADR-038-v-doc-06-boundary-ruling.md`): (1) state `V-DOC-06`'s three
settled boundary rulings in `src/references/blackhole-vcodes.md`'s table row and
`src/agents/reviewer.md` §26's enforcement bullets; (2) mechanically re-triage all 26 live
`V-DOC-06` findings deferred to issue #779 per `.blackhole/plans/issue-779-design.md`'s Appendix —
3 reclassified as not-a-violation (F-00343, F-00344, F-00354), 23 remediated by stripping only
the archaeology token at each cited site while preserving every load-bearing rationale verbatim.
The Design Track's three per-question `resume_context: design_approved` re-route already
happened at the orchestrator level (ADR-038 + its `documentation/decisions/INDEX.md` row are
staged per `.blackhole/staged/779/manifest.json` — **do not restage them, do not re-decide the
three boundary questions**, they are settled). This plan is the follow-on Standard Track
implementation plan for the mechanical work the approved design authorizes.

**Re-verification performed at plan time (issue #779's own recurring theme: don't trust stale
citations)**: every one of the 26 findings' cited `file:line` locations was re-grepped against
the live tree this session (base commit `a5a7d6f8`). Real drift was found at more than half the
sites — multiple PRs merged after the design note and several ledger rows were written. Two
corrections worth flagging explicitly before Task Breakdown:

1. **F-00383's cited file in the design note's Appendix is wrong.** The design note's Appendix
   row for F-00383 lists `templates/hooks/pretooluse/utils/worktree-removal-guard.js:206,:271` —
   those are actually F-00347's sites. F-00383's own ledger record (authoritative) says
   `file: scripts/hooks-validate-bash.test.ts, line: 1089` with the summary quoting
   `// #777: --force bypasses git's own native dirty-tree refusal...` and citing companion
   docstring sites at `worktree-removal-guard.js:15` and `:296`. Task 9 below uses the ledger's
   file, not the design note's.
2. **General drift**: `F-00271`'s cited line 403 no longer contains any archaeology comment (the
   file's 11 issue-numbered blocks the finding's own note says to normalize now sit at different
   lines); `doc-health.check.ts`'s F-00273 site drifted `94→87`; `companion-file-sync.ts`'s
   drifted `185→190`; `promote-review-artifact.ts` drifted `117→118`; `worktree-removal-guard.js`'s
   two `#761` sites (F-00347) drifted `206,271→358,460`; its two `#777` sites (F-00383) drifted
   `15,296→15,416` (one of the two didn't move); `facts.ts`'s F-00378 site drifted `33→49` (line 33
   in the current file is now an unrelated `issue #719` citation — do not touch it); several
   `carry-staged-artifacts.ts`/`.test.ts` sites drifted by single-digit line counts. **No task
   below trusts a cited line number as ground truth** — every task's first step is a fresh grep
   for the archaeology token's distinctive text, and its AC requires confirming the strip landed
   on the correct site.

**Split assessment (`needs_split`): not needed.** 26 findings across ~29 physical file targets
looks large by file count, but every single edit is a 1-2-line mechanical token removal with zero
logic change, zero schema change, and zero cross-file coupling — the risk profile is uniform and
minimal across every site, so splitting into multiple PRs would multiply review overhead (separate
PR descriptions, separate CI runs, separate merge-gate passes) without reducing per-site risk.
One reviewer can verify the whole diff systematically against this plan's Task Breakdown and the
design note's Appendix table in a single pass. Sized **`size:m`**: total changed lines are small
(low double digits) despite the file count, and Pareto gate: Gain 7 (closes 15+ PRs' worth of
recurring reviewer friction, clears 26 ledger findings, settles a rule 12+ PRs independently
converged on) × (11 − Effort 4) = 49 ≥ 30 — passes.

## Touch-Paths

**SSOT rule files** (source; plus all generated dist trees per `scripts/lib/build/targets.ts`):
- `src/references/blackhole-vcodes.md`
- `src/agents/reviewer.md`

**Staged-artifact carry targets** (already rendered by the prior Design Track planner run at
`.blackhole/staged/779/`; copied into the PR by implementer's standing Carry Staged Artifacts
step, ADR-021 D2 — not authored fresh by this plan):
- `documentation/decisions/ADR-038-v-doc-06-boundary-ruling.md`
- `documentation/decisions/INDEX.md`

**V-DOC-06 remediation targets** (23 REMEDIATE findings, grouped by Task below):
- `scripts/hooks-validate-file.test.ts`
- `scripts/lib/check-common.ts`
- `scripts/lib/check-common.test.ts`
- `scripts/checks/doc-health.check.ts`
- `scripts/lib/companion-file-sync.ts`
- `scripts/checks/config-registration.check.ts`
- `scripts/decision-log-append.ts`
- `scripts/decision-log-append.test.ts`
- `scripts/lib/promote-review-artifact.ts`
- `.github/workflows/verify.yml`
- `scripts/lib/carry-staged-artifacts.ts`
- `scripts/carry-staged-artifacts.ts`
- `scripts/lib/carry-staged-artifacts.test.ts`
- `scripts/carry-staged-artifacts.test.ts`
- `scripts/checks/ledger-schema.check.ts`
- `scripts/migrate-ledger-schema.ts`
- `scripts/migrate-ledger-schema.test.ts`
- `scripts/verify.ledger-schema.test.ts`
- `scripts/review-aggregate.ts`
- `scripts/design-aggregate.ts`
- `templates/hooks/pretooluse/utils/worktree-removal-guard.js`
- `scripts/hooks-validate-bash.test.ts`
- `scripts/lib/test-fixtures.ts`
- `scripts/lib/test-fixtures.test.ts`
- `scripts/checks/adr-watch.check.ts`
- `scripts/verify.adr-watch.test.ts`
- `scripts/lib/build/facts.ts`

**RECLASSIFY findings (F-00343, F-00344, F-00354): no file edit.** Their files
(`scripts/lib/carry-staged-artifacts.test.ts`, `scripts/carry-staged-artifacts.test.ts`,
`scripts/review-aggregate.test.ts`) appear above or below only where a *different*, in-scope
REMEDIATE finding also touches them; `scripts/review-aggregate.test.ts` is **not** a Touch-Path —
F-00354 is its only finding in this file and it is RECLASSIFY-only.

**Never touched by this plan**: `findings-ledger.json`, `queue.json` (single-writer invariant —
the orchestrator applies the resolved/reclassified ID list from Task 12's return, not this PR).

## [docs_governance.enabled] Documentation Impact

No new `documentation/` file is authored by this plan. The two SSOT rule files
(`src/references/blackhole-vcodes.md`, `src/agents/reviewer.md`) are `src/` build sources, not
`documentation/` companion docs. ADR-038's body and its `documentation/decisions/INDEX.md` row
are already staged by the prior Design Track planner run
(`.blackhole/staged/779/manifest.json`) — the implementer's standing Carry Staged Artifacts step
(ADR-021 D2) copies them into the PR; this plan does not re-render or re-stage them
(search-before-write is moot — they already exist as staged artifacts, not net-new authorship).

## Critical Files

None — no database client, auth config, or other CRITICAL pre-existing touchpoint is modified.
Every file in Touch-Paths is either a rule-definition file or a comment-only edit site.

## Codebase Conventions

This plan introduces no new code pattern — it is a documentation-rule clarification plus a
mechanical cleanup pass. The convention to follow at every REMEDIATE site:

| Convention | Detail |
|---|---|
| Token boundary | Strip only the archaeology token — a leading `// Issue #N —`/`// #N:` clause, or an inline `(issue #N)`/`(#N)` parenthetical — never the sentence containing it (ADR-038 Decision item 2). |
| Load-bearing preservation | When a finding's ledger `summary` field states a site is load-bearing (F-00283, F-00287, F-00341, F-00347, F-00359, F-00375 all say this explicitly), the surrounding rationale is untouched — verify with `git diff` after each edit that only the token substring changed. |
| No re-derivation of the ruling | Do not re-litigate Q1/Q2/Q3 — ADR-038's Decision (staged, `.blackhole/staged/779/ADR-038-v-doc-06-boundary-ruling.md`) is the source of truth for wording; this plan's Task 1 quotes it directly rather than paraphrasing. |
| No file-wide normalization beyond what a finding's own note authorizes | Several touched files carry *other*, unrelated issue-number citations that are not part of any of the 26 findings (e.g. `facts.ts` has ~20 more, `test-fixtures.ts` has several more, `worktree-removal-guard.js` splits between two separate findings). Touch only the token(s) the owning finding names, except where the finding's own text explicitly authorizes a wider in-pass strip (F-00271's 11-block file normalization, F-00359's paired pre-existing `(issue #760)` citation) — see Tasks 8 and 5. |

## Task Breakdown

- [ ] **Task 1 — State the three ADR-038 rulings in the SSOT rule files.** Edit
  `src/references/blackhole-vcodes.md`'s `V-DOC-06` row (line 69 as of base commit — re-grep for
  `| V-DOC-06 |` before editing, in case another PR landed first) to state all three rulings from
  ADR-038's Decision section verbatim: (1) the function-name exemption extends identically to a
  `describe()`/test-suite-title string, bounded to that surface, not an open-ended "identifying
  label"; (2) an issue/PR-number tag in any comment (module header, inline, JSDoc, test-file
  comment) is always severable archaeology — finding fires, remediation strips only the tag,
  never the rationale; (3) V-DOC-06 applies to source-code comments only, markdown/doc prose is
  categorically out of scope. Then edit `src/agents/reviewer.md` §26 (Comment Discipline Audit,
  line 645 as of base commit)'s "Incident-archaeology check" and "Non-goal, stated explicitly"
  bullets to state the same three rulings explicitly, replacing the current single-sentence
  function-name-only exemption. Run `bun run build` to regenerate the dist trees (`.claude/`,
  `.cursor/`, `skills/`, `codex-*`, `.agents/build/`, `plugins/*/`) per
  `scripts/lib/build/targets.ts`.
  — **AC**: `src/references/blackhole-vcodes.md`'s `V-DOC-06` row text contains all three of
  `describe()`, `severable`, and `source-code comments only`; `src/agents/reviewer.md` §26's
  Incident-archaeology bullet contains `describe()`/test-suite-title` and states the tag-strip
  instruction explicitly; `bun run build` exits 0 with no diff-breaking errors in the regenerated
  dist trees.

- [ ] **Task 2 — Confirm the 3 RECLASSIFY findings and record them for orchestrator disposition.**
  No file edit. Grep-confirm each is still a literal `describe()`/test-name citation, unchanged
  since the ledger row was written: `grep -n "issue #760" scripts/lib/carry-staged-artifacts.test.ts`
  (F-00343, expect a `describe(...)` line — currently drifted to line 286, not the ledger's cited
  272), `grep -n "issue #760" scripts/carry-staged-artifacts.test.ts` (F-00344, `describe(...)` at
  line 135, matches ledger), `grep -n "issue_ref / pr_ref stamping" scripts/review-aggregate.test.ts`
  (F-00354, `describe(...)` at line 167, matches ledger).
  — **AC**: all three greps return exactly one match each, and each match is a `describe(` call
  (not a `test(` body or a plain comment) citing an issue number — confirms Q1-A's exemption
  applies; Task 12 includes these 3 IDs in the reclassify list with reason
  `"ADR-038 Q1-A: describe()/test-suite-title citing an issue number is exempt"`.

- [ ] **Task 3 — Remediate the `check-common`/`doc-health`/`companion-file-sync`/
  `config-registration` cluster (F-00273, F-00277, F-00375).** In `scripts/lib/check-common.ts`,
  strip the `Issue #728` tag from the comment currently at line 112 (F-00273) and the `issue #743`
  tag from the comment currently at line 133-134 — wait, re-grep first: F-00375's cited site is
  `check-common.ts:123`, currently matching `// Issue #743 (V-INT-02) — sorted insert per issue
  #743` at line ~133-134; confirm via `grep -n "issue #743" scripts/lib/check-common.ts` before
  editing, strip only the `(issue #743)`/`issue #743` tokens, keep the byte-order-vs-localeCompare
  rationale untouched. In `scripts/lib/check-common.test.ts`, strip the `issue #743` token at the
  describe-block comment near line 89 (F-00375's second site — confirm via
  `grep -n "issue #743" scripts/lib/check-common.test.ts`; this is a comment *near* a `describe`
  block, not the `describe()` title string itself, so Q1-A's exemption does not apply — it is
  REMEDIATE, not RECLASSIFY). In `scripts/checks/doc-health.check.ts`, strip the `Issue #728` tag
  from the comment currently at line 87 (drifted from the finding's cited 94 — re-grep
  `grep -n "issue #728" scripts/checks/doc-health.check.ts` first). In
  `scripts/lib/companion-file-sync.ts`, strip the `Issue #728` tag from the comment currently at
  line 190 (drifted from the finding's cited 185 — re-grep first). In
  `scripts/checks/config-registration.check.ts`, strip the `issue #707` tag from the comment at
  line 10 (no drift — confirmed current).
  — **AC**: `grep -c "issue #728\|Issue #728" scripts/lib/check-common.ts` unchanged at the
  untouched sites (lines 8, 22, 64, 88, 119 keep their own unrelated citations — only line 112's
  is stripped) and zero at the specific stripped line; same zero-after-strip check for
  `doc-health.check.ts` line 87, `companion-file-sync.ts` line 190; `grep -c "issue #743"
  scripts/lib/check-common.ts` and `scripts/lib/check-common.test.ts` each drop by exactly one at
  the cited sites; `grep -c "issue #707" scripts/checks/config-registration.check.ts` is 0 after
  the edit; `git diff` for each file shows only the tag substring removed, no other line changed.

- [ ] **Task 4 — Remediate the independent single-site findings (F-00283, F-00284, F-00287,
  F-00289).** In `scripts/decision-log-append.ts`, strip the `(issue #717` tag from the comment at
  line 67 (re-grep `grep -n "issue #717" scripts/decision-log-append.ts` first — lines 6 and 43
  also cite #717 but are **not** part of F-00283's scope, do not touch them), keep the "only a key
  already committed to the log on a prior run is a duplicate" rationale. In
  `scripts/decision-log-append.test.ts`, strip the `issue #717` token from the comment at line 51
  (re-grep first; the file's other #717 citations at lines 4, 7 are module-header/AC-reference
  citations not part of F-00284, do not touch them). In `scripts/lib/promote-review-artifact.ts`,
  strip the `(issue #737)` tag from the comment currently at line 118 (drifted from the finding's
  cited 117 — re-grep first), keep the "stay visible for disclosure but never count toward the
  verdict" rationale. In `.github/workflows/verify.yml`, strip the `(issue #747)` tag from the
  comment at line 39 (no drift, confirmed current).
  — **AC**: each of the four files' cited comment loses only its issue-number tag; `git diff`
  confirms the surrounding rationale sentence is byte-identical; the other, out-of-scope
  citations in `decision-log-append.ts`/`.test.ts` (lines 6, 43, 4, 7) are unchanged in the diff.

- [ ] **Task 5 — Remediate the `carry-staged-artifacts` cluster (F-00285, F-00341, F-00342,
  F-00359).** Four files. In `scripts/lib/carry-staged-artifacts.ts`: strip the `Issue #715` tag
  at the module header (currently line 8, drifted from the finding's cited 7); strip the
  `issue #557` tag at the line currently ~150-151 (drifted from 148); strip the `#743` tag at the
  line currently ~184 (drifted from 181); strip the `issue #752` tag from the JSDoc at line 236
  (F-00359, drifted from the finding's cited 233); **also strip the file's pre-existing, untouched
  `issue #760` tag at line 244** in the same pass — per F-00359's own note, this coherence pairing
  avoids leaving the file inconsistent (do NOT touch the further-drifted, out-of-scope `issue
  #784` tags at lines ~282/~306 — those are newer than any of the 26 findings and out of scope).
  In `scripts/carry-staged-artifacts.ts`: strip the `Issue #715` tag at the module header (line 4,
  no drift); strip the `issue #715` tag from the "line-99 test's precedent" parenthetical at line
  64 (F-00342, drifted from the finding's cited 60), keep the exit-code invariant rationale. In
  `scripts/lib/carry-staged-artifacts.test.ts`: strip the `Issue #715` tag at the module header
  (line 19, no drift) — do not touch the `describe()` title at line 286 (F-00343, RECLASSIFY, no
  edit). In `scripts/carry-staged-artifacts.test.ts`: strip the `Issue #715` tag at the module
  header (line 6, no drift) — do not touch the `describe()` title at line 135 (F-00344, RECLASSIFY,
  no edit).
  — **AC**: `grep -n "issue #715\|Issue #715"` across all four files returns zero matches at
  module headers after the edit (module-header tags stripped) while every `describe(...)` title
  citing an issue number is untouched (F-00343/F-00344 lines unchanged, confirmed by diffing
  against Task 2's pre-edit grep output); `scripts/lib/carry-staged-artifacts.ts` has both
  `issue #752` and `issue #760` tags stripped in the same commit/diff hunk pass, and its `issue
  #784` tags (lines ~282/~306) are present and unchanged in `git diff` (proves no scope creep).

- [ ] **Task 6 — Remediate the ledger-schema/migrate/review-aggregate cluster (F-00349, F-00350,
  F-00351, F-00353, F-00352).** Strip `issue #754` tags at:
  `scripts/checks/ledger-schema.check.ts` line 6 (drifted from cited 5; leave the file's separate
  `issue #815`/ADR-036 citations at lines 8, 51 untouched — out of scope);
  `scripts/migrate-ledger-schema.ts` line 7 (no drift); `scripts/migrate-ledger-schema.test.ts`
  line 7 (no drift); `scripts/verify.ledger-schema.test.ts` line 7 (no drift; leave its separate
  `issue #815` citation at line 48 untouched); `scripts/review-aggregate.ts` line 93 (F-00352, no
  drift — this is the "dedup-key rationale this stamping order preserves" comment; leave the
  file's other, unrelated `issue #439` citations at lines 24, 198, 284 untouched — out of scope).
  — **AC**: `grep -c "issue #754"` drops by exactly one at each of the five cited sites;
  `grep -c "issue #815"` in `ledger-schema.check.ts` and `verify.ledger-schema.test.ts` is
  unchanged (proves the out-of-scope #815 citations were not touched); `grep -c "issue #439"` in
  `review-aggregate.ts` is unchanged.

- [ ] **Task 7 — Remediate `scripts/design-aggregate.ts` (F-00361).** Strip the `issue #775` tag
  at line 26 (JSDoc, no drift) and the `issue #775` tag at line 313 (no drift) — both sites this
  finding's own note names, no file-wide normalization needed since the design note confirms
  "file had zero prior citations, no V-INT-01 tension."
  — **AC**: `grep -c "issue #775" scripts/design-aggregate.ts` is 0 after the edit; `git diff`
  touches only those two lines' tag substrings; the JSDoc's surrounding explanation of
  `has_amendment` and the "Design Decision 1" prose remain intact.

- [ ] **Task 8 — Remediate `scripts/hooks-validate-file.test.ts` (F-00271, 11-block
  normalization).** F-00271's own ledger note says the coherent fix normalizes all 11
  issue-numbered comment blocks in this file (originally citing `#447, #507 x3, #510 x6, #620,
  #512`-shaped blocks; the finding's cited line 403 no longer contains any of them — re-grep
  fresh with `grep -n "^\s*//.*#[0-9]" scripts/hooks-validate-file.test.ts` to enumerate the
  current 11 (or however many now exist) comment-body blocks — **not** the `test(...)`/`describe(
  ...)` name citations, which stay exempt under Q1-A). Strip the issue-number tag from each
  enumerated comment-body block, preserving every load-bearing explanation. Do not touch any
  `test('#NNN: ...')` name string in this file — those are already correctly exempt.
  — **AC**: the grep-enumerated comment-body block count from before the edit equals the number
  of tag-strip edits applied (1:1, no block skipped, no test-name touched); a follow-up
  `grep -n "^\s*//.*#[0-9]" scripts/hooks-validate-file.test.ts` after the edit returns zero
  matches; every `test('#NNN...` name in the file is unchanged in `git diff`.

- [ ] **Task 9 — Remediate the `worktree-removal-guard.js`/`hooks-validate-bash.test.ts` cluster
  (F-00347, F-00368, F-00383) — uses the ledger's file for F-00383, not the design note's
  (mismatched) citation.** In `templates/hooks/pretooluse/utils/worktree-removal-guard.js`: strip
  the `#761` tag from the two comments currently at lines 358 and 460 (F-00347, drifted from the
  finding's cited 206/271) — leave the two `issue #777` tags at lines 15 and 416 untouched (those
  belong to F-00383's sites, not F-00347's). In `scripts/hooks-validate-bash.test.ts`: for
  F-00347's additional site, strip the `#761` change-history block currently at lines 962-968
  (drifted from the finding's cited 960-965 — re-grep `grep -n "#761: a detached HEAD" scripts/
  hooks-validate-bash.test.ts` first), preserving the reachability-rung explanation that follows.
  For F-00383 (ledger-authoritative file/line: `scripts/hooks-validate-bash.test.ts:1089`, not the
  design note's worktree-removal-guard.js citation), strip the `#777` change-history block
  currently at lines 1090-1092 (re-grep `grep -n "#777: --force bypasses" scripts/
  hooks-validate-bash.test.ts` first), preserving the checkDirtyWorktree explanation that follows.
  For F-00383's companion docstring sites in `worktree-removal-guard.js`, strip the `issue #777`
  tags at lines 15 and 416 (re-grep first — these are the two sites, not the `:296` the ledger
  summary quotes, which has itself drifted to `:416`). For F-00368 (ledger file
  `scripts/hooks-validate-bash.test.ts`, cited line 1260 — this file has 56 total issue-number
  citations, so a plain content grep is ambiguous; use
  `git log --oneline --grep="786\|#774" -- scripts/hooks-validate-bash.test.ts` or
  `git show <PR#786-merge-commit> -- scripts/hooks-validate-bash.test.ts` to isolate the specific
  block comment that PR #786 added, per the finding's summary: an issue number in the comment body
  plus "previously this only checked Y"-shaped change-history prose), strip only that block's
  archaeology tag and change-history clause, keeping any invariant explanation. Do not touch any
  `test('...#NNN...')` name in either file (already exempt).
  — **AC**: `grep -c "#761" templates/hooks/pretooluse/utils/worktree-removal-guard.js` drops by
  exactly 1 (from 2 to 1... re-verify actual pre-edit count via grep, since other `#761` mentions
  may exist) at the F-00347 sites only, `issue #777` count in the same file is unchanged;
  `grep -c "#761\|#777"` at the two `hooks-validate-bash.test.ts` block-comment sites drops by
  exactly one each; the PR that introduced F-00368's comment is identified via `git log`/`git
  show` before editing (cite the commit SHA in the task's completion evidence) and only that
  comment's archaeology content is stripped; every `test(`/`describe(` name citation in both
  files is unchanged in `git diff`.

- [ ] **Task 10 — Remediate `scripts/lib/test-fixtures.ts`/`.test.ts` (F-00373).** In
  `scripts/lib/test-fixtures.ts`, strip the `#756/#747` tag from the `runGit` JSDoc comment
  currently at line 138 (drifted from the finding's cited 133) — leave every other citation in
  this file (`#447` line 22, `#604` line 100, `#620` line 102, `#729` line 103, `#507` line 182,
  `#510`/`F-00088` lines 189/250, `#532` line 214, `#516` line 218) untouched, out of scope. In
  `scripts/lib/test-fixtures.test.ts`, strip the `#756/#747` tag from the plain `//` comments at
  lines 60 and 79 (no drift) — do **not** touch the `describe('...(#756/#747)')` title at line 90;
  that is the same-PR, not-separately-ledgered occurrence the design note calls out as already
  correctly exempt under Q1-A, no edit needed there.
  — **AC**: `grep -c "#756/#747" scripts/lib/test-fixtures.ts` and `.test.ts` drop by exactly one
  (`.ts`) and two (`.test.ts`, lines 60+79) respectively, while the `describe(` line at
  `test-fixtures.test.ts:90` is unchanged in `git diff`; every other, out-of-scope citation listed
  above in `test-fixtures.ts` is unchanged.

- [ ] **Task 11 — Remediate the `adr-watch.check.ts`/`verify.adr-watch.test.ts`/`facts.ts`
  cluster (F-00378).** Strip the `Issue #710` tag at `scripts/checks/adr-watch.check.ts` line 7
  (no drift) and at `scripts/verify.adr-watch.test.ts` line 8 (no drift, note: this file lives at
  `scripts/verify.adr-watch.test.ts`, not under `scripts/checks/`). In `scripts/lib/build/facts.ts`,
  strip the `issue #710` tag at the comment currently at line 49 (drifted from the finding's cited
  33 — line 33 in the current file is now a *different*, out-of-scope `issue #719` citation; do
  not touch it). Do not touch any of `facts.ts`'s ~20 other issue-number citations (lines 12, 22,
  33, 44, 73, 80, 87, 91, 125, 131, 134, 137, 141-145, 157-162, 179-180, 199, 204, 210, 225, 248) —
  none are part of any of the 26 findings.
  — **AC**: `grep -c "issue #710\|Issue #710"` drops by exactly one at each of the three cited
  sites; `grep -c "issue #719"` in `facts.ts` is unchanged (proves line 33 was not touched); a
  `git diff --stat` on `scripts/lib/build/facts.ts` shows exactly one changed line.

- [ ] **Task 12 — Compile and return the resolved/reclassified finding-ID list; run full
  verification; no ledger writes.** Do not write to `.blackhole/findings-ledger.json` or
  `.blackhole/queue.json` (single-writer invariant, `blackhole-state.md` § Single-writer
  invariant) — the orchestrator applies these mutations from the implementer's returned JSON
  after this PR merges. Run the project's full test suite and typecheck/lint (per
  `resource-frugal-testing.md` gates); run `bun run build` once more to confirm dist trees are
  current after all 12 tasks' edits. Produce a per-file `git diff` review pass confirming, for
  every REMEDIATE file, that only the named archaeology token(s) changed and no rationale text
  was altered (spot-check: diff the full changed-lines count against the number of strips
  performed — they should match 1:1 except Task 8's 11-block file and Task 5's paired-citation
  file, which are explicitly multi-strip).
  — **AC**: `bun test` and lint/typecheck all green, quoted in completion evidence; `bun run
  build` exits 0; the returned JSON lists exactly 26 finding IDs total: 3 under `resolved`
  (reason: `"ADR-038 Q1-A: describe()/test-suite-title citing an issue number is exempt"`) —
  F-00343, F-00344, F-00354 — and 23 under `remediated` (reason: `"ADR-038 Q2: archaeology tag
  stripped, load-bearing rationale preserved"`) — F-00271, F-00273, F-00277, F-00283, F-00284,
  F-00285, F-00287, F-00289, F-00341, F-00342, F-00347, F-00349, F-00350, F-00351, F-00352,
  F-00353, F-00359, F-00361, F-00368, F-00373, F-00375, F-00378, F-00383; F-00274 and F-00362
  (V-DOC-05, also deferred to #779 but out of ADR-038's scope) are explicitly **not** included in
  either list and remain `status: deferred` — call this out in the returned JSON's `notes` field
  so the orchestrator does not assume this PR closes them.

## Execution Strategy & Stop Conditions

- If a cited archaeology token cannot be located via grep in its named file (drift beyond what
  this plan's own re-verification already found, or the token was already removed by an
  intervening PR merged after this plan was written), **STOP editing that file and mark the
  finding `needs_reverify` in the Task 12 return** rather than guessing at a different line or a
  different token — do not proceed to the next task until the specific site is confirmed.
- If `git diff` for any REMEDIATE file shows a changed character outside the named archaeology
  token substring (i.e. any part of the surrounding rationale sentence differs), **HALT
  immediately, `git checkout -- <file>` to revert that file's edit, and redo the strip with a
  narrower substring match** before continuing to the next task.
- If a file listed in Touch-Paths has more archaeology-shaped citations than the owning finding(s)
  name (confirmed present in `facts.ts`, `test-fixtures.ts`, `worktree-removal-guard.js`,
  `hooks-validate-bash.test.ts`, `check-common.ts`, `decision-log-append.ts`/`.test.ts`,
  `ledger-schema.check.ts`, `verify.ledger-schema.test.ts`, `review-aggregate.ts` — all confirmed
  above), **ABORT any full-file normalization** and touch only the cited token(s), except the two
  places this plan explicitly authorizes a paired strip (Task 8's 11-block file, Task 5's
  `#752`+`#760` pairing) — doing otherwise is a `V-SCOPE-01`/`V-SCOPE-02` violation, not a
  `V-INT-01` improvement.
- If `bun test` fails after any single task's edit, **HALT before starting the next task**,
  `git diff` the most recently edited file(s) to find the regression, and revert that task's
  change rather than continuing to accumulate edits on top of a failing baseline.
- If `bun run build` (Task 1) fails to regenerate a dist tree cleanly, **STOP before Task 2** and
  fix the source-file wording (likely a Markdown/table-syntax error in the edited row) rather than
  proceeding with remediation on top of a broken build.

## Sprint Contract

Each of the 12 tasks above carries its own machine-verifiable **AC** — there is no task in this
plan that falls back to the blanket "all tests and linters pass" default; that phrasing appears
only as Task 12's *additional*, whole-PR-scoped verification on top of the 11 preceding tasks'
own narrower ACs, not as a substitute for them.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS — no database/API schema change in this plan |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS — no `## Critical Files` entries to Glob |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS — Task 11 explicitly avoids bumping any `facts.ts` `§ facts` counter |
