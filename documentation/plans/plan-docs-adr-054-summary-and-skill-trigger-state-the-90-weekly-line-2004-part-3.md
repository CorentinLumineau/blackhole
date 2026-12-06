---
type: plan
summary: "Make ADR-054's summary and the catchup trigger phrase in src/SKILL.md state the 90% weekly line and optional 80% five-hour line"
status: archived
outcome: implemented
review_trigger: "on issue-close #2010"
created: 2026-12-06
last_updated: 2026-12-06
related:
  - documentation/decisions/ADR-054-catchup-mode-quota-pacing.md
---

# Plan - Issue #2010

## Objective
Make the ADR-054 `summary` and the `catchup` trigger phrase in `src/SKILL.md` describe the shipped pacing (90% weekly linear line, optional 80% five-hour line) instead of the old 80% default and "pace floor" burn wording. Documentation only; no behaviour change. Pareto: gain 4, effort 1, priority 40 (>= 30).

## Touch-Paths
- `documentation/decisions/ADR-054-catchup-mode-quota-pacing.md` (frontmatter `summary` only)
- `documentation/decisions/INDEX.md` (ADR-054 row summary)
- `documentation/INDEX.md` (regenerated)
- `src/SKILL.md` (line 45 trigger phrase)
plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`documentation/decisions/INDEX.md` and `documentation/INDEX.md` rows must match the ADR frontmatter (V-DOCHEALTH-04). No other companion docs affected.

## Task Steps
1. Edit the ADR-054 frontmatter `summary`: replace "burns the weekly plan quota up to a linear weekly pace floor (a configurable target, default 80%, reached at the reset)" with wording stating it paces to a linear weekly line (`weekly_target_pct x elapsed_h / 168`, default 90%) and, when the plan has a five-hour window, an 80% five-hour line; keep the rest (fail-closed `--floor`, provider chain, lane claim under a lease). Do not touch the body or amendments.
   - **AC**: `grep -c '90%' ` on the frontmatter summary line is 1, and the summary contains "80%" only in the five-hour clause; it no longer contains "default 80%".
2. Update the ADR-054 row in `documentation/decisions/INDEX.md` (line 58) to the same lead wording (it is a hand-maintained, ADR-style index; keep the "amended: see Post-acceptance amendments" marker).
   - **AC**: the row no longer says "burns the weekly plan quota up to a linear weekly pace floor" and mentions the 90% weekly line.
3. Run `bun run scripts/generate-doc-index.ts --write`, then `bun run scripts/generate-doc-index.ts --check`.
   - **AC**: `--check` exits 0 (V-DOCHEALTH-04 clean); `documentation/INDEX.md` has no ADR-054 row change beyond what the generator emits (decisions are excluded from the root index).
4. Edit `src/SKILL.md:45`: replace the trigger phrase "burn the weekly quota down to the pace floor" with "pace usage to the weekly line" (describes pacing, no "burn"/"pace floor"). Leave the rest of the row intact.
   - **AC**: `grep -c 'burn the weekly quota' src/SKILL.md` is 0 and `grep -c 'pace usage to the weekly line' src/SKILL.md` is 1.
5. Run `bun run build` to regenerate the dist trees, then `bun run verify` scoped to doc-health/build-drift checks (CI runs the full suite).
   - **AC**: `git status` shows only the Touch-Paths and generated dist copies of SKILL.md changed; the generated SKILL.md copies contain the new phrase.

## Out of Scope
`documentation/milestones/_active/catchup-mode/milestone-3.md:248` quotes the old phrase as historical milestone text; left untouched (not a Touch-Path, issue scope excludes it). `src/references/phase-catchup.md` has no match.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change)
