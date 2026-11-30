---
issue: 1018
route: design
decision_type: refactor-strategy
status: blocked
---
# Issue #1018 design — trim compiled agent prompts

## Measurement (turn 21, main @ 6bd60449 + #1050)
- `.claude/agents/reviewer.md` 89,609 B; planner 50,414 B; implementer 49,967 B.
- Audit modules (`src/references/audits/*.md`, all inlined into reviewer per ADR-034): 83,085 B.
- Modules whose applicability is conditional: 08, 13, 14, 16, 17, 21, 22, 24, 25, 29, 30 = 29,907 B. **Upper bound**: 13 (recheck mode), 25 (staged manifest present) and 30 (hooks claim) are gated by mode or manifest, not by `route{}`; route-gated proper (08, 14, 16, 17, 21, 22, 24, 29) = 18,335 B.
- Frequency over 137 routed issues in this campaign's queue: `ui` true 0, `security_review_required` true 27 (20%), docs task 23 (17%). So UI modules (14, 21, 22 ≈ 7.1 KB) would be skippable on ~100% of spawns; security modules (24, 16 ≈ 5.6 KB) on ~80%.

## Options
- **S0 — status quo.** 89.6 KB per reviewer spawn.
- **A — content trim inside ADR-034.** Compress the largest modules (23 test-integrity 6.8 KB, 25 carry 6.2 KB, 27 doc-gov 4.5 KB) and move worked examples to their SSOT references. No structural change; saving uncertain (est. 8–12 KB).
- **B — build-time reviewer variants inside ADR-034.** Compile `reviewer` plus a `reviewer-ui` overlay (and/or `reviewer-security`) from the same modules; dispatch picks by `route.ui`/`security_review_required`. Modules stay build-input-only (`BUILD_INPUT_ONLY_DIRS`, V-INCLUDE-01 unchanged). Saving ≈ 7–13 KB on most spawns; costs agent-identity growth and a dispatch rule.
- **C — on-demand Read of route-gated modules.** Ship conditional modules as reference files and have the reviewer Read them when the route says so. Largest saving (≤ 18.3 KB route-gated, ≤ 29.9 KB with mode-gated) but **reverses ADR-034** (`references/audits` leaves `BUILD_INPUT_ONLY_DIRS`; V-INCLUDE-01/02 change) and makes audit coverage depend on the reviewer remembering to Read — needs an ADR amendment and a V-UNFALSIFIABLE-01-grade proof that a skipped Read is detected.

### What the owner needs to decide (R-003 executive summary)
1. **Decision**: which direction — A (trim), B (variants), C (on-demand, ADR-034 amendment), or S0.
2. **Recommendation**: A first (no architecture change, measurable in one PR), then B for the UI modules if the remaining size still matters; C only with an ADR amendment.
3. **Consequence**: A/B keep every audit inlined where it applies; C trades guaranteed presence for size.
4. **If no answer**: issue #1018 stays `blocked: awaiting-design-approval`; no prompt changes land.

Not scored by `design-aggregate.ts` (critics not run): this note escalates to the owner rather than claiming an autonomous verdict.
