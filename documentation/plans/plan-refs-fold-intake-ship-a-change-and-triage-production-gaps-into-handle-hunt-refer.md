---
type: plan
summary: "Fold intake, ship-a-change and triage-production dev-process gaps into handle/hunt references and record them in the mapping doc"
status: archived
outcome: implemented
review_trigger: "on issue-close #2305"
created: 2026-12-12
last_updated: 2026-12-12
related:
  - documentation/reference/dev-process-skills.md
---

# Plan - Issue #2305

## Objective
Fold the dev-process gaps of five out-of-repo intake-style skills into `src/references/` and record the result in a new section of `documentation/reference/dev-process-skills.md`, one row per source skill. Pareto: Gain 5 (completes a tracked slice of #2118; the issue-body score of 24 under-weights the owner-directed initiative), Effort 4 (docs-only, five read-only sources, one small rule addition) gives Priority 35, at or above the 30 floor.

## Touch-Paths
- `src/references/phase-handle.md` (only if a verified gap is not covered)
- `src/references/clarify-gates.md` (only if a verified gap is not covered)
- `src/references/hunt/filing.md` (fingerprint-to-one-issue dedupe rule)
- `src/references/hunt/ci.md` (only if the rule belongs there instead)
- `documentation/reference/dev-process-skills.md` (new section appended)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`documentation/reference/dev-process-skills.md` is itself a Touch-Path (appended section); bump its `last_updated`. No other companion docs: None, the hunt rule lives in the reference it extends.

## Task Steps
1. Read the five sources (read-only, `~/Documents/git/monorepo/tools/bots/skills/{intake,brainstorm-to-issues,ship-a-change}/SKILL.md`, `.claude/skills/{prj-triage-production,prj-feedback-investigation}/SKILL.md`). Never edit them.
2. Diff each against its in-repo counterpart and list every step as covered (cite `file:line`) or missing: intake vs `phase-handle.md` + `clarify-gates.md` (sharpen, classify, score, route); ship-a-change vs `phase-handle.md` (expected fully covered); brainstorm-to-issues vs `issue-splitting.md` + `hunt/filing.md`; prj-triage-production vs `hunt/ci.md` + `hunt/filing.md`; prj-feedback-investigation recorded as staying in the monorepo (ADR-057).
3. Add each missing step to the matching `src/references/` file in generic wording. Add the generic rule: findings sharing one fingerprint (normalized source + message) file as one issue, later occurrences comment on it; no vendor names. Prefer `hunt/filing.md`; use `hunt/ci.md` only if the dedupe is CI-specific. Do not duplicate the existing dedup text (V-INT-02): extend it.
4. Scrub owner-specific wording from anything carried over; never copy personal text.
5. Append a section (for example `## Intake-style skill gaps`) to the mapping doc: a table with one row per source skill, each gap as "added at <file>:<line>" or "already covered at <file>:<line>", with line numbers read after the edits land.
6. Run `bun run build`, then `bun run verify`.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run `bun run verify` before editing. — **AC**: pass/fail counts quoted in the completion evidence.
- [ ] **Gap diff**: produce the covered/missing list for all five sources. — **AC**: every source skill has at least one cited `file:line` or an explicit "stays in monorepo" record.
- [ ] **Fingerprint rule**: add the generic rule to `src/references/hunt/filing.md` (or `hunt/ci.md`). — **AC**: `grep -n -i fingerprint src/references/hunt/filing.md src/references/hunt/ci.md` shows the rule; scope: those two files, no exemptions.
- [ ] **Other gap additions**: edit `phase-handle.md` / `clarify-gates.md` only for verified missing steps. — **AC**: each edit is cited in the mapping-doc row; an empty edit set is valid when every step is covered.
- [ ] **Mapping-doc section**: append the section. — **AC**: exactly one row per source skill (5 rows), each gap marked "added at" or "already covered at" with a `file:line` that exists.
- [ ] **Scrub check**: — **AC**: `git diff --name-only -- src | xargs grep -iE 'corentin|vercel|chef'` returns nothing; scope: changed `src/` files, no exemptions.
- [ ] **Verify Integrity**: `bun run build` then `bun run verify`. — **AC**: both exit 0, including the hunt kind registry tests; mirrors regenerated and committed.

## Sprint Contract
Done when the mapping doc carries the five-row section, the generic fingerprint rule exists in a hunt reference, the scrub grep is empty, and build and verify pass. Out of scope: edits to source skills or other repos.
