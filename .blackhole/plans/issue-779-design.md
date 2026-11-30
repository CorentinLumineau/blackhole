---
issue: 779
plan_base_commit: a5a7d6f8
track: design
task_type: docs
ui_gate: null
rulings_checked_at: 5
ruling_conflicts: []
---

# Design: Issue #779 — Settle `V-DOC-06`'s three boundary questions, then clear the deferred backlog

## 1. Requirements Framing

Router classification (`.blackhole/queue.json` issue 779): `task_type: docs`, `plan_mode: full`,
`needs_design: true` (confidence 85), `needs_analysis: true`, `security_review_required: false`,
`ui: false`, `docs_impact: true`. This matches the issue's own shape: a documentation-rule
clarification, not a code architecture decision, routed to Design Track because it requires a
reasoned, adversarially-checked ruling rather than a mechanical fix.

**In scope** (issue body, verbatim): rule on three named boundary questions for `V-DOC-06`
(`src/references/blackhole-vcodes.md`, enforced by `src/agents/reviewer.md` §26) and record the
ruling in the vcodes row; then re-triage the findings currently deferred to this issue against
that ruling — remediate or reclassify each, preserving every load-bearing rationale a reviewer
already annotated.

**Out of scope** (issue body, verbatim): "broadening V-DOC-06 to new surfaces." This directly
constrains Question 3 below — extending the rule to markdown prose is foreclosed by the issue's
own text, not just a weak option in the trade-off matrix.

