---
type: analysis
summary: "Improvement hunt report: best-practices, wave 6"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: best-practices
wave: 6
territory:
  bands_scanned: ["scripts/lib/campaign-status", "scripts/lib/roadmap", "scripts/lib/slop-citation", "scripts/lib/e2e"]
  exhausted: false
---

## Findings

The cited lines were checked at commit `588e2ea1c`. Each finding was reproduced by running the code.

### F1: CONFIRMED: the PR sizing escape rate shows 0% for pull requests whose merge was not read

- **file:line**: `scripts/lib/campaign-status/pr-sizing-escape.ts:81`, also `scripts/lib/pilot-comparison.ts:187`
- **severity**: MEDIUM, gain 5, effort 2. Issue #3120
- **wrong output**: `Singleton: 722 merged, 0 post-merge BLOCK, escape 0%` with `--no-gh`.
- **verified by**: the real campaign with `--no-gh`, and small queues with and without the merged list.

### F2: CONFIRMED: replaying a stacked pull request fails when its own diff is over 1 MiB

- **file:line**: `scripts/lib/stack-merge.ts:57`
- **severity**: MEDIUM, gain 4, effort 1. Issue #3121
- **wrong output**: `spawnSync git ENOBUFS` for a 1.5 MiB diff; a 0.5 MiB diff merges.
- **verified by**: `replayMerge` on a scratch repo. That `stack-repair.ts` has retargeted the PR by then was read in the code, not run.

### F3: CONFIRMED: the status banner says the campaign runs on its own when nothing runs

- **file:line**: `scripts/lib/campaign-status/report.ts:315`
- **severity**: MEDIUM, gain 4, effort 2. Issue #3122
- **wrong output**: the same next action for an idle, a blocked, a stale and a finished campaign.
- **verified by**: `buildStatusReport` with one queue per state, and the real campaign.

### F4: CONFIRMED: `campaign-status` ignores arguments it does not know and exits 0

- **file:line**: `scripts/lib/campaign-status/cli.ts:175`
- **severity**: LOW, gain 3, effort 1. Issue #3123
- **wrong output**: `--campaign-dir=/x --json` prints the report of the default campaign.
- **verified by**: the real CLI.

## Below the filing floor

- `scripts/lib/campaign-status/dashboard.ts:47`: a `|` in a title or a newline in a note breaks the row of the in-flight table (gain 2, effort 1).
- `scripts/lib/worktree-start.ts:28`: for a worktree directory deleted by hand it says to continue there (gain 2, effort 1). The normal flow prunes first.
- `scripts/lib/campaign-status/record.ts:161`: a date such as `2026-02-31` is accepted (gain 1, effort 1).

## Scope of this pass

Read in full: `campaign-status` except the files of wave 5, `roadmap`, `slop-citation`, `e2e` without its `live` folder, and 19 files directly in
`scripts/lib`. Not read: the other files directly in `scripts/lib`, among them `state-branch`, `forge-sync`, `state-write-guard`
and `plugin-drift`.
