---
name: pareto
description: Score a backlog finding or issue on the Pareto scale (Priority = Gain * (11 - Effort)), pick its P1-P4 bucket and decide whether it clears the filing knee. Use when scoring, ordering or filing issues.
---

# Pareto scoring

One scale decides what is worth doing first and what is worth filing at all. The constants live in `scripts/lib/pareto.ts` (`PARETO_BUCKETS`, `PARETO_FILING_FLOOR`, `paretoPriority`); this page restates them for readers without the repo.

## Formula

`Priority = Gain * (11 - Effort)`

Gain and Effort are integers from 1 to 10. Gain 10 is the largest payoff, Effort 10 the largest cost. `paretoPriority` rejects anything else. Priority ranges from 1 (gain 1, effort 10) to 100 (gain 10, effort 1).

## Buckets

| Bucket | Min priority |
|---|---|
| P1 | 70 |
| P2 | 50 |
| P3 | 30 |
| P4 | 0 |

A priority belongs to the first bucket, highest first, whose minimum it meets. The forge label is `pareto:P<n>`.

## Filing knee

`PARETO_FILING_FLOOR` = 30 (V-PARETO-03). A finding scoring below it files no issue; it stays in the findings ledger. A `bug` finding with severity BLOCK or HIGH files regardless of its score.

## Knee is a config value

The plugin default is the `PARETO_FILING_FLOOR` above. A loop runner supplies its own knee as a config value, not a hard-coded number: for example a `loops.json` entry that sets 50 is a stricter, runner-only knee. A finding scoring 30 to 49 clears the plugin and is dropped by that runner, by design. Read the knee from the runner's config; never copy a number from this page into code.

## Scoring a finding

1. Pick Gain (what the change buys) and Effort (what it costs) as integers 1 to 10.
2. Compute the priority with the formula and read its bucket from the table.
3. Compare it to the knee of the runner you are filing for.
4. Write the one issue-body line `Pareto: gain=G effort=E priority=N`. The line is ignored when the numbers fall outside the scale or the priority disagrees with the formula.

For a campaign backlog, the plugin's `scripts/pareto-score.ts` CLI does the mechanical part, with three modes:

- `detect` lists the ready issues that carry no Pareto line, as JSON.
- `apply --scores-file <json>` writes the line, the rationale and the label to the forge and the score to the queue.
- `verify` checks every Pareto line against the formula.
