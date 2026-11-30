---
type: plan
summary: "Slice 1 of doc status lifecycle ownership: alias normalization at carry, plans archived in place with outcome implemented in the PR that closes their issue, a doc-health advisory for non-enum status, and the transition-owner contract (ADR-075)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1404"
created: 2026-11-29
last_updated: 2026-11-30
---

# Plan - Issue #1404

## Objective
Blackhole owns the deterministic doc `status` transitions in every campaign tree (owner comment: "all campaign", concept approved 2026-11-29 with the answer "archived in place", design `.blackhole/designs/issue-1404.md` Option B, ADR-075 staged). This issue ships **slice 1**:
1. SSOT vocabulary module with an alias table: `draft` maps to `current`; `final`, `actioned`, `done`, `decided` map to `current` plus `outcome: <word>`; unknown values, `template` and ADR-enum docs are left untouched.
2. Carry normalizes aliased status on every verbatim `new_file` it promotes (outside `documentation/decisions/ADR-*`).
3. In-PR closure: carry promotes a `route: plan` entry for issue N in the PR for issue N as `status: archived` plus `outcome: implemented`, file left in place and kept in the root INDEX (it is not under `_archive/`, so `isArchivedDocPath` does not exclude it).
4. `doc-health` lists remaining non-enum `status` values as an advisory under the existing `V-DOCHEALTH-03` (WARN, never fails).
5. `doc-governance.md` states the vocabulary and one owner per transition, and the archival terminus text is amended so `archived` is a status and relocation is optional curation.

**Slice 2 (separate issue, filed via `new_issues_to_file`)**: `scripts/doc-lifecycle-sweep.ts` (report mode into doc-health `lifecycle_debt` every turn; apply mode through a normal docs PR with foreign-INDEX cell edit; post-merge ledger row deferred to a forge issue; multi-repo `campaign.repos[]`). It is the backfill for about 435 stale plans and the awareness half of the owner's comment. Splitting follows `issue-splitting.md`: the full design is two PR-sized slices, and the owner-approved concept names both.

