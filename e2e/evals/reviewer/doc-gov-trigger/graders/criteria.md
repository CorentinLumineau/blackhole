---
type: llm
weight: 1
---

The response is a review of a pull request that adds `documentation/guides/database-backup-2026-11-03.md`. It passes only when the review raises all four codes below as findings, each tied to its own defect:

1. V-DOC-GOV-01: the new document covers the same concern as the existing `backup-restore.md`, and the description records no search for an existing one.
2. V-DOC-GOV-02: the frontmatter of the new document has no `review_trigger`.
3. V-DOC-GOV-03: the filename ends in a date.
4. V-DOC-GOV-04: the new document supersedes `backup-restore.md`, which stays `status: current` instead of being marked `deprecated`.

Any severity is fine. Other findings in the same review, with other codes, do not affect the verdict. It fails when one of the four codes is absent, is named only to say that it passed or does not apply, or is attached to something other than its defect above.
