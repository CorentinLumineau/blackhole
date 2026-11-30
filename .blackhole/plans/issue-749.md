---
issue: #749
plan_base_commit: 0a7ec157
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #749

## Objective
Commit the decision-record rows that are currently sitting **uncommitted in the main clone's
working tree** at `documentation/reference/decision-log.md`, verbatim, with no content changes
— a one-off backfill so these already-drafted Hard-Choice/Reuse/Root-Cause records are not
silently lost. This is a pure content-landing chore: no logic changes, no script changes.

**Row-count correction (resolved from the repo, not the issue title)**: the issue title says
"16 stranded rows"; a direct read of the live diff (below) counts **17** new data rows, not 16.
Per full-autonomy guidance, this plan trusts the repo over the title and scopes to the actual
17 rows present — the title's count was off by one, most likely because one more decision
record landed in the working tree after the issue was filed. All ACs below use 17.

**Scope note (binding, from the orchestrator hint)**: `doc-health.json` reports
`decision_log_silent_prs=158`, i.e. the true backlog of un-logged PRs is far larger than these
17 rows. This issue is scoped to exactly the rows already staged uncommitted in the working
tree — confirmed below — not to closing the full backlog.

## Confirmed state (read at plan time, turn 15)
- `git show HEAD:documentation/reference/decision-log.md` (committed) has **4** data rows in
  `## Records` (the `PR #428 / #421` and `PR #430 / #422` rows) and frontmatter
  `last_updated: 2026-07-20`.
- The **working tree** (uncommitted) has **21** data rows and frontmatter
  `last_updated: 2026-09-02` — i.e. exactly **17 new rows** appended (21 − 4).
- `git diff --stat -- documentation/reference/decision-log.md` on the main clone reports
  `1 file changed, 18 insertions(+), 1 deletion(-)`: 1 insertion for the bumped `last_updated`
  line (its old value is the paired deletion) + 17 insertions for the new table rows = 18.
- The new rows already use the schema and `last_updated`-bump convention that
  `scripts/decision-log-append.ts`'s `appendDecisionRecords` (added in #750, issue #717 R-12)
  produces — this plan treats the content as already correct and focuses only on landing it,
  not regenerating it.

## Touch-Paths
- `documentation/reference/decision-log.md`

No other file is in scope. The implementer MUST NOT touch `documentation/INDEX.md` (issue #749
does not add a new doc — `decision-log.md` already has an INDEX row, see below) and MUST NOT
invoke `scripts/decision-log-append.ts` (it would re-derive `last_updated` from "today" and, per
the Discoveries note below, its `(id, kind)` dedup key cannot tell apart the 3 distinct `742 |
approach` rows already present in the pending content — running it risks silently dropping
rows that are supposed to land).

## Documentation Impact
`documentation/INDEX.md:40` already carries the row for `reference/decision-log.md` ("Running
decision log of Hard Choice / Bugfix / Refactoring decision records", `type: reference`,
`status: current`). This change only appends table rows and bumps `last_updated` inside that
already-indexed file — the INDEX row's summary text stays accurate, so **no INDEX.md edit is
needed**. This satisfies the known-defect note in the campaign context (#743: INDEX.md carry-step
edits are rebase-conflict-prone) by construction — this PR never touches INDEX.md.

