---
type: analysis
summary: "Improvement hunt report: best-practices, wave 5"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: best-practices
wave: 5
territory:
  bands_scanned: ["scripts/lib/improvement-loop", "scripts/lib/forge-adapter"]
  exhausted: false
---

## Findings

The cited lines were checked at commit `b73801018`. Each finding was reproduced by running the code.

### F1: CONFIRMED: a repo name in another letter case empties `depends_on` and hides sub-issues

- **file:line**: `scripts/lib/forge-adapter/github.ts:446`, also `:400` and `:457`
- **severity**: MEDIUM, gain 5, effort 2. Issue #3112
- **wrong output**: the second dependency sync returns `depends_on: []` without an error; `getSubIssues` returns no children.
- **verified by**: the real adapter and sync with a stub `gh`, and one live read of the sub-issues.

### F2: CONFIRMED: the worktree removal check misses untracked files when git hides them

- **file:line**: `scripts/lib/worktree-removal.ts:188`, also `:175`
- **severity**: MEDIUM, gain 4, effort 1. Issue #3113
- **wrong output**: `ok: true` for a worktree with an untracked file, which the removal then deletes.
- **verified by**: a scratch repo with `status.showUntrackedFiles=no` and a real `git worktree remove`.

### F3: CONFIRMED: doctor reports `kernel-protected` for deny rules that Claude Code does not apply

- **file:line**: `scripts/lib/state-protection.ts:140`
- **severity**: MEDIUM, gain 4, effort 2. Issue #3114
- **wrong output**: `kernel-protected` for a rule whose path starts with one slash.
- **verified by**: `evaluateStateProtection` with each path form, and the published permission rules. No live session was used.

### F4: CONFIRMED: some rows of the decision journal do not follow the page's withholding rule

- **file**: `scripts/lib/decision-journal.ts`
- **severity**: MEDIUM, gain 4, effort 2. Issue #3115

### F5: CONFIRMED: the decide report shows a wrong usage difference after the weekly reset

- **file:line**: `scripts/lib/campaign-status/decide-round.ts:122`
- **severity**: LOW, gain 3, effort 1. Issue #3116
- **wrong output**: `weekly 5% (+-75 points since the last round)`
- **verified by**: `buildDecideReport` with 80 % before and 5 % now.

## Below the filing floor

- `scripts/lib/doc-curate.ts:357`: archiving a doc breaks the body links that other docs hold to it (gain 3, effort 3).
- `scripts/lib/improvement-loop/git-io.ts:74`: with `diff.noprefix=true` the gamed-change guard finds nothing (gain 2, effort 1).

## Scope of this pass

Read in full: `improvement-loop`, the state, worktree, branch-cleanup, `doc-*` and `lifecycle*` files of `scripts/lib`, `decision-journal`,
the GitHub adapter, and 26 files of `campaign-status`. The other forge adapters were read in wave 3. Not read: 17 files of `campaign-status`,
among them `board`, `cli` and `overview`.
