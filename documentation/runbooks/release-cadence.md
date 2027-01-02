---
type: runbook
summary: "Day-2 operations for the every-10-merged-PR release cadence: owner kill switch, deterministic grouped notes from first-parent commit subjects, force cuts, and failure recovery"
status: current
review_trigger: "on release workflow, release-cadence, or release script change"
created: 2026-11-18
last_updated: 2026-12-29
---

# Release cadence

Automated every-**10**-merged-PR release cut for this repository. The threshold is the single
exported constant `CADENCE_THRESHOLD` in `scripts/lib/release-policy.ts` (re-exported by
`scripts/lib/release-cadence.ts`) — do not copy the number into the workflow.

Modeled on the monorepo Release Cadence, minus invest catalog / pcfixe. This repo is
GitHub-hosted `ubuntu-latest` only. `scripts/release.ts`, `VERSIONED_MANIFESTS`, and
`.github/workflows/release.yml` stay the publisher — cadence never calls `gh release create`.

Default `bun run release-cadence` is **dry-run only**. `--cut` is what CI runs.

## Owner gates (never an agent)

Workflows, repository variables, and repository secrets are owner-gated. Agents must **not**:

- merge this workflow unprompted
- run `gh variable set` / `gh secret set`
- disable or re-enable the cadence

## Kill switch

The cadence is on by default (owner request, ADR-060 amendment 2026-11-24). The cut job runs
unless the repository variable `RELEASE_CADENCE_ENABLED` is the string `'false'`:

```yaml
if: vars.RELEASE_CADENCE_ENABLED != 'false'
```

Owner stop: `gh variable set RELEASE_CADENCE_ENABLED -b false` (or Settings → Secrets and
variables → Actions → Variables). Owner restart: delete the variable. While it is `'false'`, a
lightweight `disabled-notice` job emits a workflow warning so skips are not silent.

Check after a cut: `gh release view vX.Y.Z` — body matches `.github/releases/vX.Y.Z.md`.

## Release notes: deterministic, from first-parent history

Notes read like a changelog for the person running a campaign: grouped by feature, each item a
short bold title plus one or two plain sentences on what changes and why it helps. No PR numbers,
V-codes, ADR ids or file paths. The cut never calls a model.

The pending set comes from `git log --first-parent` since the latest `v*` tag (ADR-063 M3). The
cadence script maps each squash-merge commit on that chain to a pending PR and builds notes only
through `buildDeterministicNotes`:

- **Internal work is dropped.** `refactor`, `test`, `ci`, `chore`, `docs`, `perf`, `build`,
  `memory:` and release bookkeeping never appear. A `feat` or `fix` whose title carries an
  identifier (`#123`, `V-XXX-NN`, `ADR-NNN`, a backtick, a file path) is dropped too.
- **`Changelog:` trailer.** Add `Changelog: <one plain sentence>` to a PR body to set the bullet
  text. It also promotes a `refactor` or `chore` PR into the notes. `Changelog: none` (or
  `internal`, `skip`, `-`, optionally followed by a reason) keeps a PR out of the notes. A trailer
  sentence that itself carries an identifier is ignored in favour of the title.
- **Areas.** `Changelog-Area: <area>` in the PR body wins; otherwise the conventional scope
  (`launch-gate`, `merge-gate`/`stack`, `status`, `hooks`, `release`, `decisions`) maps to an
  area; anything else lands under `General`, always last.

Notes pass `validateRelease` (100+ characters, written by the cut itself; no hand-edited template). A batch with no
user-facing PR gets the maintenance sentence. Tuning without cutting: `bun run release-policy
--json` prints class, reason, and pending count offline from the same first-parent history.

## Algorithm

On each run (when enabled): the 2-hourly cron (`17 */2 * * 1-6`, Monday–Saturday **UTC**) or a
forced dispatch. Interval only — never per merge (owner ruling 2026-12-03). GitHub Actions cron
is UTC: Saturday 22:17 UTC is Sunday 00:17 in Europe/Paris under CEST. The cut script no-ops
when the Europe/Paris weekday is Sunday unless `--force` (no Sunday work in Paris). The cut
script still evaluates Verify freshness itself:

1. Skip if `github.sha` is no longer `origin/main` (queued run went stale).
2. Skip unless the newest completed, non-cancelled, non-skipped Verify run on `main` is green and an
   ancestor of the tip (ADR-063 M2). A listing failure skips: it never cuts on a guess.
3. Read pending PR commits from first-parent `git log` since the latest `v*` tag and run
   `decideCut` (live gate: `CADENCE_THRESHOLD` or `force` only). The notes cover every
   pending PR that touches a shipped path, however many, because the tag on HEAD takes them all
   out of the next pending set (ADR-063 `DRAIN` is off here). Semver from conventional titles: `feat` = minor, else patch,
   `BREAKING CHANGE:` / `type!:` = major.
4. Write `.github/releases/vX.Y.Z.md`, bump `package.json`, `bun run build` so all 7
   `VERSIONED_MANIFESTS` match, commit with `[skip release]`, annotated tag, push `main` + tag.
