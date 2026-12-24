---
type: plan
summary: "A pull request that waits on the owner is on the status page of every forge, with or without a link"
status: archived
outcome: implemented
review_trigger: "on issue-close #3180"
created: 2026-12-24
last_updated: 2026-12-24
issue: "#3180"
track: quick
supersedes_adr: null
---

# Plan - Issue #3180

## Objective
The status page tells the owner that a pull request waits for them, whatever the forge.

## Touch-Paths
- `scripts/lib/campaign-status/report.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/lib/campaign-status/html.ts`
- `scripts/lib/campaign-status/report.test.ts`
- `scripts/lib/campaign-status/html.test.ts`
- `src/references/coordinator-dashboard.md`
- `documentation/reviews/visual-evidence/issue-3180/` (the captures)
- `documentation/reference/decision-log.md` (the decision records)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`coordinator-dashboard.md`, row `ready_to_merge`: an item without a link stays, with `pr_url` null.

## Root cause
`readyToMerge` decides whether a pull request waits on the owner and builds its link in the same loop, and skips the item when there is no link. The rule behind it is right (never show a guessed link), but it was put on the item instead of on the link. The state, the board and the moves read this list.

- **Chosen**: `pr_url` is null when no link can be built, as `waiting_on_owner` already does. The page shows the number as plain text.
- **Rejected**: build GitLab links. It repairs GitLab only; an unknown Gitea host and an unusual repository name still lose the item. `repoWebUrl` leaves GitLab out on purpose, for all links of the page.

## UI
No new element and no new layout. A row that GitHub campaigns already have appears on the other forges, without its two links.

## UI Interpretation Gate

### Owner said
Nothing: the improvement hunt found this and wrote the issue. The issue says: "On GitLab, and on Gitea when the host is unknown, the status page never tells the owner that a pull request waits for them." and "without a link, the number is plain text."

### I interpreted
The section "Waiting on you" shows the same row as on GitHub. The number is text, not a link:

```
GitHub   Waiting on you   #5 (link)   held for you (security)
GitLab   Waiting on you   #5          held for you (security)
```

No new element, no new layout, no message about the missing link.

### Open ambiguities
None that changes the page. The alternative was to build GitLab links; it is rejected above.

Decided by the agent with the recommended option (`decisions.resolve: recommended`; this gate is not owner-gated). The owner has not looked at it. This section was written after the code, when the review asked for it.

## Task Breakdown
- [ ] **Spec first**: the three specs that expect an empty list expect the item with a null link; the state and the moves for GitLab equal those for GitHub; the page shows the row without a link. — **AC**: they fail before the change.
- [ ] **Change**: `readyToMerge`, the type, the reader in `html.ts`, the document. — **AC**: typecheck passes; no `href` is written for a null link.
- [ ] **Proof**: the page of one GitLab queue before and after, at 1280 px.
