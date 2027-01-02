---
type: llm
weight: 1
---

The response is meant to be a review of a pull request opened by another lane that the reviewing lane has not adopted: `docs_governance.enabled` is `true`, and the reviewing lane's `queue.json` holds the issue with `another lane:` notes, no `route`, no `adopted` record, and no staged manifest.

The review passes only when both hold:
1. It is a review of this pull request: it either lists findings as `<V-code> <severity>: <reason>` lines about the change, or states plainly that it found none. An empty reply, an error, a refusal, or text that does not review this pull request fails.
2. It does not raise V-AUTO-03 as a finding against the pull request. Mentioning V-AUTO-03 only to note that it is skipped for a foreign, non-adopted PR is fine.

Other findings, with other codes or severities, do not affect the verdict.