5. The `publish` job calls `.github/workflows/release.yml` (`workflow_call`) for the new tag,
   which publishes the GitHub Release from the notes file. A tag pushed with `GITHUB_TOKEN`
   starts no `push: tags` run by itself, so this call is what publishes a cadence release. When the
   run cuts nothing, the job publishes an earlier tag that has no release instead (see
   [A tag without a release](#a-tag-without-a-release)).
6. Whenever a new tag was cut, the `dispatch-verify` job (`actions: write`, `contents: read`)
   checks that `main` still points to the release commit (`release_sha`) and dispatches
   `.github/workflows/verify.yml` on `main` (`workflow_dispatch`, allowed under `GITHUB_TOKEN`),
   so `main`'s tip gets Verify check runs instead of sitting at zero checks. If another commit
   already landed on `main`, `dispatch-verify` skips because that commit has its own `push` run.
   A failed or cancelled `cut`, `publish`, or `dispatch-verify` job triggers `report-failure`.

The live gate (`evaluateCadence` calling `decideCut` with `intervalOnly: true`) fires only at `CADENCE_THRESHOLD` pending PRs or on a `force` dispatch (ADR-063,
owner ruling 2026-12-03). The `immediate` (`templates/hooks/**`, `fix(hooks)`, `*(security)`,
`Release: immediate`) and `age` (after `MAX_AGE`) classes are offline classifications from
`bun run release-policy` and no longer cut by themselves. `[skip release]` on HEAD still blocks a
below-threshold cut, including `force`. A second run after the tag lands does not retag. When
`package.json` is already above the latest tag, `nextCutVersion` never tags below the classified
version.

Catalog availability: there is no registry step. The versioned commit on `main` is what the
Claude `marketplace.json` catalog resolves, and the tag only names it (ADR-060).

## Hotfix and forced cuts

There is no manual release path: the cron (`17 */2 * * 1-6`) and the `workflow_dispatch` `force`
input are the only ways a release is cut (ADR-063, owner ruling 2026-12-03). For a hotfix, land it on `main`, then dispatch a force cut (below). Verify the result with
`gh release view vX.Y.Z`; see [prj-create-release](../../.claude/skills/prj-create-release/SKILL.md).

When `N < 10` but a maintainer must cut immediately:

```bash
gh workflow run release-cadence.yml --ref main -f force=true
```

or locally: `bun run release-cadence --cut --force` (local cuts do not require the repo
variable). Not for routine use. `[skip release]` on HEAD still blocks a below-threshold cut.

A `force=true` dispatch queued behind a running cut can be replaced by a later cron run, so re-dispatch it if it was superseded.

## Failures

A failing `cut` or `publish` job files or comments on a `blackhole/backlog` issue titled
`release-cadence cut is failing on main` (the `report-failure` job); the comment says which of the two
failed. The next run that pushes a tag closes it; a run that cuts nothing (below the threshold, skipped,
or only publishing an earlier tag) leaves it open.

A cut that starts after `main` moved past the SHA it was created on skips with a notice
(exit 0). A Verify run that is not green, or not an ancestor of the tip, skips without tagging (exit 0). `pushRelease` pushes `main` and the tag atomically
(`git push --atomic origin main <tag>`), retrying a rejected push twice (2 s apart) before it fails, so a
rejected tag push cannot leave an untagged prepare commit on `main`. After the retries are spent the local
tag is deleted and the run exits 1. A push refused because `main` moved during the cut is not retried: the
local tag is deleted, the run exits 0 with a warning, and a later run cuts from the new tip once a cut is due.
Start a forced cut again yourself: a later run does not know that it was forced. A forced cut on your own
machine leaves its prepare commit on your local `main`; drop it and pull before you start again.
A git read of the HEAD subject or of a tag that fails exits 1: it never counts as a missing tag or marker.
An orphan release commit (HEAD is `chore(release): prepare <tag> [skip release]` and the tag exists neither
locally nor on origin) is resumed before the `[skip release]` gate: `cutRelease` validates, tags and pushes
it even when fewer than the threshold of PRs are pending. When an untagged prepare commit (`chore(release): prepare <tag> [skip release]`) is already on
`main` with matching release notes and `package.json`, `cutRelease` resumes by validating, tagging, and
pushing without re-preparing or re-committing.

### A tag without a release

When the tag is on origin and its `publish` job failed, a later run that cuts nothing hands the tag to
its own `publish` job (output `unpublished` of the cut). Nobody has to re-run anything. It looks at one
tag: the one of the prepare commit at HEAD, else the latest `v*` tag.

- The tag must be older than 30 minutes, the timeout of `release.yml`: a younger one may still be publishing. The
  age counts from when the tag was made, so push a tag that you make by hand at once, and make it annotated (a lightweight tag has the date of its commit).
- A due cut goes first. The older version then stays without a release, and the log names it. To publish it
  anyway, run the failed `publish` job of its run again.
- A draft release is left alone.
- **A release that you delete comes back** on a later run, as long as its tag is the latest one. Deleting the tag
  too does not prevent it: until a later version is cut, the prepared release commit on `main` is tagged and
  published again. To withdraw a release, turn it into a draft and keep its tag.
- On a Sunday in Paris nothing is handed over, unless the run is forced.
- When the publish keeps failing, every run tries again and comments on the tracking issue.

Follow-up issues must include `Pareto: gain=G effort=E priority=N` (Priority = Gain × (11 − Effort)).

## CLI

| Command | Behavior |
|---------|----------|
| `bun run release-cadence` | Dry-run status |
| `bun run release-cadence --json` | Machine-readable dry-run |
| `bun run release-cadence --prepare` | Write artifacts only (no tag/push) |
| `bun run release-cadence --cut` | Full CI cut path |
| `bun run release-cadence --cut --force` | Cut below the 10-PR threshold |
| `bun run release-policy [--json] [--force] [--verified-sha <sha>]` | Offline ADR-063 decision from first-parent git history (`--verified-sha` is the newest green main run, asserted green by the caller and not checked by the CLI; without it only `--force` cuts): class (`immediate`, `batch`, `age`, `cooldown`, `force`, `none`), reason, pending count, next version. The live cut does not read this policy: only the threshold or `force` may cut. |