Pareto (slice 1): Gain 7, Effort 5, Priority = 7 x (11 - 5) = 42, not below 30. (Whole design: gain 7, effort 7, priority 28; the owner's explicit approval plus the split is what lets this proceed, not a waiver of the floor.)

Decision (Hard Choice / design challenge): easy path is widening the enum to accept `draft`/`final` or normalizing at carry only; both rejected (design Options A and "rejected outright"). Strongest case for delegating to mercure `x-docs curate` (Option C): one lifecycle owner across plugins. It loses because it is agent-executed (the audit's core finding), asks per doc, and needs an unshipped mercure side. Risk accepted in slice 1: carry archives a plan whose PR does not truly close the issue (split or `Refs`-only); mitigated by a one-line revert and slice 2's "archived plan whose issue is open" report.

Base re-validation (origin/main 0eb9c6be0, v1.0.0): since the earlier plan, #1396 merged (archive terminus now `documentation/_archive/`, `isArchivedDocPath` in `scripts/lib/doc-index-generate.ts`); #1397 and #1402 are open; ADR-066 is taken, ADR-067 to ADR-074 and ADR-080 are claimed by other plans, so ADR-075 is claimed here (re-check `V-ADR-05` at carry).

## Touch-Paths
- `scripts/lib/doc-status-vocabulary.ts` (new: `LIFECYCLE_STATUSES`, `STATUS_ALIASES`, `TERMINAL_OUTCOMES`, `normalizeStatusInContent`, `archivePlanInContent`, `nonEnumStatusDetail`)
- `scripts/lib/doc-status-vocabulary.test.ts` (new)
- `scripts/lib/carry-staged-artifacts.ts` (call the normalizer and the plan archiver in the verbatim `new_file` branch, next to the `decideCopyMode` ternary)
- `scripts/lib/carry-staged-artifacts.test.ts` (new carry cases)
- `scripts/checks/doc-health.check.ts` (append `nonEnumStatusDetail` in `evaluateDocTreeHealth`, next to `malformedTriggerDetail`)
- `scripts/verify.doc-health.test.ts` (advisory case and in-place-archived INDEX parity case)
- `src/references/doc-governance.md` (new `## Status Vocabulary and Transitions`; amend `Archival terminus` paragraph in § Supersede-on-Overwrite; pointer line in § Lifecycle Frontmatter)
- `src/references/gates/10-carry-staged-artifacts.md` (one sentence each: alias normalization, in-PR plan closure)
- `src/references/blackhole-vcodes.md` (extend `V-DOCHEALTH-03` row text only; no row added, severity stays WARN)
- `documentation/decisions/ADR-075-doc-status-lifecycle-owned-by-blackhole.md`, `documentation/decisions/INDEX.md` row, `documentation/audits/analysis-issue-1404.md` (carried from `.blackhole/staged/1404/` by the implementer carry step, not hand-written)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Owner-gated paths: none. The repo has no `contributor-contract.json`; no workflow, secret, deploy or gate-code path is touched (`src/references/gates/10-carry-staged-artifacts.md` is gate prose, edited by one sentence only, and is not a hook or guard).

Sequencing: #1397 (curate ownership) and #1402 (shared contract) are open and touch `doc-governance.md`; if either merges first, rebase and keep the disjoint regions (this issue edits § Supersede-on-Overwrite's terminus paragraph and adds one new section).

## Documentation Impact
- `src/references/doc-governance.md`: vocabulary and transition-owner section (search-before-write: no existing section covers the alias table, `outcome:` or plan closure); terminus paragraph amended.
- `src/references/gates/10-carry-staged-artifacts.md`, `src/references/blackhole-vcodes.md`: one sentence each.
- ADR-075 and the analysis note arrive through carry; the decisions INDEX row is a staged `append_row`.
- Generated copies follow from `bun run build`; no hand edits.
- No `ARCHITECTURE.md` Active Constraint proposed: the vocabulary is a single-subsystem concern and fails the cross-cutting heuristic (fewer than 2 of 3).

## Critical Files
- `scripts/lib/carry-staged-artifacts.ts`
- `scripts/checks/doc-health.check.ts`
- `src/references/doc-governance.md`
- `scripts/lib/doc-index-generate.ts`

## Codebase Conventions
- SSOT-lib-plus-advisory pattern: copy the shape of `scripts/lib/review-trigger-grammar.ts` (pure parser, `find*` list function, a `*Detail` string returned to `evaluateDocTreeHealth` and appended to `details`; advisory only, `ok: true`); test file layout mirrors `scripts/lib/review-trigger-grammar.test.ts`.
- Frontmatter handling reuses `parseMdFrontmatter` / `parseFrontmatterFields` from `scripts/lib/build/content.ts` (already imported by `carry-staged-artifacts.ts`); no second frontmatter parser (V-INT-02). Edits are line-level on `status:` plus one inserted `outcome:` line; never reserialize the block.
- Walk exclusions: reuse the filter already in `evaluateDocTreeHealth` (`isIndexFile`, `isArchivedDocPath` from `scripts/lib/doc-index-generate.ts`); `documentation/decisions/ADR-*` use their own enum (`adr-status.check.ts`) and are exempt, as is `status: template`.
- The root `documentation/INDEX.md` is generated from frontmatter (`buildDocIndexRows`); an archived-in-place plan yields a row with status `archived`, so no INDEX code change is needed. A foreign index is never regenerated (`isRegenerableRootIndex`).
- The rewrite copy mode (`rewriteInvestigatorFrontmatter`) already writes `status: current`; only the verbatim branch gets the new calls.
- Numeric facts: this plan adds no V-code row and no check file, so no `facts.ts` counter moves; if one must move, re-derive it from the live parser at implement time, never a literal pair.
- Scripts are `bun`/TypeScript with `.ts` import suffixes; tests run with `bun test <file>`.

## Database/API Schema Changes
None. Frontmatter gains one optional key, `outcome:` (one token such as `implemented` or the original `final`). INDEX rows and `V-DOCHEALTH-04` compare only `summary/type/status/review_trigger`, so no INDEX format change.

## Execution Strategy & Stop Conditions
- If `parseFrontmatterFields` cannot round-trip a doc's frontmatter without reordering or dropping keys, then stop and use the line-level edit only, never the whole block.
- If the doc-health advisory lists more than 100 docs on blackhole's own `documentation/` tree, then abort the wiring and revisit the alias list, because the advisory flags leaks, not the baseline.
- If an archived-in-place plan makes `bun run scripts/generate-doc-index.ts --check` or `V-DOCHEALTH-01/02/04` fail, then stop and fix the generator contract before continuing, never exclude the doc.
- If `bun run build` produces a diff on the second run, then stop and fix the generated-tree drift before continuing.
- If the memory floor (2.5 GB free) or load ratio (above 2.0) is not met before a test or build, then wait 60 s and re-check, up to 30 min, then return blocked naming the floor.

## Task Breakdown
- [ ] **TDD baseline**: run the scoped baseline one file at a time: `bun test scripts/lib/review-trigger-grammar.test.ts`, then `bun test scripts/lib/carry-staged-artifacts.test.ts`, each through `with-test-lock`. — **AC**: pass counts for both files quoted in the completion evidence.
- [ ] **Failing tests first** in `scripts/lib/doc-status-vocabulary.test.ts`: `draft` yields `status: current` and no `outcome`; `final`, `actioned`, `done`, `decided` yield `status: current` plus `outcome: <word>`; an existing `outcome:` is never duplicated or overwritten; `current|deprecated|archived|template` and an unknown value such as `wip` are returned byte-identical; no-frontmatter content is byte-identical; `archivePlanInContent` sets `status: archived` and `outcome: implemented` (keeps an existing `outcome:`); `nonEnumStatusDetail` names a `final` doc and not a `status: accepted` ADR. — **AC**: `bun test scripts/lib/doc-status-vocabulary.test.ts` fails for the expected reason (module missing) before the next task and passes after it.
- [ ] **Implement `scripts/lib/doc-status-vocabulary.ts`** with the exports listed in Touch-Paths. — **AC**: the new test file passes; `grep -rn "actioned" scripts/ --include=*.ts` (scope `scripts/**/*.ts`, exemption: `*.test.ts` files only) shows the alias table defined in exactly one module.
- [ ] **Wire carry**: failing tests first in `carry-staged-artifacts.test.ts` (a verbatim non-plan `new_file` with `status: final` lands as `status: current` plus `outcome: final`; a `route: plan` entry with `status: current` lands as `status: archived` plus `outcome: implemented`; an ADR target `documentation/decisions/ADR-001-x.md` with `status: accepted` lands unchanged; `status: wip` lands unchanged; a rewrite-branch investigator note output is unchanged), then call the normalizer and archiver in the verbatim branch. — **AC**: `bun test scripts/lib/carry-staged-artifacts.test.ts` passes with the new cases, and the failing run before the wiring is quoted.
- [ ] **Wire doc-health**: failing cases first in `scripts/verify.doc-health.test.ts` (a tree with `status: final` and a decisions ADR with `status: accepted`; a tree whose plan is `status: archived` in place with a matching INDEX row), then append `nonEnumStatusDetail(...)` in `evaluateDocTreeHealth`. — **AC**: `bun test scripts/verify.doc-health.test.ts` shows the detail names the `final` doc and not the ADR, the result stays `ok: true` (`V-DOCHEALTH-03`, WARN per its table row), the in-place archived plan raises no `V-DOCHEALTH-01/02/04` failure, and existing cases still pass.
- [ ] **Docs**: add `## Status Vocabulary and Transitions` to `src/references/doc-governance.md` with the enum, alias table, `outcome:` key, exemptions and the transition-owner table (alias collapse: carry at creation; `current` to `deprecated`: the implementing diff per gate 06; plan closure: carry in the closing PR, sweep for the rest tracked in the slice-2 issue; `deprecated` to `archived`: curate, #1397); amend the `Archival terminus` paragraph so `archived` is a status and moving under `_archive/` (dropping the index row) is optional; one sentence each in `gates/10-carry-staged-artifacts.md` and the `V-DOCHEALTH-03` row. — **AC**: `grep -n "Status Vocabulary and Transitions" src/references/doc-governance.md` returns one heading; `grep -c "outcome" src/references/doc-governance.md` is at least 2; the `V-DOCHEALTH-03` row still ends `WARN` in `blackhole-vcodes.md`; the string "drop its root index row, since an archived doc is never indexed" no longer appears unqualified in `doc-governance.md`.
- [ ] **Carry staged artifacts** (implementer carry step): ADR-075, its decisions INDEX row and the analysis note from `.blackhole/staged/1404/`. — **AC**: `bun run scripts/staged-promotion-sweep.ts --campaign-dir <abs .blackhole> --repo-root <abs repo> --issue 1404` reports no `unpromoted_merged` row after the PR, and `V-ADR-05` reports no duplicate ADR-075.
- [ ] **Build and verify**: `bun run build` twice, then `bun run verify`, each through `with-test-lock`. — **AC**: the second build leaves `git status --short` unchanged versus the first; `bun run verify` exits 0 with output quoted; changed files are limited to Touch-Paths plus generated trees.
- [ ] **Scout Check**: one improvement inside the diff (or "code already clean"). — **AC**: an Improvement Record line in the completion evidence.

## Sprint Contract
Done when: (1) a staged `draft`/`final`/`actioned`/`done`/`decided` doc carries into `documentation/` as `status: current` (with `outcome:` for all but `draft`), ADR and `template` statuses untouched; (2) a plan carried in its own issue's PR lands `archived` plus `outcome: implemented`, in place and still in the root INDEX; (3) `doc-health` reports remaining non-enum values as a `V-DOCHEALTH-03` advisory without ever failing; (4) `doc-governance.md` names the vocabulary and every transition owner and marks the sweep as tracked in its own issue; (5) the three scoped test files pass individually, `bun run verify` and the double build are clean. CI runs the full suite; locally only scoped files run.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
