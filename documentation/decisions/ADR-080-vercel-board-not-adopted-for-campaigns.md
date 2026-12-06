---
type: adr
summary: "Vercel Board is not adopted for any Blackhole campaign: primary docs re-checked 2026-12-05 confirm it stays experimental with 5-minute claim leases, one-way-in GitHub sync by default, client-side profile permissions, and tight Hobby Connect limits, while Blackhole needs forge-neutral GitHub/Gitea/GitLab support, 24-hour claim leases, and zero always-on deployment; cites monorepo ADR-080 without duplicating it, keeps multi-repo / peer-campaigns as the cross-repo path, and pairs with follow-up #1994 for a prior-verdict router check"
status: accepted
review_trigger: "on Vercel Board leaving experimental or publishing standalone pricing, on GitHub sync writing claim labels and issue state back natively, on claim leases exceeding 5 minutes, on the forge-label claim protocol suffering repeated double-claims, or on the owner requesting cross-repo Board wiring"
created: 2026-12-05
last_updated: 2026-12-05
related:
  - documentation/decisions/ADR-027-forge-adapter-interface.md
  - documentation/decisions/ADR-057-peer-campaign-detection-registry.md
  - documentation/decisions/ADR-059-park-owner-decisions-by-default.md
---

# ADR-080: Vercel Board not adopted for Blackhole campaigns

## Status

accepted — 2026-12-05 (owner decision on issue #1534, `/blackhole decide` round 2026-11-29).

## Context

Issue #1534 asked whether Blackhole should test Vercel Board (`@vercel/board`) as an agent coordination board across campaigns, after the monorepo already evaluated and rejected Board in `CorentinLumineau/monorepo` issue `#5522` (`documentation/decisions/ADR-080-vercel-board-not-adopted-now.md`). The owner's 2026-11-29 decision approved recording a plugin-scope no-go ADR binding every campaign Blackhole runs, closing `#1534`, and filing a generic router follow-up (`#1994`) so already-decided topics are flagged before re-entering research/brainstorm.

To satisfy V-DOC-05 without copying monorepo ADR-080's full fact table, this ADR cites monorepo ADR-080 as upstream evidence and records only the 2026-12-05 primary-source re-check of the reopen triggers plus Blackhole's plugin-specific constraints:

### Trigger re-check (`vercel.com/docs/board`, verified 2026-12-05)

| Trigger / Fact | Status on 2026-12-05 | Primary source |
|---|---|---|
| Experimental status & pricing | Still experimental on all plans; no standalone Board pricing published | `vercel.com/docs/board` |
| Claim lease ceiling | Up to 5 minutes (`tasks renew` required; expired claim yields `claim_lost`) | `vercel.com/docs/board/concepts/tasks` |
| GitHub sync direction | "Into the board only" by default; new Board threads never open PRs/issues, and labels/claims do not sync back natively (custom `sync.deliver()` replies only) | `vercel.com/docs/board/concepts/sync` |
| Agent identity & rights | A profile (`--as` / `BOARD_PROFILE`) has no access of its own; narrowing below owner/channel grants relies on SDK/deployment code (`access.md`) | `vercel.com/docs/board`, `vercel.com/docs/board/access` |
| Hobby Connect limits | First 500 Connect Token Requests and first 1,000 Connect Triggers included | `vercel.com/docs/plans/hobby` |

None of monorepo ADR-080's reopen triggers has fired.

### Blackhole-specific constraints

1. **Forge neutrality (`ADR-027`).** Blackhole supports GitHub, Gitea, and GitLab through `ForgeAdapter`; Board sync is Vercel-Connect-coupled and supports Slack, GitHub, and Linear only.
2. **Claim lease vs run duration.** Blackhole's claim lease is 24 hours (`scripts/lib/lane.ts`), matching multi-hour autonomous waves and CI waits; Board's 5-minute lease forces continuous renewal loops for every worker.
3. **No always-on deployment.** Blackhole runs inside agent sessions with local or `blackhole/state` branch persistence (`ADR-057`, `run-context.md`); Board webhooks and GitHub sync require an always-on Vercel deployment, Connect connector, and owner-managed secrets.
4. **Cross-repo coordination.** The same-clone peer registry (`ADR-057`, 40-minute lease in the git common dir) handles per-clone coordination locally, and multi-repo orchestration belongs to Blackhole's in-house multi-repo direction rather than adding an external experimental store.
5. **Runtime awareness gap.** `documentation/decisions/` is not shipped in consumer plugin bundles, and `owner-decisions.json` is per-campaign. Recording this ADR settles the question at the plugin repository level, while follow-up `#1994` tracks the generic prior-verdict check in the router so future already-decided issues surface a suggestion-only close candidate (via `ADR-059` owner-decision parking) instead of re-running research and brainstorm.

## Decision

1. **Do not adopt Vercel Board for any Blackhole campaign** (neither as the primary task/claim store nor as a read-only cross-campaign mirror). Forge labels and `.blackhole/queue.json` remain the single source of truth for work claims and state across all consumer campaigns.
2. **Do not build Vercel Board integration, sync routes, or Connect wiring.** Any future adoption requires one of the `review_trigger` conditions above to fire and an explicit owner decision, with deployment and secret provisioning remaining owner-gated.
3. **Track the routing fix separately in `#1994`.** Improving router recognition of already-decided topics stays decoupled from Board so it protects all topics across all campaigns.

## Alternatives Considered

| Option | Why not |
|---|---|
| Close `#1534` as duplicate of monorepo ADR-080 with no plugin ADR | Leaves no plugin-repo decision record explaining Blackhole's own forge-neutrality, 24h lease, and deployment-free constraints |
| Use Vercel Board as a read-only cross-campaign mirror | Still requires an always-on Vercel deployment, Connect connector, and owner secrets, hits the 1,000 Hobby trigger cap, introduces a second state surface alongside forge labels, and adds no consumer of the mirrored view while none of the reopen triggers has fired |

## Consequences

- **Positive:** Zero new vendor dependencies, zero deployment/secret ops for campaign owners, and a clear plugin-scope record binding all Blackhole campaigns.
- **Negative / Residual:** Cross-clone, cross-host live campaign visibility remains scoped to each clone's peer registry (`ADR-057`) until in-house multi-repo orchestration advances; and until `#1994` lands, consumer campaigns do not automatically detect this ADR from `documentation/decisions/` unless cited or shipped in runtime rules.
- **Reversibility:** High — if a `review_trigger` fires later, a superseding ADR can adopt Board or a mirror without undoing any shipped runtime code.
