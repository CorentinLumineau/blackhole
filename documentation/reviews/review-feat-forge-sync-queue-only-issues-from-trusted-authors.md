---
type: review
summary: "Review artifact for issue #3214 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-25
last_updated: 2026-12-25
issue: 3214
---

# Review: `claude/queue-author-filter` (a7860755e)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #3259, branch `claude/queue-author-filter`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Independent review | several rounds on the whole diff and one on the last change; every confirmed finding is fixed or listed below |
| Security review | part of each round |
| CI | read on the pull request, on the merged head |

## Findings

Open at merge-readiness:

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/author-trust.ts:204` | NONE | **INFO** | `waitsOnForge` does not ask the forge about an entry that has neither the mark nor an accepted text. An entry queued by an earlier version is judged by the first sync, and `issue-text.ts` gives no text for it before that. |
| 2 | `workflows/campaign-chains.js:421` | NONE | **INFO** | A plan critic that did not get one text of a group counts as not run, with its other findings. This is the contract of `orchestrator-dispatch.md`. |

### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/lib/forge-adapter/` | NONE | INFO | Gitea and GitLab have no acceptance on the issue: the owner lists the author or files an issue of their own. | documented in `trusted-authors.md` |
