---
type: analysis
summary: "Evidence pass for issue #2304 folding review and fix gaps from four source skills into plugin references. Of four hypothesised gaps, the design-track adversarial review is already covered, the issue-link check is covered except the epic-slice allowance, the symptom-patch refusal is covered in substance but not in wording, and the live-QA step is confirmed absent and needs a new V-code. Ranked hypotheses, cited file and line evidence, and unverified items are recorded."
status: current
created: 2026-12-12
last_updated: 2026-12-12
review_trigger: "on file change"
issue: 2304
confidence: 70
computed_at_revision: null
---

# Issue #2304 investigation: review and fix gaps from four source skills

## Symptoms

Issue #2304 names four source skills and a gap hypothesis for each, carried over from the #2307 inventory. Each hypothesis is one claim that a rule exists in the source skill and is missing from the plugin reference:

- H-A: `architecture-decision` adversarial review is missing from the design track.
- H-B: the review gate lacks an issue-link check (`code-review-gate`, `chef-review`).
- H-C: the review gate lacks a live-QA step (`chef-review`).
- H-D: `root-cause-fix` "refuse a symptom patch" is missing from the bugfix gate.

Source skills were read read-only from the synced plugin folder and from `monorepo/tools/bots/skills/`.

## Hypotheses

Ranking basis: all four were tested with the same cost (a grep over the target tree, then a read of the matched lines). None was demoted for accessibility, so the order follows evidence strength against the hypothesis, weakest first.

1. H-A, adversarial review missing from design track. Status: REFUTED (covered).
   - For: the issue names it as possibly missing.
   - Against: `src/references/planner-tracks/04-design-track.md:36` defines "Adversarial Evaluation" with two blind critics (ADR-010 D4). `src/references/adr-template.md:15` carries an `## Adversarial Evaluation` section.
2. H-B, issue-link check missing from review. Status: REFUTED as a whole, one PARTIAL gap remains.
   - For: `src/references/review-core.md` has no `Closes`/`Fixes` check. Its only `V-GIT-01` mentions (lines 137, 141) concern the script-free treatment, not the check itself.
   - Against: `src/references/phase-review.md:52` is the reviewer audit check for `V-GIT-01`. `src/references/phase-implement.md:28` and `src/references/blackhole-protocol.md:109` set the linkage. `V-GIT-01` is BLOCK (`src/references/blackhole-vcodes.md:118`).
   - Partial gap: `phase-review.md:52` requires `Closes #N` or `Fixes #N` only. `chef-review` (SKILL.md lines 54-57) also accepts `Part of #N`, `Related to #N`, `Follows #N` and `Follow-up to #N` for docs-only, CI/infra and epic slices that must leave the epic open. The blackhole text does not state that allowance.
3. H-D, symptom-patch refusal missing from bugfix gate. Status: PARTIAL (substance covered, wording absent).
   - For: `src/references/gate-modules/04-bugfix-gate.md:13-17` requires a Root-Cause Decision Record before the first edit, but it does not state a refusal of a symptom patch. A grep for "symptom" over `src/agents` and `src/references` finds only the investigator Symptoms section (`src/agents/investigator.md:55, 171`), `worker-schemas.md:354` and a checklist item in `campaign-prompt.md:112`. None is a refusal rule.
   - Against: `blackhole-vcodes.md:53` defines `V-FIX-01` as "Fixes address the root cause, documented — never the symptom" at BLOCK, enforced by `reviewer.md` § Decision Record Audit.
4. H-C, live-QA step missing from review. Status: CONFIRMED (absent).
   - For: `grep -nF 'V-QA-LIVE-'` over `src/references/blackhole-vcodes.md` returns nothing. A grep for post-merge checks over `src/references` and `src/agents` finds only git landing checks (`merge-gate.md:456-465`, `merge-base-guard.ts --mode post-merge`). None runs a functional QA on a live surface.
   - Against: none found in `src/`.
   - Caveat: the `chef-review` rule (`V-QA-LIVE-01`) is specific to one owner's live app and its agreement step. It must be generalized before it lands, and it needs a new V-code. Severity is not assigned here: the V-code table is the only source of severity, and no row exists yet.

Not verified in this pass:
- `code-review-gate`'s "zero CRITICAL, no exceptions" severity gate. The blackhole severity rule is in `blackhole-vcodes.md` and the enforcement contract. I did not confirm the matching review-core line.
- `chef-fix` mapping to the implementer plus a size gate. The only size-related hit in `phase-implement.md` is line 215 (split-parent abort), which is not a size gate. The covering line is unconfirmed.

## Root Cause

The four gap claims are not one defect. Their status:

- Real gap: live-QA is absent (H-C). Needs generalization and a new V-code.
- Wording gap: symptom refusal is covered by `V-FIX-01` but not stated in the bugfix gate (H-D).
- Partial gap: issue-link allowance for epic slices is not stated (H-B).
- Already covered: adversarial review (H-A).

The issue as written overstates two of the four gaps. The inventory hypotheses were not checked against the reference tree before filing.

## Resolution

Evidence only. This note does not decide the change. Inputs for the planner:

- Table rows for the mapping section of `documentation/reference/dev-process-skills.md`, per source skill, with `added at <file>:<line>` or `already covered at <file>:<line>`:
  - `architecture-decision`: already covered at `src/references/planner-tracks/04-design-track.md:36`.
  - `code-review-gate`, `chef-review`: issue link already covered at `src/references/phase-review.md:52`, epic-slice allowance added at the same line (partial). Live-QA added in a new section, cite a new V-code.
  - `root-cause-fix`: already covered in substance at `src/references/blackhole-vcodes.md:53` and `src/references/gate-modules/04-bugfix-gate.md:13-17`. Refusal wording added at `04-bugfix-gate.md` (partial).
  - `chef-fix`: unconfirmed, see Not verified above.
- A new V-code for live QA needs a severity from the planner or owner. This note assigns none.
- The `issue` body cites `blackhole-vcodes.md` for every rule. The `grep -nF` check in the acceptance criteria will fail for any new live-QA code until it is added.

Coverage limit: the route revision could not be read. `wave-plan.json` lists #2304 as `step: plan, weight: light`, but no `route.revision` field exists for it, so `computed_at_revision` is null.
