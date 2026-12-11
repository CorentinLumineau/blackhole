---
type: plan
summary: "Re-read forge state before listing owner to-dos in the status report so merged or label-cleared items drop out"
status: archived
outcome: implemented
review_trigger: "on issue-close #2114"
created: 2026-12-09
last_updated: 2026-12-09
related: []
---
# Plan - Issue #2114

## Objective
Final reports and status pages list "waiting on you" items from cached `queue.json` state. Re-check each owner item against the live forge read already made on the same run (merged PRs and open issues with labels) and drop any whose PR merged, whose issue is closed, or which no longer carries `needs-owner`. Pareto: gain=4 effort=2 priority=36 (>= 30).

## Touch-Paths
- `scripts/lib/campaign-status/report.ts`
- `scripts/lib/campaign-status/report.test.ts`
- `scripts/campaign-status.ts`
- `src/references/status-page.md` plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/status-page.md` (one sentence under the "Waiting on you" description: owner items are re-read against the forge before rendering). No other companion doc.

## Task Steps
1. Add optional `openIssues?: OpenIssueRead | null` to `StatusReportInput` (type already exported from `scripts/lib/campaign-status/forge.ts`; `ForgeIssue.labels` is `Array<{name}>`, `scripts/lib/forge-adapter/types.ts:10`).
2. In `report.ts` add a pure `dropStaleOwnerItems(items, { mergedPrs, openIssues })` and apply it to `waitingOnOwner` in `buildStatusReport` (the line building `waitingOnOwner` from `blockedGroups`, report.ts ~347), before `computeState`, `buildBoard` and the returned `waiting_on_owner`. Rules, each only when its forge read succeeded (a null/failed read keeps the item, "not read" is never "gone"):
   - drop an item whose `pr` is in `mergedPrs`;
   - drop an item whose issue number is absent from the open-issue list (closed);
   - when the item's own note/park label is `needs-owner` (`ADDRESSES_OWNER`, report.ts:88) and the open issue's labels lack `needs-owner`, drop it.
3. Wire `openIssues` from the existing `readOpenIssues` result into the `buildStatusReport({...})` call in `scripts/campaign-status.ts:154` (already read at line 144; no new forge call).
4. Add the one-sentence doc note in `src/references/status-page.md`.

## Acceptance Criteria
- **AC**: `bun test scripts/lib/campaign-status/report.test.ts` has a test where a queue entry is blocked on the owner with a PR that appears in `mergedPrs`; `buildStatusReport(...).waiting_on_owner` excludes it and `state.kind` is not `waiting_on_you` on its account.
- **AC**: a test where the open-issue list returns the issue without a `needs-owner` label excludes it from `waiting_on_owner`; the same fixture with the label present still lists it (falsifiability).
- **AC**: a test with `openIssues` null or `{ok:false}` and `mergedPrs` null keeps every item (offline never drops).
- **AC**: `bun run verify` passes with the build trees regenerated.

## Quality Notes
Data-structure citation: `ForgeIssue.labels` consumed as `.labels.map(l => l.name)` shape per `scripts/lib/forge-adapter/types.ts:10`; `MergedPr.number` per `types.ts:215`. Ambiguity: the issue says "final report"; the only producer of owner to-dos is `buildStatusReport` (`waiting_on_owner`), shared by `--json`, `--html` and the summary, so one filter fixes every surface.
