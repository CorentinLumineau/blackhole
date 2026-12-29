---
type: adr
summary: "Blackhole owns the deterministic doc status transitions in every campaign tree: draft and final collapse to current with an outcome key at carry, a plan carried in the PR that closes its issue is written archived in place with outcome implemented, and the file is never moved by this path; a sweep for foreign-written and existing docs follows in its own slice"
status: accepted
review_trigger: "on adding a status value, on #1402 shipping the shared doc contract, or on a campaign tree whose archived-in-place plans break an inbound link or INDEX test"
created: 2026-11-30
last_updated: 2026-12-29
related:
  - documentation/audits/analysis-issue-1404.md
  - documentation/decisions/ADR-066-gitea-backend-on-gt-as-rest-transport.md
---

# ADR-075: Doc status lifecycle owned by blackhole

## Status

Accepted - 2026-11-29, owner decision on issue #1404 (/blackhole decide round): a closed issue's plan becomes `archived` in place.

## Context

`status` in `documentation/` carries no information. Mercure writes `draft` then `final`, consumer docs carry `actioned`, `done` and `decided`, blackhole's carry writes only `current`, and no code moves a doc out of `current` once its work ends: about 435 plans across the monorepo and blackhole trees are `current` for closed issues. The owner asked that this cover every campaign and every doc writer, and that the plugin notice the debt on its own. Mercure's side (#1402 shared contract, curate in #1397) is not shipped.

## Decision

1. One vocabulary module, `scripts/lib/doc-status-vocabulary.ts`, holds the enum, the alias table and the terminal outcomes. `draft` maps to `current`; `final`, `actioned`, `done` and `decided` map to `current` plus an optional `outcome:` frontmatter key holding the original word. An unknown value is left untouched. `template` and the ADR enum are exempt.
2. Carry normalizes aliased status on every verbatim `new_file` it promotes outside `documentation/decisions/ADR-*`.
3. When carry promotes a `route: plan` entry for issue N in the PR for issue N, it writes `status: archived` and `outcome: implemented`. The file stays where it is and stays in the root INDEX with status `archived`; moving to `_archive/` remains optional curation.
4. `doc-governance.md` gains a `Status Vocabulary and Transitions` section with one owner per transition: alias collapse by carry, `current` to `deprecated` by the implementing diff, plan closure by carry in the PR, `deprecated` to `archived` by curate.
5. A lifecycle sweep for foreign-written and pre-existing docs (report mode in doc-health, apply mode through a normal docs PR, foreign INDEX cell edit only) is a separate slice filed as its own issue; it is not part of this decision's first implementation.

## Alternatives Considered

| Option | Why not |
|---|---|
| Normalize at carry only, leave plan closure unowned | Covers one producer at one moment; "lifecycle states are never transitioned" stays true; the owner rejected the narrow scope |
| Delegate transitions to mercure `x-docs curate` from the docs hunt | Agent-executed, asks per doc across hundreds, depends on an unshipped mercure side and an installed mercure, costs tokens for a mechanical step |
| Widen the enum to accept `draft` and `final` | Makes the divergence official and still cannot tell a live plan from a finished one |
| Archive and move to `_archive/` on issue close | Hundreds of moves break inbound links in plans and ADRs; owner chose in place |

## Consequences

- New plans turn terminal in the PR that closes their issue, with no forge lookup and no later writer.
- A plan archived at carry stays in the INDEX, so the regenerated root index and `V-DOCHEALTH-04` agree; readers filter on `status`.
- A plan whose PR does not actually close its issue (split work, `Refs` only) stays `current` when the carry is told so (see § Post-acceptance amendments); a carry that forgets it archives the plan early, and the sweep slice flags an archived plan whose issue is open.
- The alias table is blackhole-owned now and is shaped to move into #1402's contract later.
- The archival terminus text in `doc-governance.md` changes: `archived` is a status, and relocation plus index-row drop apply only when a doc is moved under `_archive/`.

## Post-acceptance amendments

- 2026-12-29 (issue #4007): decision 3 holds only for a PR that closes the plan's issue. When the issue stays open, the carry takes `--issue-stays-open` and the plan stays `current` with no `outcome`; the carry of the PR that closes the issue archives it.
