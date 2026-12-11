---
type: plan
status: archived
outcome: implemented
summary: "Reword the merge-gate Target health bullet to state the fail-closed missing_config rule for a tip with none of the required checks present."
review_trigger: "on issue-close #2140"
created: 2026-12-10
last_updated: 2026-12-10
related: []
---

# Plan - Issue #2140

## Objective
Reword the `Target health` bullet in `src/references/merge-gate.md` (line 261-266, File-backed merge train) so it states the fail-closed rule `scripts/merge-train.ts` `targetHealth` implements (`scripts/merge-train.ts:200-209`): when `merge_ready.required_checks` is non-empty and none of those names ran on the target tip, the verdict is pending with `missing_config`, whatever else is green, unless a gating check on the tip is red (then red wins). Today the bullet says only "a skipped-only tip with none of them present", which understates it.

Design choice (hard alternative named): documenting the rule in a new subsection was rejected, because the bullet is the only place the rule is stated and a second copy would drift (`V-DRY-01`); the fix is an in-place, line-neutral reword, which also keeps the file inside its `V-CONTENTGATE-01` budget (615 lines on origin/main after #2146).

## Touch-Paths
- `src/references/merge-gate.md` plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None — the touched file is itself the documentation; no companion file, ADR or index row changes.

## Task Steps
1. In `src/references/merge-gate.md`, in the `Target health` bullet, replace `and a skipped-only tip with none of them present is pending with \`missing_config\`` with wording to this effect: a tip where none of the configured `required_checks` ran is pending with `missing_config` (fail closed, even when every other gating check is green) unless a gating check there is red. Keep `required_checks`, `missing_config`, `red`, `pending` and `unreadable` spelled as the code does, and do not grow the file past its current line count.
2. Run `bun run build` and commit the regenerated dist trees (no hand-edit).

## Task Breakdown
- [ ] **Edit bullet**: step 1. — **AC**: `grep -n "skipped-only tip" src/references/merge-gate.md` returns nothing, and the `Target health` bullet contains both `missing_config` and the words `unless a gating check` (red wins); `wc -l src/references/merge-gate.md` is at most 615.
- [ ] **Regenerate**: step 2. — **AC**: `bun run build` exits 0 and `git status` shows only `src/references/merge-gate.md` plus generated copies of it as modified.
- [ ] **Verify**: **AC**: `bun run verify` exits 0 (quoted), covering generated-tree drift, `V-GATE-02` and `V-CONTENTGATE-01`. Grep-to-zero sweep scope `src/` and generated trees, no exemptions: the `skipped-only tip` phrase.

## Sprint Contract
Docs-only, no behaviour change; no tests to write (nothing executable changes). Deferred from the #2116 review (PR #2136, `V-DOCFACT-01` WARN), so this closes that finding.

Pareto: Gain 2, Effort 1, Priority 2 x 10 = 20, below 30 on the issue label; proceeding because the issue is already routed, effort is trivial and it clears a ledgered `V-DOCFACT-01` finding (never-drop).