**Re-verified against source of truth, not the issue title** (the spawn brief explicitly asked
for this): the issue title and body say "13" then "19" orphaned findings. The live ledger
(`.blackhole/findings-ledger.json`) currently holds **26** `V-DOC-06` findings with
`deferred_to_issue: 779` (`status: "deferred"` in every case) — 11 more accumulated after the
issue was filed, across PRs #783, #785, #786, #789, #790, #801, #799, all citing #779 correctly
(not the closed #736). §6/Appendix below carries the full, current list. The issue's own AC2
("every one of the 19 findings...") is stale on its face; this design treats the live ledger
count (26) as ground truth, not the issue text.

No `[NEEDS CLARIFICATION]` marker is required — the three questions are the object of this
design, not gaps in it, and `docs_governance.companion_files` gate (Step 3) found zero conflicts
against `documentation/reference/product-principles.md`'s 4 active rulings (R-001..R-004): none
concern comment discipline or V-DOC-06's surface.

## 2. Options + Trade-off Matrix

Three independent decision units — the issue explicitly names three separate boundary questions,
and `scripts/design-aggregate.ts` computes one winner per invocation, so each is scored and
gated independently (§8 mirrors `.blackhole/plans/issue-802-design.md`'s per-item pattern).
Decision type: `refactor-strategy` (closest fit in `src/references/design-rubric.md`'s 4-type
taxonomy — this is existing-rule-text refinement, not new architecture/library/schema; no type
is a perfect fit for a pure documentation-rule clarification, noted as Assumption Audit #1).

Fixed columns/weights for `refactor-strategy`: Effort 25, Complexity 20, Risk 20,
Reversibility 20, Consistency-with-existing-pattern 15. 1-5 scale, 5 = best outcome for that
column (lowest risk / simplest / least effort / most reversible / most consistent).

### Question 1 — Does the "function name" exemption cover a `describe()`/test-suite-title string?

| Option | Effort | Complexity | Risk | Reversibility | Consistency | Weighted total |
|---|---|---|---|---|---|---|
| **Q1-A** — extend the exemption to `describe()`/test-suite-title strings identically to function names | 5 | 5 | 4 | 5 | 5 | **4.80** |
| Q1-B — keep exemption strictly to literal function names; `describe()` titles remain violations | 5 | 5 | 3 | 4 | 2 | 3.95 |
| Q1-C — no rule change, case-by-case | 5 | 2 | 2 | 3 | 2 | 2.95 |

Evidence: F-00343/F-00760, F-00354/#754 independently flagged this exact ambiguity unresolved;
F-00373/#756 already ruled a `describe()` title carrying an issue number exempt, citing an
established local convention (`hooks-validate-bash.test.ts` uses issue numbers in both function
and `describe` names throughout). **Provisional Chosen: Q1-A** — codifies practice that has
already shipped once rather than reversing it.

### Question 2 — Module-header comments (`// Issue #N — <load-bearing rationale>`)

| Option | Effort | Complexity | Risk | Reversibility | Consistency | Weighted total |
|---|---|---|---|---|---|---|
| Q2-A — whole header (tag + rationale) exempt whenever the rationale is load-bearing | 4 | 3 | 2 | 3 | 1 | 2.75 |
| **Q2-B** — the `(issue #N)`/`Issue #N` tag is always severable archaeology; finding still fires; remediation strips only the tag, keeps the rationale | 4 | 4 | 5 | 5 | 5 | **4.55** |
| Q2-C — no rule change, case-by-case | 5 | 2 | 2 | 3 | 2 | 2.95 |

Evidence: **8 independent reviewer findings already converged on Q2-B's exact judgment** before
this design ran (PR #778 ×5 [F-00349–F-00354 minus the describe() case], plus PRs #734/#745/#755/#801)
— every one flagged the finding but instructed that only the bare token is severable and the
surrounding rationale must never be stripped with it. This question's ruling generalizes beyond
the issue's "module-header" framing: the identical tag-vs-rationale severability judgment already
appears at inline comments (F-00273, F-00352), JSDoc (F-00341, F-00359), and test-file comments
(F-00271, F-00284), not only file headers — the boundary is the comment *pattern*
(archaeology token vs. load-bearing prose), not its *location*. **Provisional Chosen: Q2-B** —
this is the one question where the ruling is closest to "confirm what practice already does",
not "decide something new."

### Question 3 — Does V-DOC-06 apply to markdown prose, or only source-code comments?

| Option | Effort | Complexity | Risk | Reversibility | Consistency | Weighted total |
|---|---|---|---|---|---|---|
| **Q3-A** — source-code comments only (any language); markdown/doc prose categorically out of scope | 5 | 5 | 5 | 5 | 5 | **5.00** |
| Q3-B — extend V-DOC-06 to markdown prose citing issue/PR numbers as historical citations | 2 | 2 | 1 | 3 | 1 | 1.85 |
| Q3-C — no rule change, case-by-case reviewer discretion | 5 | 3 | 3 | 3 | 2 | 3.35 |

Evidence: reviewer-743/PR #790 already declined to flag `(issue #743)` in `doc-governance.md`
prose, reasoning V-DOC-06 is correctly scoped to source comments; `reviewer.md` §26's own
**Detection** bullet already says "fires on any diff that adds or modifies a **source-code
comment**" — Q3-A is the literal existing text, not a new rule. Q3-B is foreclosed by the
issue's own stated scope ("Out: broadening V-DOC-06 to new surfaces") and, independently, both
blind critics flagged it CRITICAL for conflicting with `V-ADR-06` (an ADR's mandatory
`## Post-acceptance amendments` section must cite the triggering issue — exactly the pattern
Q3-B would make a violation) and with the pervasive, intentional issue-citation convention in
`documentation/decisions/`, `documentation/reference/decision-log.md`, and `src/references/*.md`
itself. **Provisional Chosen: Q3-A** — confirm the letter of the existing Detection bullet
explicitly, so reviewers stop re-deriving it (the issue's own words).

## 3. Adversarial Evaluation (via multiplicity, blind critics)

Two `planner` sub-invocations ran in critique-only mode, blind to the Chosen fields above,
scoring all 9 options against the identical fixed rubric. Full JSON returns held by the
orchestrator's session transcript; synthesis below (display-only — the actual verdict comes from
§8's `design-aggregate.ts` runs, not this prose).

**Convergence**: both critics independently picked the same winner as the primary on all three
questions (Q1-A, Q2-B, Q3-A) — zero `disagreement` on any question, in either critic or between
critics and primary.

**Findings that landed on a losing option** (do not block a winner):
- Critic A + Critic B, independently, CRITICAL on **Q3-B**: contradicts the issue's own
  out-of-scope declaration and the established doc-citation convention; Critic B additionally
  named the direct conflict with `V-ADR-06`.
- Critic B, CRITICAL on **Q2-A**: exempting the whole header whenever the rationale is
  "load-bearing" lets the archaeology tag persist under cover of the rationale, defeating
  V-DOC-06's actual target, and contradicts the 8 already-converged findings.
- Both critics, NOTABLE on **Q1-B**: reverses an already-shipped reviewer precedent (#756).
- Both critics, NOTABLE (domain-inherent) on every **-C** (case-by-case) option: leaves the
  exact ambiguity issue #779 exists to resolve unresolved.

**Findings that touch the winning options** (none block per §8's `critical-finding` reason —
neither is `discriminating` + `CRITICAL` on the winner):
- Critic A, MINOR on Q1-A: the exemption wording should be bounded to `describe()`/test-suite-
  title strings, not an open-ended "identifying label," to avoid slow scope creep to other
  string literals. **Adopted into the ruling wording below.**
- Critic B, MINOR on Q1-A: same concern, independently raised.
- Critic A, MINOR on Q2-B: needs a precise token-boundary definition so different reviewers make
  consistent surgical edits. **Adopted into the ruling wording below** (a leading `// Issue #N —`/
  `// #N:` clause, or an inline `(issue #N)`/`(#N)` parenthetical — not the whole sentence
  containing it).

No ADR citation appeared in either critic's findings (`adr_citations` omitted by both) — a
documentation-rule clarification cites no prior ADR as decisive precedent, so the issue #775
citation-staleness check (§2's ADR citation check) has nothing to verify here.

## 4. Component Decomposition

N/A — single-component design. The change touches two files
(`src/references/blackhole-vcodes.md`'s `V-DOC-06` row, `src/agents/reviewer.md` §26's detection
bullets) that already form one coupled pair (rule statement + rule enforcement); no new boundary
is introduced.

## 5. Design Principles Validation

| Axis | Score | Justification |
|---|---|---|
| SRP | ✓ | The ruling only clarifies `V-DOC-06`'s existing scope; it does not fold in unrelated concerns (V-DOC-05/V-DOC-07 stay untouched). |
| DRY | ✓ | Q2's generalization (tag-severability applies to any comment site, not just headers) removes the need for a second, narrower rule just for headers — one principle, one rule row. |
| KISS | ✓ | All three rulings are additive wording clarifications to an existing row/bullet — no new mechanism, no new script, no new hunt-kind. |
| YAGNI | ✓ | Explicitly declines Q3-B (a new surface for the rule) per the issue's own out-of-scope statement; does not manufacture a `describe()`-parsing mechanical check where reviewer judgment already works. |
| Pattern check (consistency-with-precedent) | ✓ | All three rulings *codify* judgment reviewers already converged on independently across 15+ PRs rather than inventing a new standard — the design's job here is closer to transcription than invention. |

## 6. Refactoring Impact Analysis

Only two consumers of `V-DOC-06`'s current wording exist in the repo (confirmed by
`grep -rn "V-DOC-06" src/` and cross-checked against every non-generated-dist path):

| Consumer | Classification | Note |
|---|---|---|
| `src/references/blackhole-vcodes.md` (`V-DOC-06` table row) | TRANSPARENT | Row text edited to state the three rulings; no schema/field change, no consumer parses this file mechanically. |
| `src/agents/reviewer.md` §26 (Comment Discipline Audit — "Incident-archaeology check" + "Non-goal, stated explicitly" bullets) | TRANSPARENT | Wording clarified to state the `describe()`-title exemption and the tag-vs-rationale severability generalization explicitly; the reviewer's actual judgment procedure does not change, since 15+ PRs already independently converged on this behavior. |

No `BREAKING` or `DEPRECATION` consumers — every generated dist copy
(`.claude/`, `.cursor/`, `codex-skills/`, `skills/`, `plugins/*/`, `.agents/build/`) is a build
output of these two `src/` files per `scripts/lib/build/targets.ts` and regenerates on the next
`bun run build`; it is not a distinct consumer requiring separate reasoning. Below the 3-consumer
threshold that would warrant a Standard-track `## Dependency Blast-Radius` section in any case.

## 7. Assumption Audit

| # | Assumption | Mark | Note |
|---|---|---|---|
| 1 | `refactor-strategy` is the right rubric decision-type for a documentation-rule clarification | ~ | Contestable — none of `design-rubric.md`'s 4 types (architecture-choice, library-selection, refactor-strategy, data-model-change) is a clean fit for "clarify an existing rule's wording." `refactor-strategy` was chosen as closest (existing-behavior refinement, no new structural boundary). This is a rubric-coverage gap, not a scoring error — flagged for the orchestrator, not silently absorbed. |
| 2 | The 26-finding ledger count is complete and current as of this design's read | ✓ | Validated live via `jq` against `.blackhole/findings-ledger.json` moments before writing this design, not against the issue's stale "13"/"19" text. |
| 3 | Generalizing Q2's ruling beyond "module-header" to "any comment site" reflects actual reviewer practice, not this design's own extrapolation | ✓ | Directly evidenced: F-00271 (test comment block), F-00273 (inline production comment), F-00341/F-00359 (JSDoc), F-00352 (inline comment) all received the identical tag-severable/rationale-preserved treatment as the module-header cases, by different reviewers, independently. |
| 4 | No mechanical (grep/regex) detector exists for V-DOC-06 that this ruling must also update | ✓ | Confirmed by search — detection is reviewer judgment only (`reviewer.md` §26), no `scripts/checks/*.ts` or hunt-kind pattern-matches this rule. |
| 5 | Zero of the 26 live findings are markdown-prose citations, so Q3's ruling has no retroactive re-triage effect on the current backlog | ✓ | Confirmed — all 26 findings are in `.ts`/`.test.ts`/`.js`/`.yml` files; Q3 only prevents *future* re-litigation of the already-settled `doc-governance.md`/`src/references/*.md` precedent (reviewer-743). |
| 6 | Two of the three rulings (Q1, Q2) will be adopted per this design's provisional Chosen despite `design-aggregate.ts` returning `blocked` | ◐ | Blind spot until the orchestrator acts — see §8. The ruling is well-supported by evidence but not autonomously certified; a human/orchestrator override decision is pending. |

## 8. Gate

`scripts/design-aggregate.ts` was invoked **once per question** (three independent decision
units, per §2's framing). Design's overall status is `ready` only if all three per-question runs
return `ready`.

| Question | Script status | Reasons | Scorer agreement |
|---|---|---|---|
| Q1 (describe()-title exemption) | `blocked` | `dominance` | All three → Q1-A (17.7%, 21.9%, 37.5%) — full agreement, one scorer below the 30% bar |
| Q2 (module-header tag severability) | `blocked` | `dominance` | All three → Q2-B (35.2%, 10.4%, 25.0%) — full agreement, two scorers below the 30% bar |
| Q3 (markdown-prose scope) | `blocked` | `dominance` | All three → Q3-A (33.0%, 23.0%, 27.0%) — full agreement, two scorers below the 30% bar |

**Overall: `status: blocked`.** Zero `disagreement`, zero `critical-finding` on any winner, zero
`breaking-consumer` (§6: both consumers TRANSPARENT), zero `unverified-adr-citation` (no ADR
cited by any scorer). The sole reason on all three questions is `dominance` — every scorer agrees
on the same winning option in every question, but at least one scorer's margin falls short of
the 30% `autonomy.design_dominance_delta` threshold on each. Per `planner.md` §4.8, this script's
verdict is the sole source of `ready`/`blocked` — the planner does not substitute its own reading
of the evidence for it, however strong that evidence looks. No ADR is staged, no
`documentation/decisions/INDEX.md` row is drafted, and no `ARCHITECTURE.md` Active Constraints
bullet is appended.

### Characterization for the orchestrator: routine margin-only block, not a genuine-disagreement case

This session has now seen both shapes of `dominance`-only block in this campaign and they are
distinguishable in kind, not just degree:

- **Genuine-disagreement / rubric-limitation shape (issue #805)**: the dominant-but-insufficient
  winner under all three scorers was **status quo/defer**, and the design note's own qualitative
  evidence argued *against* that winner (a coarser-grained analog of the same gap, F-00135, had
  already lapsed unmaintained once). The quantitative convergence and the substantive judgment
  pointed in *opposite* directions — a genuine, consequential product call the owner needed to
  make, not a procedural technicality. It was escalated, correctly.
- **Routine margin-only shape (this design, and its precedent ADR-029/030/031/033/035/036/037)**:
  the dominant winner under all three scorers is **action that resolves the ambiguity** (Q1-A,
  Q2-B, Q3-A), and it is *directly corroborated* by independent, real-world convergence — 15+
  reviewers across 15+ PRs already reached the same judgment without coordination, before this
  design ever ran. The **losing** options in every question are the various flavors of
  "case-by-case"/"do nothing," and both blind critics flagged those losing options themselves as
  leaving the exact problem unresolved. There is no substantive tension between the numeric
  winner and the qualitative evidence here — only a mechanical shortfall against a threshold that
  structurally rewards "no change" options on Effort/Reversibility regardless of whether "no
  change" is actually the better outcome (Assumption Audit #1's rubric-coverage gap compounds
  this: `refactor-strategy`'s weights were not built with a "confirm existing informal
  convergence" decision shape in mind).

**Recommendation**: this is the routine-margin-only pattern, eligible for the established
orchestrator-override path under `autonomy.mode: full` (`ADR-029-bash-write-target-worktree-containment.md`,
`ADR-033-durable-research-notes.md`, `ADR-035-unfalsifiable-control-checklist-item.md`,
`ADR-036-executed-vs-reasoned-verification.md`, `ADR-037-adr-watch-threshold-dispositions.md` all
document the same "unanimous winner, margin-only block" shape being overridden). It is **not**
the #805 shape and should not be escalated to the user on that basis — but the planner does not
self-certify this; the orchestrator's own autonomy grant is what would authorize proceeding, via
an explicit `resume_context: design_approved` re-spawn of this agent (per `planner.md` §4.8's
third Gate branch), which promotes this design note verbatim and stages the ADR below.

### What the owner needs to decide (R-003 executive summary)

**What**: Whether to adopt, as `V-DOC-06`'s settled ruling: (Q1) `describe()`/test-suite-title
strings are exempt on the same terms as function names; (Q2) an issue/PR-number tag inside any
comment is always severable archaeology — the finding still fires, but remediation strips only
the tag and preserves the surrounding load-bearing rationale; (Q3) V-DOC-06 applies to
source-code comments only, markdown/doc prose is confirmed out of scope. And, downstream:
whether to then execute the mechanical re-triage of the 26 live `V-DOC-06` findings deferred to
this issue against that ruling (Appendix below): 3 reclassified as not-a-violation
(F-00343, F-00344, F-00354 — literal `describe()`-title citations), 23 remediated by stripping
only the archaeology token from each cited site while preserving every load-bearing rationale.

**Why**: `design-aggregate.ts` computed `status: blocked` on all three questions for the
`dominance` reason alone — every scorer (primary + 2 blind critics) agrees on the same winner
per question, but at least one scorer's margin (as low as 10.4%) falls under the 30% autonomous
threshold. This is the routine margin-only shape documented above, not a genuine disagreement.

**Evidence**: the 26-row live ledger query (`jq` against `.blackhole/findings-ledger.json`, run
this session, superseding the issue's stale "13"/"19" counts); the 15+-PR pattern of independent
reviewer convergence on Q1/Q2/Q3's winning answers, cited finding-by-finding in §2; both blind
critics' full JSON (CRITICAL findings landed only on losing options: Q2-A and Q3-B); the 5 prior
ADRs in this campaign (029/033/035/036/037) documenting the identical override pattern under
`autonomy.mode: full`.

**Per-question consequence, including the strongest case for what is not recommended**:
- **Q1** — recommend **Q1-A**. Strongest case for Q1-B anyway: a strict function-name-only
  reading is textually simpler and requires zero wording change. Not chosen because it reverses
  an already-shipped reviewer decision (#756) and the local file convention it cited
  (`hooks-validate-bash.test.ts`), producing fresh inconsistency rather than resolving the
  existing one.
- **Q2** — recommend **Q2-B**. Strongest case for Q2-A anyway: it is less surgical work per
  finding (skip the whole comment rather than edit around the tag). Not chosen because it lets
  the archaeology tag survive under cover of any attached rationale, defeating V-DOC-06's actual
  purpose, and directly contradicts 8 already-converged findings that did the surgical strip
  instead.
- **Q3** — recommend **Q3-A**. Strongest case for Q3-B anyway: broader coverage would in
  principle catch stale citations in prose too. Not chosen because the issue explicitly forecloses
  it, both critics found it CRITICAL-conflicting with `V-ADR-06`'s mandatory amendment citations,
  and it would retroactively indict the intentional issue-citation convention already used
  throughout `documentation/decisions/` and `documentation/reference/decision-log.md`.

**If a future re-route (`resume_context: design_approved`) approves these recommendations**, the
next available ADR number (checked this session: highest committed `ADR-037`, highest
staged-but-uncommitted also `ADR-037` for issue #802 — no gap) would be **ADR-038**, and the
draft body below is what that pass would stage — **not staged now**, since all three per-question
verdicts are `blocked`:

```markdown
---
status: accepted
---

# ADR-038: V-DOC-06 boundary ruling — describe()-title exemption, tag-severability generalization, source-comment-only scope

## Status

Accepted — 2026-09-04 (issue #779).

## Context

`V-DOC-06` ("incident archaeology in source comments") fired on 15+ consecutive PRs across the
same three unresolved boundary questions, producing 26 findings deferred to issue #779 that
could not close until the rule was clarified: (1) whether the existing "function name" exemption
covers a `describe()`/test-suite-title string; (2) whether a module-header comment's issue-number
tag is severable from its load-bearing rationale, or exempts the whole comment; (3) whether the
rule applies to markdown/doc prose at all. Design Track ran full Options + Trade-off Matrix +
blind-critic adversarial evaluation (`.blackhole/plans/issue-779-design.md`); `design-aggregate.ts`
returned `blocked` on all three (reason: `dominance` only — unanimous scorer agreement, margin
below the 30% autonomous threshold). Orchestrator override under `autonomy.mode: full`, per the
established pattern (ADR-029/033/035/036/037).

## Decision

`V-DOC-06`'s row in `src/references/blackhole-vcodes.md` and its enforcement bullets in
`src/agents/reviewer.md` §26 are clarified as follows:

1. The function-name exemption extends identically to a `describe()`/test-suite-title string —
   a regression test's identifying label is exempt wherever it appears, bounded to
   `describe()`/test-suite-title strings specifically (not an open-ended "identifying label").
2. An issue/PR-number tag embedded in any comment (module header, inline, JSDoc, or test-file
   comment alike) is always severable archaeology under V-DOC-06 — the finding fires, but
   remediation strips only the tag (a leading `// Issue #N —`/`// #N:` clause, or an inline
   `(issue #N)`/`(#N)` parenthetical) and must never remove the surrounding load-bearing
   rationale.
3. V-DOC-06 applies to source-code comments only, confirming the existing Detection bullet's
   scope explicitly; markdown/doc prose (`documentation/**/*.md`, `src/references/*.md`) is
   categorically out of scope and this ruling does not extend it to a new surface.

## Alternatives Considered

- Q1-B (strict function-name-only) — rejected: reverses an already-shipped reviewer precedent
  (issue #756) without resolving the recurrence.
- Q1-C/Q2-C/Q3-C (case-by-case, no rule change) — rejected on all three questions: leaves the
  exact ambiguity issue #779 exists to resolve unresolved; both blind critics flagged this.
- Q2-A (whole header exempt when rationale is load-bearing) — rejected: lets the archaeology tag
  persist under cover of any attached rationale, defeating V-DOC-06's actual target; contradicts
  8 already-converged prior findings.
- Q3-B (extend to markdown prose) — rejected: foreclosed by issue #779's own stated scope;
  independently, both critics found it CRITICAL-conflicting with V-ADR-06's mandatory amendment
  citations and the established doc-citation convention.

## Consequences

Positive: 15+ PRs' worth of recurring, unresolved reviewer friction on this rule stops; 23 of 26
live deferred findings get a mechanical remediation instruction, 3 get reclassified as
not-a-violation, closing the ledger's #736 dead-issue exposure. Negative/ongoing: none identified
— both consumers are TRANSPARENT (§6), no code behavior changes, no new surface is opened.
```

## Appendix — Mechanical re-triage of the 26 live findings (for the implement phase, post-approval)

Applying the recommended ruling above. `RECLASSIFY` = not a violation, close with reason
recorded; `REMEDIATE` = strip only the archaeology token(s), preserve every load-bearing
rationale verbatim.

| Finding | File:line | Disposition | Basis |
|---|---|---|---|
| F-00271 | `scripts/hooks-validate-file.test.ts:403` | REMEDIATE | Test comment block, not a `describe()` title (Q1 does not apply) — strip tag; coherent single pass across all 11 blocks in the file per the finding's own V-INT-01 note |
| F-00273 | `scripts/lib/check-common.ts:112` (+`doc-health.check.ts:94`, `companion-file-sync.ts:185`) | REMEDIATE | Production inline comments, Q2 tag-severability applies |
| F-00277 | `scripts/checks/config-registration.check.ts:10` | REMEDIATE | Module-header tag, Q2 |
| F-00283 | `scripts/decision-log-append.ts:67` | REMEDIATE | Explicitly load-bearing per prior reviewer note — keep rationale, strip tag |
| F-00284 | `scripts/decision-log-append.test.ts:51` | REMEDIATE | Test comment body (not a `describe()` title) — Q2, not Q1 |
| F-00285 | `scripts/lib/carry-staged-artifacts.ts:7` (+:148,:181, `scripts/carry-staged-artifacts.ts:4`, both test files) | REMEDIATE | Strip tags at all cited sites |
| F-00287 | `scripts/lib/promote-review-artifact.ts:117` | REMEDIATE | Load-bearing sentence stays, per prior reviewer annotation |
| F-00289 | `.github/workflows/verify.yml:39` | REMEDIATE | Workflow comment, Q2 |
| F-00341 | `scripts/lib/carry-staged-artifacts.ts:198` | REMEDIATE | JSDoc, explicitly noted load-bearing |
| F-00342 | `scripts/carry-staged-artifacts.ts:60` | REMEDIATE | Inline comment |
| F-00343 | `scripts/lib/carry-staged-artifacts.test.ts:272` | **RECLASSIFY** | Literal `describe()` title citing an issue number — exempt under Q1-A |
| F-00344 | `scripts/carry-staged-artifacts.test.ts:135` | **RECLASSIFY** | Same as F-00343 — Q1-A |
| F-00347 | `templates/hooks/pretooluse/utils/worktree-removal-guard.js:206` (+:271, `hooks-validate-bash.test.ts:960-965`) | REMEDIATE | Bare tokens + change-history prose are archaeology; docstring at :211-217 is the load-bearing explanation and stays untouched |
| F-00349 | `scripts/checks/ledger-schema.check.ts:5` | REMEDIATE | Module-header tag, Q2 |
| F-00350 | `scripts/migrate-ledger-schema.ts:7` | REMEDIATE | Module-header tag, Q2 |
| F-00351 | `scripts/migrate-ledger-schema.test.ts:7` | REMEDIATE | Module-header tag, Q2 |
| F-00352 | `scripts/review-aggregate.ts:93` | REMEDIATE | Inline comment, Q2 |
| F-00353 | `scripts/verify.ledger-schema.test.ts:7` | REMEDIATE | Module-header tag, Q2 |
| F-00354 | `scripts/review-aggregate.test.ts:167` | **RECLASSIFY** | Literal `describe()` title citing an issue number — exempt under Q1-A (this is the finding that most directly named this exact boundary question) |
| F-00359 | `scripts/lib/carry-staged-artifacts.ts:233` (+ test comment at `:406`) | REMEDIATE | Coherent full-file normalization — strip this tag and the file's pre-existing untouched `(issue #760)` citation in the same pass, per F-00271's precedent, to avoid leaving the file inconsistent |
| F-00361 | `scripts/design-aggregate.ts:26` (+:313) | REMEDIATE | JSDoc; file had zero prior citations, no V-INT-01 tension |
| F-00368 | `scripts/hooks-validate-bash.test.ts:1260` | REMEDIATE | Comment body + change-history prose; file has 14 pre-existing citations — worth a dedicated coherent-normalization follow-up task given scale, not a blocker for this PR |
| F-00373 | `scripts/lib/test-fixtures.ts:133` (+ `test-fixtures.test.ts:60,:79`) | REMEDIATE | Prose comments (not `describe()` titles) |
| — (same PR, not separately ledgered) | `test-fixtures.test.ts:90` `describe('...(#756/#747)')` | **RECLASSIFY** | Already correctly treated as exempt by the original reviewer under Q1-A's now-confirmed reading |
| F-00375 | `scripts/lib/check-common.ts:123` | REMEDIATE | Comment; rationale (byte order vs. localeCompare) is load-bearing and stays |
| — (same PR) | `check-common.test.ts:89` | REMEDIATE | This is a comment *near* a `describe` block, not the `describe()` title string itself — Q1-A's exemption does not extend to it |
| F-00378 | `scripts/checks/adr-watch.check.ts:7` (+`verify.adr-watch.test.ts:8`, `facts.ts:33`) | REMEDIATE | Module-header tag, Q2 |
| F-00383 | `templates/hooks/pretooluse/utils/worktree-removal-guard.js:206,:271`, `hooks-validate-bash.test.ts:960-965` | REMEDIATE | Comment bodies; test **names** carrying `(#777)` are already correctly exempt under the function-name carve-out (not part of this finding's violation scope) |

**Tally**: 26 live findings → 3 `RECLASSIFY` (F-00343, F-00344, F-00354) + 23 `REMEDIATE`. Two
additional same-PR occurrences noted above are not separately ledgered but are covered by the
same ruling.
