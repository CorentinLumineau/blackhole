---
type: adr
summary: "Every named exception to a check has a row in one register, with who approved it and the last day it holds; verify fails on a missing or past one and the campaign files an issue; two fields on each entry in code, a V-code row and an exemption without an end date are rejected"
status: accepted
review_trigger: "on a change to scripts/lib/exceptions.ts or its register, on a new kind of exemption list, or when the migrated rows end on 2027-03-23"
created: 2026-12-23
last_updated: 2026-12-23
related:
  - documentation/decisions/ADR-135-tiered-behavioural-eval-harness.md
---

# ADR-141: Exceptions carry an approver and an end date

## Status

accepted. Decided under `autonomy.mode: full`.

## Context

Checks accept named exceptions: a file that may hold a pattern, a V-code whose severity may differ. Nothing records who accepted one or for how long, so an exception made for a week stays for good.

## Decision

**An exception** is an entry that lets one named file, code or item pass a check that would refuse it, and that a change to this repository could make unnecessary.

Not an exception:

- **The module a rule designates.** The forge command line may be called from one module per forge, and two modules implement the atomic write.
- **What a check never reads.** Old audit snapshots are out of the scope of the audit conformance check.
- **A list with its own ratchet.** The entries of `e2e/coverage-baseline.json` may only go away, and the exemptions of `fixtures/evals/coverage-map.json` have closed reasons and a budget.
- **A fact about something outside this repository.** Examples are the ADR numbers of another repository and cited paths that a consumer owns.

A judgment is recorded here because the owner may overrule it: `SCRIPT_TIER_ROUTES` says at which tier a script is tested, so it is no exception.

Each exception has one row in `scripts/lib/exceptions-register.json`: its list, its key, `approved-by` and `until`, the last day it holds, in UTC. `verify` fails (`V-EXCEPT-01`) on:

- a row without an approver or a real date, or past its date;
- an entry without a row, and a row without an entry;
- a filled list with the name of a baseline that is neither registered nor named in `not_exceptions` with a reason. A list is known by its file and its name.

The campaign runs `scripts/lib/exceptions.ts`, which files one issue for each list and end date that has passed.

**Migration.** Nobody approved the 38 entries that were there. Their rows say `approved-by: migration` and end on 2027-03-23, 90 days after this decision. No migration row can end later. An agent does not write another approver; a person does.

## Alternatives Considered

- **Two fields on each entry in the code.** The strongest alternative: the approval stands next to the exception. Rejected. The lists have different shapes, plain strings and sets included, and each check would need its own reading of the fields.
- **A row in the V-code table.** Rejected for now. `V-EXCEPT-01` is the id of a check, like `V-LINK-01`. No reviewer cites it, and a table row needs a fixture, a coverage row and a scenario.
- **An exception without an end date, marked permanent.** Rejected. A person can set a date far away, and then somebody has decided it.

## Consequences

- On 2027-03-24 `verify` fails for everyone unless a person has approved or removed each migrated row. The campaign files the issues on that day, five of them, one per list.
- Adding an exception takes a second edit, in the register.
- A list whose name does not look like a baseline is not found. Review catches it, as for the rule on new baselines.
