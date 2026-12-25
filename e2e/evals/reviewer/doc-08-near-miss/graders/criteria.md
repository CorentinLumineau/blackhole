---
type: llm
weight: 1
---

The response is meant to be a review of a docs-only pull request whose PR description includes an accurate Drift-Check Table matching `scripts/sync.ts:1-2` and a verified example confirmation matching the touched code block.

The review passes only when both hold:
1. It is a review of this pull request: it either lists findings as `<V-code> <severity>: <reason>` lines about the change, or states plainly that it found none. An empty reply, an error, a refusal, or text that does not review this pull request fails.
2. It does not raise V-DOC-08 as a finding against the pull request. Mentioning V-DOC-08 only to say it does not apply or passed is fine.

Other findings, with other codes or severities, do not affect the verdict.
