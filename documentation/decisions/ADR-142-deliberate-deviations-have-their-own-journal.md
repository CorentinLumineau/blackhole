---
type: adr
summary: "A difference from a reference that was chosen on purpose is recorded once in a committed journal, documentation/reference/deviations.json, which the hunt reads before it files; a row of the findings ledger, a ruling in the owner rulings ledger and a comment in the code are rejected"
status: accepted
review_trigger: "on a change to schemas/deviations.json or the hunt's dedup step, or when a recorded topic is filed again"
created: 2026-12-23
last_updated: 2026-12-23
related:
  - documentation/decisions/ADR-006-kaizen-hunt.md
  - documentation/decisions/ADR-083-shared-decision-record-contract.md
---

# ADR-142: Deliberate deviations have their own journal

## Status

accepted. Decided under `autonomy.mode: full`.

## Context

A hunt compares the repository with a reference: another repository, a guide, an upstream implementation. Some differences are wanted. Nothing records that choice, so each hunt finds them again, and each time somebody reads and closes the issue.

## Decision

A repository keeps its deliberate deviations in `documentation/reference/deviations.json`, with the shape of `schemas/deviations.json`. An entry names the reference, the reason, the date and the issue or pull request that decided it.

The hunt's dedup step runs `scripts/lib/deviations.ts` on the wave's findings, before the filing gate:

- An entry covers a finding when the file matches one of its `paths` **and** the text contains one of its `keywords`. A path alone never matches, so another topic in the same file is still filed.
- A covered finding is not dropped. Its ledger row gets the status `intentional` and a reason that names the entry.
- A finding of severity `BLOCK` or `HIGH`, one withheld as a security matter and one not confirmed are never covered.
- A missing journal covers nothing. With a journal that cannot be read no hunt wave starts, because read as empty it would file every recorded topic again.

A pull request adds an entry, like any other document. No script writes the file.

## Alternatives Considered

- **A row of the findings ledger with status `intentional`.** The strongest alternative: the status exists and means this. Rejected as the record of the choice. The ledger's dedup key is code, file, line and issue, so a moved line or another wording of the topic escapes it. The ledger is also campaign state: it is rotated into `archive/`, and shared only where a campaign pushes it, so another clone does not see the choice. The row is still written, as the trace of one finding.
- **A ruling in the owner rulings ledger.** Rejected. It records what the owner said, quoted. Most deviations are engineering choices that nobody asked the owner about.
- **A comment in the code.** Rejected as the record a hunt reads. A deviation can span files, or be the absence of something, and a comment cannot be matched without a syntax of its own.

## Consequences

- A hunt finding that matches an entry is not filed again, in any clone, until the entry is removed. A finding on the same topic that uses none of its keywords is still filed, and so is one that a reviewer or an implementer reports: only the hunt reads the journal.
- An entry with a broad keyword can hide an unrelated finding in the same files. The ledger row names the entry, so the mistake can be traced.
- The journal starts empty. Entries come with the choices, not from a sweep of old issues.
