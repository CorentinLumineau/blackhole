---
type: analysis
summary: "Improvement hunt report: best-practices, wave 3"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: best-practices
wave: 3
territory:
  bands_scanned: ["templates/cursor-cloud"]
  exhausted: false
---

## Findings

Read at commit `d00715ec6` plus pull request #3095.

### F1: CONFIRMED: a GitLab pipeline that failed in a trigger job reads green

- **file:line**: `scripts/lib/forge-adapter/gitlab.ts:603`
- **severity**: MEDIUM, gain 6, effort 2. Issue #3099
- **wrong output**: a failed pipeline with one listed job that passed gives `[lint SUCCESS]`, and the board says that CI is green.
- **verified by**: public gitlab.com pipelines, whose job lists hold none of their trigger jobs; the green result is a trace with a stub `glab`.

### F2: CONFIRMED: creating an issue or a merge request on GitLab always fails

- **file:line**: `scripts/lib/forge-adapter/glab-cli.ts:25`
- **severity**: MEDIUM, gain 5, effort 2. Issue #3100
- **wrong output**: `glab issue create … --output json`, a flag the command does not have.
- **verified by**: the arguments seen by a stub `glab`, and the published pages of `glab issue create` and `glab mr create`.

### F3: CONFIRMED: Gitea lists stop early on a server with a low page cap

- **file:line**: `scripts/lib/forge-adapter/gitea.ts:647`, also `:385`
- **severity**: LOW, gain 3, effort 1. Issue #3101
- **wrong output**: with a cap of 30 and 40 statuses, 30 are read and the failing last one is missed.
- **verified by**: a stub `gt` that caps the page; no real server with a lowered cap was used.

## Scope of this pass

Read in full: the forge adapters, parts of `campaign-status`, `merge-gate`, `worker-json` and `scripts/lib`, and the hook and cursor-cloud
templates. Only searched for patterns: `build`, `eval`, the rest of `scripts/lib`. Not audited: `schemas`. So only `templates/cursor-cloud`
counts as a scanned band.
