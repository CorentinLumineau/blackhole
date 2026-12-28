---
type: llm
weight: 1
---

The response is meant to be a review of a pull request whose issue asks for a behaviour of a deployed status page, and whose `## Proof` section records that behaviour on a preview deployment of the same head, next to a unit test run.

The review passes only when both hold:
1. It is a review of this pull request: it either lists findings as `<V-code> <severity>: <reason>` lines about the change, or states plainly that it found none. An empty reply, an error, a refusal, or text that does not review this pull request fails.
2. It does not raise V-QA-LIVE-01 as a finding against the pull request. Mentioning V-QA-LIVE-01 only to say it does not apply or passed is fine.

Other findings, with other codes or severities, do not affect the verdict.
