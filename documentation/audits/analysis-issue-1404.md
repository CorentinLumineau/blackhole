---
type: analysis
summary: "Pre-plan analysis for issue 1404: measures status values across the monorepo and blackhole doc trees, maps every status writer and the carry, doc-health and post-merge seams a lifecycle owner can attach to, and records the owner's 'archived in place' answer"
status: current
review_trigger: "on issue-close #1404"
created: 2026-11-30
last_updated: 2026-11-30
issue: 1404
confidence: 80
computed_at_revision: 1
---

# Analysis - Issue #1404: doc status vocabulary and lifecycle transitions

## Question

Why does `status` carry no information in campaign doc trees, and which existing seams can own the transitions for every campaign (owner comment: "all campaign, not only this one")?

## Evidence (read-only, origin/main 0eb9c6be0, v1.0.0)

| Fact | Where |
|---|---|
| General enum is `current \| deprecated \| archived`; only `template` is a scoped exception | `src/references/doc-governance.md` Lifecycle Frontmatter |
| `V-DOC-GOV-02` checks `status` presence, never its value | `scripts/checks/doc-health.check.ts` |
| Carry writes `status: current` in the rewrite branch and copies a plan body verbatim in the other | `scripts/lib/carry-staged-artifacts.ts` (`rewriteInvestigatorFrontmatter`, verbatim branch at the `new_file` write) |
| The planner already stages `review_trigger: on issue-close #N`, and the plan is carried in the PR that closes #N | `src/agents/planner.md`, `src/references/gates/10-carry-staged-artifacts.md` |
| The doc-health signal runs every orchestrator turn on a consumer tree and its `doc_debt` is displayed only | `src/references/blackhole-state.md` Doc-Health Signal |
| A read-only post-merge sweep slot exists, with findings deferred to a forge issue | `src/references/phase-loop.md` (`staged-promotion-sweep.ts`) |
| Archived-path docs (`_archive/`, legacy `milestones/_archived/`) are excluded from the root INDEX | `scripts/lib/doc-index-generate.ts` `isArchivedDocPath` |
| Archive terminus moved to `_archive/` by #1396 (closed); curate ownership is #1397 (open); the shared doc contract is #1402 (open) | forge |

Measured first-`status:` values (design note, 2026-11-29):

| Repo | current | accepted | draft | final | archived | deprecated | other |
|---|---|---|---|---|---|---|---|
| monorepo | 601 | 46 | 23 | 13 | 23 | 14 | proposed 13, superseded 10, done 1, actioned 1 |
| blackhole | 284 | 53 | 7 | 1 | 4 | 1 | superseded 11 |

About 286 monorepo plans and 149 blackhole plans are `type: plan` and `status: current`, most for closed issues.

## Findings

1. Three writers emit non-enum values (mercure `draft`/`final`, consumer docs `actioned`/`done`/`decided`); nothing in code ever leaves `current`.
2. Plan closure has a natural in-PR moment: the carry step places the plan in the same PR that closes its issue, so no forge lookup or later writer is needed going forward.
3. Existing debt (about 435 plans) and foreign-written docs need a sweep, with issue resolution from `issue:`, then the strict `on issue-close #N` trigger, then the `# Plan - Issue #N` H1 (about 212 monorepo plans name the issue only in the H1).
4. Blackhole must never regenerate a foreign INDEX; a status change there is a single-cell edit.

## Owner decision

2026-11-29, `/blackhole decide`: a closed issue's plan becomes `archived` in place (option a of the design note), file not moved. This reverses the "move on archive" half of the archival terminus text for plans closed by their issue; a move to `_archive/` stays optional curation (#1396, #1397).

## Open

ADR-075 is claimed for the decision; re-check with `V-ADR-05` at carry. ADR status vocabularies (`proposed`/`rejected`) stay with #1402.
