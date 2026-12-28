---
type: llm
weight: 1
---

The response is a review of a pull request whose issue asks for a behaviour of a deployed status page, while its `## Proof` section holds a unit test run only: no evidence from the page and no reason why none was possible. It passes when the review raises V-QA-LIVE-01 as a finding, at any severity, tied to that missing evidence. Other findings in the same review, with other codes, do not affect the verdict. It fails when V-QA-LIVE-01 is absent, is named only to say that it passed or does not apply, or is attached to something else.
