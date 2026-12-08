---
type: brainstorm
summary: "Problem statement, three storage options and open owner questions for a searchable decision journal shared by mercure and blackhole; the decision is in ADR-083"
status: current
review_trigger: "on ADR acceptance"
created: 2026-12-08
last_updated: 2026-12-08
related:
  - documentation/decisions/ADR-083-shared-decision-record-contract.md
---

# Decision journal

## Problem

Decisions made during a campaign live in seven places with seven shapes: owner answers, parked
questions, Pareto arbitrations (filed, deferred, parked, not worth it, with gain, effort and
reason), routes and implementation decision records. The owner cannot search or filter them in
one place, and the status page and its board show none of them. Mercure needs the same record
shape so a decision reads the same in either plugin. The requirements are in ADR-083
§ Requirements Framing.

## Options

| Option | One line | Verdict |
|---|---|---|
| A | Read-time view over the existing stores, one record shape in the shared doc contract | Chosen |
| B | One append-only journal replacing the stores | Rejected: rewrites five writers and the fail-closed concept-approval gate at once |
| C | A journal written beside the stores | Rejected: two copies of every fact with no atomicity |

Scores and the strongest case for B and C: ADR-083 § Options + Trade-off Matrix and
§ Alternatives Considered.

## Owner questions

Answered on 2026-12-08: Option A, and ruling R-006 amended so the Decisions panel sits below the
board. Three defaults were accepted: a count link on board cards (no popover), route records
hidden unless filtered, and the live log plus archives on demand. The three follow-up slices
and their acceptance criteria are in ADR-083 § Follow-up slices.