## Codebase Conventions
| Touchpoint | Convention | Citation |
|---|---|---|
| Records table schema | 5-column `\| PR/Issue \| Kind \| Touch Paths \| Decision \| Why \|`, `Kind` ∈ `root-cause \| approach \| refactor \| improvement \| reuse` | `documentation/reference/decision-log.md:27-28`; enum mirrored in `DecisionRecordRow['kind']`, `scripts/decision-log-append.ts:14` |
| Frontmatter | `type/status/review_trigger/created/last_updated/related` — `last_updated` mirrors the append date | `documentation/reference/decision-log.md:2-8`; `doc-governance.md` § Lifecycle Frontmatter |
| Append-only, orchestrator-only write | "Append-only. Written solely by the orchestrator... No worker writes this file directly" | `documentation/reference/decision-log.md:14` — this issue is an explicit, one-off backfill exception (the content was already produced by the orchestrator's own decision-record process across turns and only failed to reach a commit); the implementer PR body must say so plainly, it must not treat this as a precedent for future direct edits |
| PR/Issue cell format | Rows after PR #428/#421 and #430/#422 use bare issue numbers (`732`, `734`, ...) with no `PR #NNN /` prefix — the pending 17 rows already match this later convention | `documentation/reference/decision-log.md` current rows 732-751 (working tree) |
| Row-count / dedup id parsing | `parseDecisionLogIds` extracts every `\d+` token per PR/Issue cell (`scripts/decision-log-append.ts:41-47`) — Task 3 below reuses this same "count digit tokens" idea by hand, not a rewritten regex, for its verification step | `scripts/decision-log-append.ts:41-47` |

## Execution Strategy & Stop Conditions
- **Diff source is the main clone's working tree, not a ref.** The 17 rows exist only as an
  uncommitted change in `/home/clumineau@e-xpertsolutions.lan/Documents/Git/perso/blackhole`
  (main clone) — they are not reachable from any commit or stash. The worktree the implementer
  creates for issue #749 starts from `origin/main` and will NOT contain this content by default.
  **Stop condition**: if `git -C <main_clone> diff -- documentation/reference/decision-log.md`
  returns empty at implementation time (someone else already committed it, or it was reverted),
  halt immediately and report — do not fabricate the 17 rows from memory or from this plan's
  quoted text; re-derive Touch-Paths/AC from whatever the actual live diff turns out to be. If
  the count of new rows in the live diff is not 17, re-verify with the same method as this
  plan's "Confirmed state" section (committed row count vs. working-tree row count) before
  proceeding, and note the new count in the completion evidence rather than silently using 17.
- **Do not hand-retype the rows.** Extract the pending change as a patch
  (`git -C <main_clone> diff -- documentation/reference/decision-log.md > <tmp>/issue-749.patch`)
  and apply it in the worktree (`git -C <worktree> apply <tmp>/issue-749.patch`) — this
  guarantees byte-for-byte fidelity and sidesteps transcription errors in table cells containing
  backticks, pipes-as-literal-text-inside-code-spans, and em-dashes. **Stop condition**: if
  `git apply --check` reports the patch does not apply cleanly against the worktree's base (e.g.
  the worktree's `origin/main` is ahead of the content's implicit base and touched the same
  lines), stop and report the conflict rather than force-resolving blind — this file is
  append-only by convention (see Codebase Conventions above) so a conflict here signals another
  concurrent writer touched the same table, which needs orchestrator triage, not a guessed merge.
- **No content regeneration.** Do not run `scripts/decision-log-append.ts` against this data —
  see Touch-Paths note above for why (dedup-key discovery). If the row content itself looks
  wrong on read-through (e.g. a `Kind` value outside the 5-value enum, a cell with an unescaped
  bare `|`), stop and report rather than silently "fixing" someone else's decision record — that
  content was authored by the orchestrator's own process across prior turns and is out of this
  chore's authority to rewrite.

## Task Breakdown

- [ ] **Task 1 — Capture and validate the pending diff before touching anything.**
  In the main clone (not the worktree), run
  `git diff --stat -- documentation/reference/decision-log.md` and
  `git diff -- documentation/reference/decision-log.md > <scratch>/issue-749.patch`.
  — **AC**: the stat output reports exactly `1 file changed, 18 insertions(+), 1 deletion(-)`
  and the saved patch file is non-empty and contains exactly 17 lines matching
  `^+\| ` (new table rows) plus exactly 1 line matching `^+last_updated: ` (frontmatter bump).
  If either count differs, stop per the Execution Strategy stop condition above and report the
  actual counts instead of proceeding.

