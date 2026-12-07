---
type: adr
summary: "The merged-PR cadence (every CADENCE_THRESHOLD merged PRs, on a time interval) is the primary release path; only count at the threshold or force may cut; manual bun run release is hotfix-only with [skip release] on its commit; the marketplace catalogs resolve the versioned commit on main, with no registry step; partially superseded by ADR-063 (decision 1 manual hotfix path, trigger rule, notes); the rest stands"
status: accepted
review_trigger: "on a change to the cadence gate, CADENCE_THRESHOLD, the interval-only cut rule, the marketplace catalogs, or the release skill"
created: 2026-11-24
last_updated: 2026-12-07
related:
  - scripts/lib/release-cadence.ts
  - scripts/release-cadence.ts
  - documentation/runbooks/release-cadence.md
  - documentation/decisions/ADR-030-plugin-cache-version-bump-gate.md
---

# ADR-060: Cadence-primary release policy and early cut

> ADR-063 supersedes decision 1 (manual hotfix path), the trigger rule and the notes parts of this ADR; the rest stands. Status stays accepted: partial supersession.

## Status

Accepted — 2026-11-24, owner request (issue 1324), after the cadence automation landed.

## Context

The cadence (`release-cadence.yml`, every `CADENCE_THRESHOLD` merged PRs) exists, but the skill, checklist and
governance rule still read as if the manual `bun run release` flow were the default. A hooks fix
also stays inert until a tag ships its version: the installed plugin cache is keyed by version
(ADR-030), so a PR that bumps `package.json` waits for the next `CADENCE_THRESHOLD` merges.

## Decision

1. **Cadence is primary.** Releases are cut by the cadence. Manual `bun run release` is for
   hotfixes only, and its release commit carries `[skip release]` so the cadence does not race a direct push of it (a release merged through a PR is covered by the notes check below).
2. **Early cut.** The gate cuts below the threshold when `package.json` is strictly above the
   latest `v*` tag, at least one PR is pending and HEAD lacks `[skip release]`. The tag is
   `v<package.json version>`, or the classified version when the pending batch classifies
   higher: never below the classified version, never below `package.json`. The no-retag and Verify guards are unchanged.
3. **Milestones.** The cadence never closes a milestone. Closure stays in the maintainer pass of
   the governance rule.
4. **Catalog availability.** There is no registry step. The versioned commit on `main` is what the
   Claude and Codex catalogs resolve; the tag only names it.
5. **Owner gates unchanged.** `RELEASE_CADENCE_ENABLED` and the secrets stay owner-only.

## Consequences

- A hooks fix with its version bump ships on the next 2-hourly run after Verify is green.
- Two merged PRs that both bump the version cut once, at the version on `main`.
- A bump left on `main` without a following merged PR waits for the next PR or the threshold.
- A release whose notes are already committed for the bumped version (a manual release merged through a PR, which carries no `[skip release]` subject) is not early cut: the cadence leaves it to its manual path rather than failing on the existing notes file. `[skip release]` guards only a direct push of the release commit.

## Post-acceptance amendments

- **2026-11-24, owner request (more frequent plugin updates).** The threshold drops from 20 to
  10 merged PRs (`CADENCE_THRESHOLD`). The cadence is now on by default: `RELEASE_CADENCE_ENABLED`
  becomes a kill switch that stops cuts only when set to `false`, and stays owner-only. The cut
  job's tag push uses `GITHUB_TOKEN`, which starts no new workflow run, so `release-cadence.yml`
  now calls `release.yml` (`workflow_call`) for the tag it pushed. Decision 5 reads: the kill
  switch and the secrets stay owner-only.
- **2026-11-29, owner ruling (cadence stays).** The threshold stays at 10 merged PRs
  (`CADENCE_THRESHOLD`); a proposal to drop it to 3 was closed by the owner. This text names the
  constant instead of a number so it cannot go stale again.
- **2026-12-03, owner ruling (interval only).** Decision 2 (early cut) is retired for the live
  gate. One release every `CADENCE_THRESHOLD` merged PRs, on a time interval, never per merge.
  Only `count >= 10` or `force` may cut. A `package.json` already above the latest tag no longer
  cuts below the threshold; when a full batch does cut, the tag is still the higher of that
  version and the classified version.
