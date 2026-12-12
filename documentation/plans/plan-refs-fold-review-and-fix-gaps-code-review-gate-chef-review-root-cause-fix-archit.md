---
type: plan
summary: "Fold review and fix gaps from four source skills into existing references and record coverage in the mapping doc"
status: archived
outcome: implemented
review_trigger: "on issue-close #2304"
created: 2026-12-12
last_updated: 2026-12-12
---
# Plan - Issue #2304

## Objective
Close the verified review/fix gaps from four source skills in `src/references` and record per-skill coverage in the mapping doc. Investigator evidence (`.blackhole/plans/issue-2304-investigation.md`): `architecture-decision` is already covered (`src/references/planner-tracks/04-design-track.md:36`, `src/references/adr-template.md:15`); issue-link check is covered (`src/references/phase-review.md:52`) except the epic-slice allowance; symptom-patch refusal is covered in substance (`V-FIX-01`, `src/references/blackhole-vcodes.md:53`) but not worded in `src/references/gate-modules/04-bugfix-gate.md:13-17`; live-QA is absent. Pareto: Gain 4 x (11 - Effort 3) = 32 (>= 30; the issue's own effort 5 assumed all four gaps were real, only three small edits remain).

## Touch-Paths
- `src/references/phase-review.md` (plus all generated dist trees per `scripts/lib/build/targets.ts`)
- `src/references/gate-modules/04-bugfix-gate.md` (plus all generated dist trees per `scripts/lib/build/targets.ts`)
- `src/references/blackhole-vcodes.md` (plus all generated dist trees per `scripts/lib/build/targets.ts`)
- `documentation/reference/dev-process-skills.md`

`review-core.md`, `merge-gate.md` and `04-design-track.md` from the issue's touch hints are NOT edited (covered or no gap).

## Documentation Impact
`documentation/reference/dev-process-skills.md` (new mapping section, below). No other companion doc.

## Task Steps
1. `phase-review.md:52` (PR Linkage bullet): state that `Closes #N`/`Fixes #N` is required, and that a PR delivering a docs-only, CI/infra or epic slice that must leave its parent open may use `Part of #N` or `Follows #N` instead, with the parent named. Keep `V-GIT-01` as the cited code; no new code. Do not use any source-skill or owner name.
2. `04-bugfix-gate.md` (Root-Cause Verification gate bullet, lines 13-17): add one sentence that a fix which only suppresses the symptom (guard, retry, swallow, special-case) is refused: the Decision Record must name the root cause or the work returns blocked. Cite `V-FIX-01`.
3. Live-QA: add one row `V-QA-LIVE-01` to `blackhole-vcodes.md` after `V-GIT-01`, severity MEDIUM / WARN, enforced at `phase-review.md` § Audit Checklist Extensions: when an issue's acceptance criteria name a deployed or running surface, the reviewer records functional QA evidence on that surface, or states why none was possible. Add the matching bullet in `phase-review.md` Audit Checklist Extensions. Generic wording only (no owner, app or bot names). [NEEDS CLARIFICATION: severity and scope of the new live-QA code are a planner proposal (MEDIUM/WARN, evidence-or-reason only, no new config); owner may raise to BLOCK or drop the code, in which case the mapping row reads "declined: owner-specific, V-YAGNI-01".]
4. Append a `## Review and fix gap fold (#2304)` section to `documentation/reference/dev-process-skills.md`: one row per source skill (`architecture-decision`, `code-review-gate`, `chef-review`, `root-cause-fix`, `chef-fix`), each gap as `added at <file>:<line>` or `already covered at <file>:<line>`. Use real line numbers after steps 1-3. Rows: architecture-decision covered at `04-design-track.md:36`; code-review-gate/chef-review issue link covered at `phase-review.md:52` with epic-slice allowance added at the same line, live-QA added at the new row and bullet; root-cause-fix covered at `blackhole-vcodes.md:53`, refusal wording added at `04-bugfix-gate.md`; chef-fix: find the covering implementer line and size gate by grep in `src/agents/implementer.md` and `src/references/phase-implement.md`, cite it (investigator left it unconfirmed; if none exists, record the gap as not covered and say so rather than inventing a citation). Bump `last_updated`. Source skill names appear only in this doc, never in `src/`.
5. `bun run build` to regenerate mirrors, then `bun run verify`; if a V-code count or registry check fails on the new row, update that registry in the same change.

## Acceptance Criteria
- **AC**: `grep -nF 'V-QA-LIVE-' src/references/blackhole-vcodes.md` returns one row with a severity column of `WARN`.
- **AC**: `grep -n 'Part of #' src/references/phase-review.md` returns the PR Linkage line, and the same line still contains `V-GIT-01`.
- **AC**: `grep -n 'V-FIX-01' src/references/gate-modules/04-bugfix-gate.md` returns a line containing "symptom".
- **AC**: `grep -iE 'corentin|chef|grok' src/references/phase-review.md src/references/gate-modules/04-bugfix-gate.md src/references/blackhole-vcodes.md` returns nothing (scope: the three changed `src/` files; no exemptions).
- **AC**: the new doc section has five rows, and every cell cites `added at` or `already covered at` followed by a `path:line` that resolves (`sed -n <line>p` on each shows the claimed text).
- **AC**: `bun run build` exits 0 with mirrors regenerated, and `bun run verify` exits 0.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change; one V-code table row added)
- Quick Track: no `## Critical Files` or `## Execution Strategy` sections, so ac_mapping, critical_files_exist, mitigation_concrete are not evaluated.
- Threat screen: inert (`security_review_required=false`). UI gate: inert (`ui=false`).
