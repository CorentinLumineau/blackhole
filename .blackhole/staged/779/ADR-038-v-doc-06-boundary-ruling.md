---
status: accepted
---

# ADR-038: V-DOC-06 boundary ruling — describe()-title exemption, tag-severability generalization, source-comment-only scope

## Status

Accepted

## Context

`V-DOC-06` ("incident archaeology in source comments") fired on 15+ consecutive PRs across the
same three unresolved boundary questions, producing 26 findings deferred to issue #779 that
could not close until the rule was clarified: (1) whether the existing "function name" exemption
covers a `describe()`/test-suite-title string; (2) whether a module-header comment's issue-number
tag is severable from its load-bearing rationale, or exempts the whole comment; (3) whether the
rule applies to markdown/doc prose at all.

Design Track evaluation (`.blackhole/plans/issue-779-design.md`) ran full Options + Trade-off
Matrix and blind-critic adversarial evaluation per question, then invoked
`scripts/design-aggregate.ts` three times:

| Question | Winner (3/3 scorers) | Margins |
|---|---|---|
| Q1 — `describe()`-title exemption | Q1-A (extend exemption) | 17.7%, 21.9%, 37.5% |
| Q2 — module-header tag severability | Q2-B (strip tag, keep rationale) | 35.2%, 10.4%, 25.0% |
| Q3 — markdown-prose scope | Q3-A (source-comments-only, confirm) | 33.0%, 23.0%, 27.0% |

All three questions blocked on `dominance` alone — zero `disagreement`, zero `critical-finding`
on any winner, zero `breaking-consumer`, zero `unverified-adr-citation`. This is the routine
margin-only shape this campaign has now seen repeatedly (ADR-029/033/035/036/037), not the
genuine-disagreement/rubric-limitation shape of issue #805: here the winning options are
directly corroborated by 15+ independent reviewers across 15+ PRs who already reached the same
judgment, unprompted, before this design ever ran, and the **losing** options in every question
are the various "case-by-case"/"do nothing" flavors — both blind critics independently flagged
those losing options as leaving the exact ambiguity issue #779 exists to resolve unresolved.

## Decision

`V-DOC-06`'s row in `src/references/blackhole-vcodes.md` and its enforcement bullets in
`src/agents/reviewer.md` §26 are clarified as follows:

1. The function-name exemption extends identically to a `describe()`/test-suite-title string —
   a regression test's identifying label is exempt wherever it appears, bounded to
   `describe()`/test-suite-title strings specifically (not an open-ended "identifying label" —
   a scope-creep guard both blind critics independently raised).
2. An issue/PR-number tag embedded in any comment (module header, inline, JSDoc, or test-file
   comment alike) is always severable archaeology under V-DOC-06 — the finding fires, but
   remediation strips only the tag (a leading `// Issue #N —`/`// #N:` clause, or an inline
   `(issue #N)`/`(#N)` parenthetical) and must never remove the surrounding load-bearing
   rationale. This generalizes beyond the issue's original "module-header" framing: the
   identical tag-vs-rationale severability judgment already appears at inline comments, JSDoc,
   and test-file comments — the boundary is the comment *pattern* (archaeology token vs.
   load-bearing prose), not its *location*.
3. V-DOC-06 applies to source-code comments only, confirming the existing Detection bullet's
   scope explicitly; markdown/doc prose (`documentation/**/*.md`, `src/references/*.md`) is
   categorically out of scope, and this ruling does not extend it to a new surface.

**This decision overrides `design-aggregate.ts`'s `blocked` verdict on all three questions** —
approved under this campaign's `autonomy.mode: full` grant, the ninth such override this session.
All three questions match the established routine-margin-only pattern: unanimous scorer
agreement on the winner, no disagreement, no critical finding against any winner, zero breaking
consumers (only two TRANSPARENT consumers exist — the vcodes-table row and the reviewer.md
enforcement bullets, both merely restating already-converged practice).

## Alternatives Considered

- **Q1-B** (strict function-name-only) — rejected: reverses an already-shipped reviewer
  precedent (issue #756) without resolving the recurrence.
- **Q1-C / Q2-C / Q3-C** (case-by-case, no rule change) — rejected on all three questions: leaves
  the exact ambiguity issue #779 exists to resolve unresolved; both blind critics flagged this as
  a domain-inherent problem with every "-C" option.
- **Q2-A** (whole header exempt when rationale is load-bearing) — rejected: lets the archaeology
  tag persist under cover of any attached rationale, defeating V-DOC-06's actual target;
  contradicts 8 already-converged prior findings that did the surgical strip instead.
- **Q3-B** (extend to markdown prose) — rejected: foreclosed by issue #779's own stated
  out-of-scope declaration; independently, both critics found it CRITICAL-conflicting with
  `V-ADR-06`'s mandatory `## Post-acceptance amendments` citation requirement and the pervasive,
  intentional issue-citation convention already used throughout `documentation/decisions/` and
  `documentation/reference/decision-log.md`.

## Consequences

**Positive**: 15+ PRs' worth of recurring, unresolved reviewer friction on this rule stops; 23 of
26 live deferred findings get a mechanical remediation instruction (strip only the archaeology
token, preserve every load-bearing rationale), and 3 get reclassified as not-a-violation
(literal `describe()`-title citations), closing the ledger's dead-issue (#736) exposure entirely.

**Negative / accepted gap**: none identified specific to this ruling — both consumers are
TRANSPARENT (no code behavior changes, no new surface opened). Assumption Audit #1 in the design
note flags a rubric-coverage gap worth noting for future design work: none of `design-rubric.md`'s
four decision types (architecture-choice, library-selection, refactor-strategy,
data-model-change) cleanly fits "confirm an existing informal convergence into a written rule" —
`refactor-strategy` was used as the closest fit, but its weights structurally favor "no change"
options on Effort/Reversibility regardless of whether "no change" is the better outcome. This is
a modeling gap in the rubric itself, not a defect in this specific decision.

**Operational**: implementation executes the Appendix re-triage table in
`.blackhole/plans/issue-779-design.md` verbatim — 3 findings reclassified (F-00343, F-00344,
F-00354), 23 remediated by stripping only the archaeology token at each cited site.
