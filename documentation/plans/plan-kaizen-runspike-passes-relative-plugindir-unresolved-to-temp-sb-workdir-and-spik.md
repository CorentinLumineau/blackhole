---
type: plan
summary: "[Kaizen] runSpike passes relative pluginDir unresolved to temp sb.workDir and spikePrintCommand corrupts absolute paths"
status: archived
outcome: implemented
review_trigger: "on issue-close #3830"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3830"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3830

## Objective
Issue #3830 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] runSpike passes relative pluginDir unresolved to temp sb.workDir and spikePrintCommand corrupts absolute paths.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3866, branch `antigravity/issue-3830`, head `0a262475de213d0271b64f9a44f81989e86aea9c`. Another campaign lane wrote the code.
- **What it does**: runSpike now resolves the plugin directory to an absolute path before it reads the declared hooks or starts claude in the temporary sandbox. The commands printed by `spike --print` keep the $PWD/ prefix only for relative plugin paths, escape backslash, double quote, backtick and $ in that path, and pass --plugin-dir \"$PLUGIN\" to the final --check step. The runbook, the golden trace of the print scenario and the tests are updated to match.
- **Source files**: `e2e/scenarios/live-tier-spike-print/golden/trace.json`, `scripts/lib/e2e/live/spike.ts`.
- **Specs**: `scripts/e2e-live.test.ts`, `scripts/lib/e2e/live/spike.test.ts`. The tests cover relative-path resolution in runSpike, absolute-path preservation and the --check --plugin-dir argument in the printed commands, and reading an escaped absolute or relative plugin path back through sh.
- **Documentation**: `documentation/runbooks/e2e-suite.md`.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3866.
