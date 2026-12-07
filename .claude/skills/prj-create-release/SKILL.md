---
name: prj-create-release
description: >-
  Trigger and verify a backlog-campaign GitHub release. Use when asked to create a release,
  cut vX.Y.Z, publish release notes, or tag a version.
disable-model-invocation: true
---

# Create Release

Releases are cut by automation, never by hand. The `release-cadence.yml` workflow runs on a
2-hourly Monday to Saturday UTC cron (`17 */2 * * 1-6`) and on `workflow_dispatch`; it cuts when
`CADENCE_THRESHOLD` merged PRs are pending (currently 10), or on a `force` dispatch. It writes the
notes, bumps the version, tags and publishes the GitHub Release
([ADR-063](../../../documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md),
[runbook](../../../documentation/runbooks/release-cadence.md)). It is on unless the owner set the
kill switch `RELEASE_CADENCE_ENABLED=false`. Agents must not set repo variables or secrets.

There is no manual release path ([ADR-060](../../../documentation/decisions/ADR-060-cadence-primary-release-policy.md),
partly superseded by ADR-063). A hotfix lands as an `immediate` commit, then a forced cut. A
`[skip release]` commit on HEAD still blocks a below-threshold cut, so a hotfix commit must not carry it.

## Prerequisites

- `gh auth status` succeeds
- `main` has a green Verify run

## Workflow

1. **Confirm the cut cannot wait for the cron** (otherwise stop; the cadence cuts it).
2. **Force the cut**
   ```bash
   gh workflow run release-cadence.yml --ref main -f force=true
   ```
   A dispatch queued behind a running cut can be replaced by a later cron run; re-dispatch it if so.
3. **Verify**
   ```bash
   gh release view vX.Y.Z
   ```
4. **Close milestone** (when `vX.Y.Z` was the active roadmap milestone)
   - Confirm zero open issues on that milestone: `gh issue list --milestone "vX.Y.Z" --state open`
   - Close via GitHub UI or API, **only after** step 3 succeeds
   - See `.github/rules/release-milestone-governance.mdc` for project policy

## Retagging an existing release

Only when the user explicitly requests it:

```bash
git tag -d vX.Y.Z
git tag -a vX.Y.Z -m "Release vX.Y.Z"
git push origin :refs/tags/vX.Y.Z
git push origin vX.Y.Z
```

## References

- [Release checklist](references/checklist.md)
- [Release workflow](../../../.github/workflows/release.yml)
- [README install section](../../../README.md#-installation-paths)

## Never

- Overwrite a `.github/releases/vX.Y.Z.md` release with git-cliff content
- Mention bootstrap from other repositories in release notes
- Use ad-hoc `gh release create`
