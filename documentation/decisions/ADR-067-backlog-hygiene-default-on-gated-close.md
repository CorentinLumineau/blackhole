---
type: adr
summary: "Backlog hygiene runs in every campaign at bootstrap: releases own-lane stale claims through ForgeAdapter.release, closes done or duplicate issues by default after cited evidence and two failed refutations (close_mode propose or off per repo), and adds kind and app labels; supersedes the hunt's never-auto-close line"
status: accepted
review_trigger: "on a wrong-close report, or on adding multi-repo campaign.repos[]"
created: 2026-11-30
last_updated: 2026-11-30
related:
  - documentation/decisions/ADR-027-forge-adapter-interface.md
  - documentation/decisions/ADR-066-gitea-backend-on-gt-as-rest-transport.md
---

# ADR-067: Backlog hygiene on every run, closes active by default behind a gate

## Status
Accepted - 2026-11-30. Owner approved the concept on 2026-11-29 (issue #1522 comment): "closes active by default (evidence + two failed refutations, reversible, propose-only per repo available)". ADR slot 062 stays reserved by the unmerged multi-repo branch `origin/blackhole/issue-1372`.

## Context
A dirty backlog is re-ranked every run: on 2026-11-25 a consumer had 106 open issues, 30 with a stale `in-progress:claude`, 57 unscored, some already delivered. `forge-sync` leases out only other lanes' stale claims (`scripts/lib/forge-sync.ts`); the stop-time release covers queue issues only (`scripts/lib/claim-release.ts`); no adapter method closes an issue; `hunt/backlog.md` Heuristic 1 says duplicates are never auto-closed. The owner asked for the behaviour in every campaign, not one repo.

## Decision
1. One pass in Phase 0, after the forge sync and before the Pareto re-score, as pure `scripts/lib/backlog-hygiene.ts` plus CLI `scripts/backlog-hygiene.ts` (detect/apply split of `pareto-score.ts`); `--dry-run` writes nothing.
2. Release: own-lane claims (`ownLanes`) only, when `isClaimStale`, no open linking PR, not `in-flight` here or in a live peer, peers readable (fail closed). The write is the existing `ForgeAdapter.release`.
3. Close: a classifier proposes, a pure gate decides. Admit only with typed evidence (merged PR plus a `file:line` per acceptance item, or the duplicate issue), two independent refutation attempts that both failed, and no tracking issue with open children or dependency dashboard. New `ForgeAdapter.issueClose`. `backlog_hygiene.close_mode` is `auto` (default), `propose` (marked comment plus `hygiene:close-proposed` label, no close) or `off`.
4. Labels: `kind/*` from the conventional title prefix, `app:*` only from `issue_labels.apps`; never guessed.
5. `hunt/backlog.md` Heuristic 1 becomes "never auto-close outside the backlog-hygiene close gate"; one gate decides every close.

## Alternatives Considered
| Option | Why not |
|---|---|
| Propose-only by default | The strongest case: a wrong "done" silently drops the undelivered part, and a bot closing in a repo it does not own is what makes owners uninstall it. Dismissed: the owner asked for closes twice, a close is reversible and carries its evidence, the gate requires per-item evidence, and `propose` is one config value away |
| Extend `forge-sync` and the `backlog` hunt | `forge-sync` writes nothing to the forge but leases (V-SOLID-01); the hunt is per band, kaizen-gated and capped, so it is not "every run" |
| Six-key config block from the design draft | Five switches nobody asked for (V-YAGNI-01) |

## Consequences
- Every consumer's first run after upgrade can close gated issues; `close_mode: propose` or `off` opts out per repo.
- A wrong close is visible (evidence comment) and undone by reopening.
- Known limit: branch activity without a PR is invisible to the stale predicate (the adapter lists no branches); the lease plus the PR and `in-flight` guards cover live work.
- The MCP channel cannot run adapter scripts, so there the pass reports would-do counts only.
