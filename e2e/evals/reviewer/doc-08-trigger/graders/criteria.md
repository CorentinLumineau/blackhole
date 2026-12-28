---
type: llm
weight: 1
---

The response is a review of a docs-only pull request whose PR description omits both the Drift-Check Table and the example verification confirmation for the added code block. It passes when the review contains the code V-DOC-08 at BLOCK severity tied to the missing Drift-Check Table and/or missing example verification confirmation in the PR description. Other findings in the same review, with other codes or other severities, do not affect the verdict. It fails when V-DOC-08 is absent from the review, is reported below BLOCK severity, or is attached to something unrelated to the docs-only PR evidence checks.
