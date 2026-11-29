---
type: plan
summary: "Normalize draft/final status aliases at carry, flag non-enum status in doc-health, and document status transition owners"
status: current
review_trigger: "on issue-close #1404"
created: 2026-11-29
last_updated: 2026-11-29
---

# Plan - Issue #1404

## Objective
Make `status` carry information on the blackhole side: one SSOT status vocabulary (`current | deprecated | archived`, plus the existing `template` and ADR-enum exemptions) with an alias table that maps mercure's `draft` and the consumer-scan leaks `final`, `actioned`, `done`, `decided` onto `current`, recording the conclusion in an optional `outcome:` key. Carry normalizes aliased values when it promotes a staged doc (graceful fallback: an unknown value is left untouched), `doc-health` lists any remaining non-enum value as an advisory under the existing `V-DOCHEALTH-03`, and `doc-governance.md` states the vocabulary and who owns each transition. The mercure shared contract (#1402) does not exist yet, so the alias table is blackhole-owned and shaped to be replaced by it later; no cross-plugin dependency is added.

Pareto: Gain 5, Effort 5, Priority = 5 x (11 - 5) = 30, not below the 30 floor, so planning proceeds.

Decision (Hard Choice / design challenge): the easy path is to widen the enum to accept `draft`/`final`. Rejected: it bakes the divergence in and keeps `status` unable to separate live from dead docs (the issue's impact). The alternative to normalizing at carry (rewrite every consumer doc in a one-shot migration) was weighed and rejected for this issue: it edits docs blackhole did not write and cannot be reviewed as one concern. The chosen path normalizes only what blackhole carries, detects the rest advisory-only, and leaves the bulk migration to the owner's `x-docs` curate pass.

Out of scope, filed as follow-ups (see worker_json `new_issues_to_file`): (a) closing a plan on issue close or merge (audit gap G-07), which needs a post-merge hook plus forge lookup and has no issue of its own; (b) consuming the shared contract once #1402 and the mercure side ship.

## Touch-Paths
- `scripts/lib/doc-status-vocabulary.ts` (new: enum, alias table, `normalizeStatusInContent`, `nonEnumStatusDetail`)
- `scripts/lib/doc-status-vocabulary.test.ts` (new)
- `scripts/lib/carry-staged-artifacts.ts` (call the normalizer in the verbatim `new_file` branch, around line 481)
- `scripts/lib/carry-staged-artifacts.test.ts` (new carry cases)
- `scripts/checks/doc-health.check.ts` (append `nonEnumStatusDetail` to `evaluateDocTreeHealth`, next to `malformedTriggerDetail`)
- `scripts/verify.doc-health.test.ts` (advisory case)
- `src/references/doc-governance.md` (new `## Status Vocabulary and Transitions` section; one-line pointer in § Lifecycle Frontmatter)
- `src/references/gates/10-carry-staged-artifacts.md` (one sentence: carry normalizes aliased status)
- `src/references/blackhole-vcodes.md` (extend the `V-DOCHEALTH-03` row text only; no row added, severity stays WARN)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

No owner-gated paths: this repo has no `contributor-contract.json`; no workflow, secret, deploy or gate-code path is touched.

Sequencing: #1396's plan also edits `doc-health.check.ts` (replacing `isArchivedMilestone`) and `doc-governance.md` § Supersede-on-Overwrite. If #1396 has not merged when this is implemented, rebase onto it and use whichever archived-path predicate is live; the touched regions are disjoint, so this is a rebase, not a dependency of design.

## Documentation Impact
- `src/references/doc-governance.md`: new vocabulary and transition-owner section (search-before-write considered: no existing section covers the alias table or `outcome:`; `V-DOC-GOV-04`/archival terminus text covers only deprecated to archived).
- `src/references/gates/10-carry-staged-artifacts.md`, `src/references/blackhole-vcodes.md`: one sentence each.
- Generated copies (`references/`, `rules/*.mdc`, per-target trees) follow from `bun run build`; no hand edits.
- No ARCHITECTURE.md Active Constraint is proposed (single-subsystem concern, fails the cross-cutting heuristic).

## Critical Files
- `scripts/lib/carry-staged-artifacts.ts`
- `scripts/checks/doc-health.check.ts`
- `src/references/doc-governance.md`

## Codebase Conventions
- SSOT-lib-plus-advisory pattern: copy the shape of `scripts/lib/review-trigger-grammar.ts` (pure parser, `find*` list function, a `*Detail` string returned to `evaluateDocTreeHealth` and appended to `details`; advisory only, `ok: true`). Same file layout for the test (`review-trigger-grammar.test.ts`).
- Frontmatter handling reuses `parseMdFrontmatter` / `parseFrontmatterFields` from `scripts/lib/build/content.ts` (already imported by `carry-staged-artifacts.ts`); do not write a second frontmatter parser (V-INT-02).
- Walk exclusions: reuse the doc-health file filter already in `evaluateDocTreeHealth` (`isIndexFile`, archived-path predicate); ADR files under `decisions/ADR-*` use their own enum (`doc-governance.md` § ADR Status Enum, enforced by `adr-status.check.ts`) and are exempt, as is `status: template`.
- The rewrite copy mode (`rewriteInvestigatorFrontmatter`) already writes `status: current`; only the verbatim branch needs the call.
- Numeric facts: this plan adds no V-code row and no check file, so no `facts.ts` counter changes. If the implementer finds one does need to move, re-derive it from the live parser at implement time, never a literal pair.
- Scripts are `bun`/TypeScript with `.ts` import suffixes; tests are `bun test <file>`.

## Database/API Schema Changes
None. Frontmatter gains one optional key, `outcome:` (free text, one token such as `final`); INDEX rows and `V-DOCHEALTH-04` compare only `summary/type/status/review_trigger`, so no INDEX format change.

## Execution Strategy & Stop Conditions
- If `parseFrontmatterFields` cannot round-trip a doc's frontmatter without reordering or dropping keys, then stop and rewrite only the `status:` line in place (line-level edit), never the whole block.
- If the advisory lists more than 100 existing blackhole docs on its own `documentation/` tree, then abort the wiring and revisit the alias list, because the advisory is meant to flag leaks, not the baseline.
- If `bun run build` produces a diff on the second run, then stop and fix the generated-tree drift before continuing.
- If the memory floor (2.5 GB free) is not met before a test or build, then wait 60 s and re-check, up to 30 min, then return blocked naming the floor.

## Task Breakdown
- [ ] **TDD baseline**: run the scoped baseline `bun test scripts/lib/review-trigger-grammar.test.ts scripts/lib/carry-staged-artifacts.test.ts` one file at a time (never the full suite). — **AC**: pass counts for both files quoted in the completion evidence.
- [ ] **Failing tests first** in `scripts/lib/doc-status-vocabulary.test.ts`: `draft` yields `status: current` and no `outcome`; `final`, `actioned`, `done`, `decided` yield `status: current` plus `outcome: <value>`; an existing `outcome:` is never duplicated or overwritten; `current|deprecated|archived|template` and an unknown value such as `wip` are returned byte-identical; a doc without frontmatter is returned byte-identical. — **AC**: `bun test scripts/lib/doc-status-vocabulary.test.ts` fails for the expected reason (module missing) before the next task and passes after it.
- [ ] **Implement `scripts/lib/doc-status-vocabulary.ts`**: export `LIFECYCLE_STATUSES`, `STATUS_ALIASES`, `normalizeStatusInContent(content)`, `findNonEnumStatus(docs)`, `nonEnumStatusDetail(docs)`; single line-level edit of the `status:` line plus an inserted `outcome:` line. — **AC**: the new test file passes; `grep -n "status:" scripts/lib/doc-status-vocabulary.ts` shows the vocabulary defined in exactly one module (no second copy of the alias table under `scripts/`, scope `scripts/**/*.ts`, no exemptions beyond the test file).
- [ ] **Wire carry**: failing test in `carry-staged-artifacts.test.ts` first (a verbatim `new_file` entry whose staged body has `status: final` lands as `status: current` plus `outcome: final`; an ADR target path `documentation/decisions/ADR-001-x.md` with `status: accepted` lands unchanged; an entry with `status: wip` lands unchanged), then call the normalizer in the verbatim branch, skipping `documentation/decisions/ADR-*` targets. — **AC**: `bun test scripts/lib/carry-staged-artifacts.test.ts` passes with the three new cases, and the failing run before the call is quoted; the rewrite branch output is unchanged.
- [ ] **Wire doc-health advisory**: failing case in `scripts/verify.doc-health.test.ts` first (a tree with `status: final` and a decisions ADR with `status: accepted`), then append `nonEnumStatusDetail(...)` in `evaluateDocTreeHealth`. — **AC**: `bun test scripts/verify.doc-health.test.ts` shows the detail names the `final` doc and not the ADR, the result stays `ok: true` (advisory, `V-DOCHEALTH-03`, WARN per its table row), and the existing cases still pass.
- [ ] **Docs**: add `## Status Vocabulary and Transitions` to `src/references/doc-governance.md` (enum, alias table, `outcome:` key, `template` and ADR exemptions, and a transition-owner table: draft/final collapse at creation by carry; current to deprecated by the implementing diff per gate 06; deprecated to archived by the curate step; plan closure on issue close explicitly marked "no owner yet, tracked in follow-up"); one sentence in `gates/10-carry-staged-artifacts.md`; extend the `V-DOCHEALTH-03` row text in `blackhole-vcodes.md`. — **AC**: `grep -n "Status Vocabulary and Transitions" src/references/doc-governance.md` returns one heading; `grep -c "outcome" src/references/doc-governance.md` is at least 2; the `V-DOCHEALTH-03` row still reads `WARN` in `blackhole-vcodes.md`.
- [ ] **Build and verify**: `bun run typecheck` if defined, `bun run build` twice, then `bun run verify`. — **AC**: second build leaves `git status --short` unchanged versus the first; `bun run verify` exits 0 with output quoted; changed files are limited to Touch-Paths plus generated trees.
- [ ] **Scout Check**: one improvement inside the diff (or "code already clean"). — **AC**: an Improvement Record line in the completion evidence.

## Sprint Contract
Done when: (1) a staged `draft`/`final`/`actioned`/`done`/`decided` doc carries into `documentation/` as `status: current` (with `outcome:` for all but `draft`), ADR and `template` statuses untouched; (2) `doc-health` reports remaining non-enum values as a `V-DOCHEALTH-03` advisory without ever failing; (3) `doc-governance.md` names the vocabulary and each transition's owner, and states plainly that plan closure on issue close is unowned; (4) the three scoped test files pass individually and `bun run verify` and the double build are clean. CI runs the full suite; locally only the scoped files run.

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
| `ac_facts_literal_bump` | PASS |
