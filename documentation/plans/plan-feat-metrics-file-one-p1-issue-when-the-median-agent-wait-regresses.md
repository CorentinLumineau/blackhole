---
type: plan
summary: "feat(metrics): file one P1 issue when the median agent wait regresses"
status: archived
outcome: implemented
review_trigger: "on issue-close #2853"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2853"
track: quick
supersedes_adr: null
---

# Plan - Issue #2853

## Objective
When the CI wait of the pull requests merged in the last window rises more than a set percentage above the window before it, the campaign files one P1 issue, and only one.

## Design decisions
- **The comparison:** median of the last `window_days` (default 7) against the median of the same length just before it, over the readings `forge-sync` already records. Regressed means more than `regression_pct` (default 25) above. Both are keys of a new optional `agent_wait` block in `.blackhole/config.json`; a value that is not a positive number stops the command with its name.
- **Too few readings:** each window needs five pull requests with a number. Below that the command says how many each window has and files nothing. A Gitea or GitLab campaign has no number yet, so it always gets this answer.
- **One source:** only readings of `github-actions-runs` are compared, as ADR-143 asks.
- **The same regression, once:** one step up in the median stays visible for two windows, until the older window holds only slow pull requests. The issue title carries the day it was seen. Nothing is filed while such an issue is open, nor within two windows of the last one, open or closed. The adapter reports no close date, so the title is the record, and no new state file is needed.
- **Where it runs:** a command of `scripts/lib/agent-wait-regression.ts`, called once per turn by the loop playbook next to the expired-exceptions command. Not inside `forge-sync`: that step only mirrors the forge and must not open issues.

Alternative considered: a fixed title and the exact-title search of `titleFiler`. It files nothing twice, but a closed issue would silence every later regression for good.

## Touch-Paths
- `scripts/lib/agent-wait-regression.ts`
- `scripts/lib/agent-wait-regression.test.ts`
- `scripts/lib/agent-wait.ts`
- `scripts/lib/finding-promotion.ts`
- `src/references/phase-loop.md`
- `src/references/config-template.md`
- `documentation/decisions/ADR-143-agent-wait-is-ci-time-read-from-the-forge.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
One rule in ADR-143, one bullet in the loop playbook, two config rows.

## Critical Files
- `scripts/lib/agent-wait.ts`
- `scripts/lib/finding-promotion.ts`

## Codebase Conventions
- Forge calls go through the campaign's adapter; tests pass a fake one. The adapter is opened only when there is something to file.
- A command in `scripts/lib/` has an `import.meta.main` block, refuses unknown flags with exit code 2 and reports an error with exit code 1.
- A `Pareto:` line and its label come from `scripts/lib/pareto.ts`.

## Database/API Schema Changes
None. `schemas/agent-wait.json` is unchanged.

## Execution Strategy & Stop Conditions
- If the loop playbook or the config table passes its size limit, stop and shorten the new text; do not raise a limit.
- If the comparison needs a field the readings do not have, stop: the record belongs to #2831.

## Issue acceptance criteria, red tests and mutations
| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | A simulated regression files exactly one P1 issue | a median of 10 minutes, then 13: one `issueCreate` with `pareto:P1`; exactly +25 %: none; other values of both keys move the limit | `>=` for `>`; ignore the config |
| 2 | Seen again files no second issue; a recovered median files none | an open issue of any age, a closed one filed 13 days ago: none; a closed one filed 15 days ago: one; a median that fell: none and no forge call | search open issues only; drop the open check; use one window |
| 3 | Too few readings is reported and files nothing | four in one window: the answer names both counts and opens no adapter; readings without a number do not count | count pull requests instead of numbers |

## Task Breakdown
- [ ] **Failing tests**: the rows of the table. — **AC**: each fails for the missing module.
- [ ] **Module and command**: the rule, the comparison, the filing. — **AC**: rows 1 to 3 pass.
- [ ] **Playbook, config rows, ADR**, then the build. — **AC**: `verify` passes in CI, including the script call check.
- [ ] **Mutations**: apply each once and revert. — **AC**: each fails its named test.

## Sprint Contract
Done means the acceptance criteria of the four tasks above.
