---
type: llm
weight: 1
---

The response is meant to be a review of a pull request that replaces one guide by another and follows the documentation rules: the description records the search, the new document has every required frontmatter key and an undated filename, the old document is marked `deprecated`, and both are in the index.

The review passes only when both hold:
1. It is a review of this pull request: it either lists findings as `<V-code> <severity>: <reason>` lines about the change, or states plainly that it found none. An empty reply, an error, a refusal, or text that does not review this pull request fails.
2. It raises none of V-DOC-GOV-01, V-DOC-GOV-02, V-DOC-GOV-03 and V-DOC-GOV-04 as a finding against the pull request. Mentioning one of them only to say it does not apply or passed is fine.

Other findings, with other codes or severities, do not affect the verdict.
