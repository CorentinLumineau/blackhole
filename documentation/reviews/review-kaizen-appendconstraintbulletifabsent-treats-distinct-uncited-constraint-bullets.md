---
type: review
summary: "Review artifact for issue #3847 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-28
last_updated: 2026-12-28
issue: 3847
---

# Review: `antigravity/issue-3847` (66a251f)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #3857, branch `antigravity/issue-3847`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 0 BLOCK/WARN row(s) for issue #3847, 2 deferred |

## Findings

_No BLOCK/WARN findings at merge-readiness._


### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/lib/carry-markdown.ts:85` | V-PARETO-02 | WARN | activeConstraintsBullets keeps only the first line of each bullet, so a cited bullet with its citation on a continuation line is never recognised: it is re-appended and the sweep reports it uncarried. Input: the real staged fragments for issues 677 `(ADR-026)` and 719 `(ADR-034)`, and 450 `(ADR-023)` reflowed in ARCHITECTURE.md, all read not-carried although the citation is in the file. Behaviour is identical on origin/main and head. Worth a separate issue. | #3904 |
| 2 | `scripts/lib/carry-markdown.ts:97` | V-PARETO-02 | WARN | An uncited fragment that is not a single `- ` line is now appended on every carry and never reads as carried, so the pre-merge gate would keep reporting it uncarried. Input: `- New rule that wraps\n  onto a second line` on a section holding only cited bullets: origin/main gives append then skip, head gives append then append. The same happens for two bullets, a sub-bullet, `* ` or no marker, and an empty fragment. These are off-contract inputs (a citation is mandatory), and it fails closed. | #3904 |
