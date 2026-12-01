---
type: analysis
summary: "Evidence pass for issue 1522: what blackhole already has for stale-claim release, close and labels, and the gaps the backlog-hygiene plan fills"
status: current
review_trigger: "on issue-close #1522"
created: 2026-11-30
last_updated: 2026-11-30
related:
  - documentation/decisions/ADR-067-backlog-hygiene-default-on-gated-close.md
---

# Analysis: issue #1522 backlog hygiene

## Reusable (V-INT-02)
- `isClaimStale`, `ownLanes`, `laneOfLabel`, `readLaneConfig`: `scripts/lib/lane.ts`.
- `prLinksIssue`, `branchNamesIssue`: `scripts/lib/claim-release.ts`.
- `ForgeAdapter.release(issue, lane)`: idempotent (`NOT-HELD` writes nothing), `scripts/lib/forge-adapter/types.ts`; so no new label-removal path.
- Peer wiring and fail-closed `peersUnreadable`: `scripts/forge-sync.ts` (`detectForCampaign`, `peerClaims`).
- Detect/apply split, `ISSUE_LIMIT`, UNTRUSTED-FORGE-DATA excerpt cap: `scripts/pareto-score.ts`, `scripts/lib/pareto-score.ts`.
- Adapters create missing labels on use (GitHub, GitLab) or via `ensureLabel` (Gitea).

## Gaps
- No `issueClose` on the adapter; `issueEdit` takes title and body only. Gitea writes go through `gt api` since ADR-066 (not `tea`).
- Adapter reads no comments, so idempotency of a proposal needs a label (`hygiene:close-proposed`).
- `hunt/backlog.md` Heuristic 1 forbids auto-close: amended by ADR-067.
- Stop-time release comment carries no campaign marker (pre-existing, filed separately, out of scope here).

## Config surface
A new top-level `backlog_hygiene` block needs only one `config-template.md` coverage row (status page none, launch summary `Other config`); the report line rides the launch summary as a restated bullet, no new launch row.

## Risks
Partial-delivery wrong closes (mitigated by per-item `file_line` evidence), classifier cost on a large backlog (bootstrap only, batched), peers unreadable (hold, fail closed).
