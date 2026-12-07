# Release checklist

## Before the force dispatch

- [ ] The cut cannot wait for the next cron run; if it can, stop
- [ ] `main` has a green Verify run
- [ ] A hotfix is already on `main` as an `immediate` commit

## Trigger

- [ ] `gh workflow run release-cadence.yml --ref main -f force=true`
- [ ] The run was not superseded by a later cron run; re-dispatch if it was

## After CI

- [ ] `gh release view vX.Y.Z` — body matches `.github/releases/vX.Y.Z.md`
- [ ] `package.json` version matches the tag (without `v`)
- [ ] Release title reasonable

## Milestone closure (project policy)

- [ ] `gh issue list --milestone "vX.Y.Z" --state open` returns empty
- [ ] GitHub milestone `vX.Y.Z` closed **after** release is published (not before)
- [ ] Did **not** use ad-hoc `gh release create`
