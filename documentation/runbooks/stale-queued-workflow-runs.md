---
type: runbook
summary: "List and remove ghost queued GitHub Actions workflow runs (zero jobs, uncancelable) without excess API use"
status: current
review_trigger: "on file change"
created: 2026-12-04
last_updated: 2026-12-04
---

# Stale queued workflow runs

Ghost **queued** workflow runs (often **zero jobs**, **HTTP 409** on cancel) keep the monorepo
runner pool re-reading them every dispatch tick and waste shared GitHub API budget. Issue context:
[blackhole#1915](https://github.com/CorentinLumineau/blackhole/issues/1915).

Upstream fix (stop polling unserved labels in the fleet pool):
[monorepo#6633](https://github.com/CorentinLumineau/monorepo/issues/6633).

## When to use

- `gh run list --status queued` shows runs older than 24 hours, especially with no jobs.
- Cancel / force-cancel returns **409** and the run never leaves the queue.
- You need a **bounded** REST pass (list once, jobs only for old queued rows) before `--apply`.

## Script

From the repo root (requires `gh auth` with `actions:write` on the target repo):

```bash
# Preview: one list call + jobs only for queued runs at or past the age floor (default 24h)
bun run scripts/cancel-stale-queued-runs.ts --dry-run

# Same with explicit repo and age
bun run scripts/cancel-stale-queued-runs.ts --repo CorentinLumineau/blackhole --min-age-hours 24 --dry-run

# Apply: cancel → force-cancel → DELETE on 409 for each stuck run printed on stdout
bun run scripts/cancel-stale-queued-runs.ts --apply
```

Flags:

| Flag | Default | Meaning |
|------|---------|---------|
| `--dry-run` / `--apply` | (required, pick one) | Preview vs remediate |
| `--repo` | GitHub `origin` of the current directory | `owner/name` |
| `--min-age-hours` | `24` | Only inspect jobs when queued run is at least this old |
| `--max-pages` | `5` | Cap on `actions/runs?status=queued` pages (100 runs each) |

Stdout is one JSON object per **stuck** run. A one-line summary goes to stderr.

## Manual checks

```bash
gh api 'repos/OWNER/REPO/actions/runs?status=queued&per_page=5' --jq '.workflow_runs[] | {id, created_at, name}'
```

Do **not** poll every queued run's jobs in a tight loop; that mirrors the pool behaviour this
runbook is meant to reduce.

## Related

- Workstation audit: `documentation/audits/work-environment-audit.md`
- API budget tracking: [monorepo#6574](https://github.com/CorentinLumineau/monorepo/issues/6574)
- MBA label rename (`mba` → `macmini`): blackhole#1904