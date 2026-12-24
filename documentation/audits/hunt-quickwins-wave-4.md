---
type: analysis
summary: "Improvement hunt report: quickwins, wave 4"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: quickwins
wave: 4
territory:
  bands_scanned: ["scripts/lib/campaign-status", "scripts/lib/merge-gate", "scripts/lib/forge-adapter", "scripts/lib/slop-citation", "templates/status-dashboard"]
  exhausted: false
---

## Findings

The first finding was checked by running the commands on a small campaign directory, the second by a search for every importer.

### F1: CONFIRMED: the status page is called current after a question was parked or the scope changed

- **file:line**: `scripts/lib/campaign-status/stale-check.ts:9`
- **severity**: MEDIUM, gain 4, effort 1. Issue #3172
- **wrong output**: `--stale-check` exits 0 after `campaign-record.ts park` and after `campaign-record.ts scope`, so a turn can end while the page does not show the new question.
- **verified by**: a refresh, then each command, then the check.

### F2: CONFIRMED: the forge adapter exports command runners nobody imports from it

- **file:line**: `scripts/lib/forge-adapter/index.ts:16`
- **severity**: LOW, gain 3, effort 1. Issue #3173
- **gap**: three export lines without an importer, and `runGtText` is used by its own spec only.
- **verified by**: the import list of every file that names `forge-adapter/index.ts`.

## Below the filing floor

- `scripts/lib/campaign-status/forge.ts:92`: an error text that contains "JSON" is shown as "invalid JSON". Shown with a hand-written text only, not with a real forge error (gain 3, effort 2).
- `IssueListFilter.milestone` is ignored by the Gitea and GitLab adapters. No caller passes it (gain 3, effort 2).
- `glabApiJson` and `runGhJsonAsync` parse without saying which command gave the text (gain 3, effort 2).
- `scripts/lib/merge-gate/merge-risk.ts:5`: an unused import (gain 2, effort 1).

## Scope of this pass

Read: the five folders named above; their specs were searched, not read. Not read: `scripts/lib/worker-json`, `e2e`, `eval`, `build`, `improvement-loop` and `roadmap`. Not checked: whether a long workflow run, whose jobs do not fit one page, misleads `scripts/ci-diagnosis.ts`.