- [ ] **Task 2 — Structural validation of the 17 pending rows (verification-before-commit; this
  chore's TDD-equivalent step, since there is no executable test for a content-only markdown
  append).**
  For every line in the captured patch matching `^+\| `, split on unescaped `|` and confirm
  exactly 5 non-empty cells (PR/Issue, Kind, Touch Paths, Decision, Why), and that the `Kind`
  cell (2nd column) is one of `root-cause`, `approach`, `refactor`, `improvement`, `reuse`
  — the enum at `scripts/decision-log-append.ts:14`.
  — **AC**: a shell one-liner (e.g. `grep -E '^\+\| [0-9]+ \| (root-cause|approach|refactor|improvement|reuse) \|'` against the patch) matches all 17 added row-lines with zero non-matches; the count of matches equals 17 exactly.

- [ ] **Task 3 — Materialize the diff into the issue worktree/branch, unchanged.**
  Create the standard `blackhole/issue-749` branch in worktree `wt-749` per
  `blackhole-protocol.md` § Branch & Worktree Hygiene, then apply the saved patch:
  `git apply --check <scratch>/issue-749.patch` (must succeed) followed by
  `git apply <scratch>/issue-749.patch`.
  — **AC**: `git -C wt-749 diff --stat -- documentation/reference/decision-log.md` reports the
  identical `1 file changed, 18 insertions(+), 1 deletion(-)` captured in Task 1's AC, and
  `git -C wt-749 diff -- documentation/reference/decision-log.md` is byte-identical to the
  patch captured in Task 1 (`diff <(git -C wt-749 diff -- documentation/reference/decision-log.md) <scratch>/issue-749.patch` produces no output).

- [ ] **Task 4 — Commit and open the PR.**
  Stage and commit only `documentation/reference/decision-log.md` with a conventional commit
  message (e.g. `docs(decision-log): land 17 stranded decision-record rows`), push the branch,
  and open a PR whose body contains `Closes #749` and explicitly states this is a one-off
  backfill of already-authored content per the append-only exception noted in Codebase
  Conventions above (V-GIT-01), including a one-line note that the actual row count (17) differs
  from the issue title's stated 16, resolved per this plan's "Row-count correction".
  — **AC**: `git -C wt-749 diff --stat origin/main -- .` (or the PR's own file-list) shows
  exactly one file changed, `documentation/reference/decision-log.md`; the PR description
  contains the literal substring `Closes #749`.

- [ ] **Task 5 — Post-commit row-count verification.**
  After commit, count data rows in the `## Records` table on the new commit and confirm it is
  the pre-commit committed count (4, per this plan's "Confirmed state" section) plus 17 = 21.
  — **AC**: `git -C wt-749 show HEAD:documentation/reference/decision-log.md | awk '/^## Records/{f=1} f' | grep -cE '^\| [^-]'` minus 1 (header row) equals `21`.

## Comment Discipline Note (V-DOC-06)
Not applicable to the diff itself — `decision-log.md`'s table cells are the *designed* home for
issue/PR numbers (it is a decision log; the whole point of the `PR/Issue` column is to cite
them). V-DOC-06 governs source-*code* comments, none of which this chore touches. No source file
under `scripts/`, `src/`, or `templates/` is in this plan's Touch-Paths, so there is no comment
site to police here.

## Discoveries (out of scope for #749 — do not fix here)
- **`scripts/decision-log-append.ts`'s dedup key is `(id, kind)` only**
  (`parseDecisionLogIds`/append loop, `scripts/decision-log-append.ts:41-70`ish), not
  `(id, kind, touch_paths)`. The very content this issue lands contains 3 distinct `742 |
  approach` rows and 3 distinct `740 | approach` rows for different Touch Paths/Decisions — if
  the script is ever re-run over this file for a future append that happens to share an
  `(id, kind)` pair with an existing row, it will treat the new row as a duplicate and silently
  skip it, even though the content differs. This is a real defect in the script added by #750,
  independent of #749's content-landing chore — worth its own follow-up issue (MEDIUM,
  `V-INT-01`-adjacent: the append tool's own invariant is narrower than the data it already
  has to handle).
