---
type: plan
summary: "The forge adapter index exports only what is imported from it, and runGtText is gone"
status: archived
outcome: implemented
review_trigger: "on issue-close #3173"
created: 2026-12-24
last_updated: 2026-12-24
issue: "#3173"
track: quick
supersedes_adr: null
---

# Plan - Issue #3173

## Objective
`forge-adapter/index.ts` offers the adapter and nothing beside it.

## Touch-Paths
- `scripts/lib/forge-adapter/index.ts`
- `scripts/lib/forge-adapter/gt-cli.ts`
- `scripts/lib/forge-adapter/gt-cli.test.ts`
- `documentation/reference/decision-log.md` (the decision records)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Scope Amendments
- 2026-12-24 — widen — `documentation/decisions/ADR-066-gitea-backend-on-gt-as-rest-transport.md` — its first decision lists `runGtText` among the exports of `gt-cli.ts`.

## Documentation Impact
ADR-066, decision 1, lists the exports of `gt-cli.ts`: `runGtText` leaves that list. No protocol text names the others.

## Approach
- **Chosen**: remove the export lines without an importer, and `runGtText` with its spec.
- **Rejected**: keep them as the public surface of the adapter. The callers of a raw runner already import it from its own file, and a runner next to the adapter invites a call that works for one forge only.

## Task Breakdown
- [ ] **Remove**: the three runner lines, the re-exports of `createGiteaAdapter` and `createGitLabAdapter`, unused types, `runGtText` and its spec. — **AC**: a search finds no importer of a removed name, typecheck and build pass, and the other `gt` specs pass unchanged.
