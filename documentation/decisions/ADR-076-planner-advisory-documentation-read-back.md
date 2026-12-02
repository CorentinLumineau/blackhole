---
type: adr
summary: "The planner looks up related plans, ADRs, audits, brainstorms and investigations through a deterministic matcher script and cites them advisorily; the lookup never blocks, is never auto-applied and emits paths and scores only, so it stays outside ADR-012's deferred worker-context injection"
status: accepted
review_trigger: "on making the lookup blocking or injecting its output into worker context, on adding a corpus folder, or on a measured false-negative rate that makes the matcher useless"
created: 2026-12-01
last_updated: 2026-12-01
related:
  - documentation/decisions/ADR-012-shared-artifact-substrate.md
  - documentation/audits/analysis-issue-1392.md
---

# ADR-076 — Planner advisory documentation read-back

## Status

Accepted — 2026-12-01 (owner chose the deterministic matcher on 2026-11-29, issue #1392).

## Context

The planner reads one documentation file, the owner-rulings ledger, and never the plans, audits, brainstorms, investigations or ADRs it is about to add to, so duplicate plans and re-decided questions follow. ADR-012 defers injecting Active Constraints into worker context behind three prerequisites, so any read path must stay on the advisory side of that line.

## Decision

The planner runs `scripts/doc-related.ts` in Step 3 on every track except Skip and may cite its hits under the plan's `related:` frontmatter. The output is advisory: it never blocks a plan, is never applied without planner judgment, and carries paths and scores only, no corpus prose. Blocking use, worker-prompt injection or Active Constraints consumption remain ADR-012 Future Work and need its three prerequisites first. The Skip Track is excepted because it performs no codebase analysis by design.

## Alternatives Considered

| Option | Why not |
|---|---|
| Prose slug-grep in planner Step 3 | LLM-run lexical match with nothing to test or audit |
| Planner reads the decisions INDEX | About 9K tokens that grow with the corpus, and relevance is judged from long prose, the objection ADR-012 already raises |

## Consequences

- A lexical matcher has false negatives; a miss equals today's behaviour, so the cost is bounded.
- `scripts/checks/doc-related.check.ts` keeps the planner prompt naming the script and its advisory markers.
- A reviewer check that `related:` is present, a blocking mode and a `reviews/` corpus are out of scope and need their own decision.
