---
type: plan
summary: "Status page prints the full local path of the rate-limit cache"
status: archived
outcome: implemented
review_trigger: "on issue-close #2852"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2852"
track: quick
supersedes_adr: null
---

# Plan - Issue #2852

## Objective
The status report and its page name the rate-limit cache without the home directory of the machine's user.

## Root cause
`readRateLimits` puts the absolute cache path in its reason, which is right for a local command. `buildBudgetPanel` copies that reason into the panel, and the panel is what the published page renders.

## Design decisions
- **Change the panel, not the reader.** `usage.ts` and `pace-gate.ts` print to the owner's terminal, where the full path is useful. The panel is the one place every published surface reads.
- **Write the home directory as `~`** only where a path separator follows, so a sibling directory whose name starts the same keeps its path.
- A cache path outside the home directory is configured by the owner and stays as written.

## Touch-Paths
- `scripts/lib/campaign-status/budget.ts`
- `scripts/lib/campaign-status/budget.test.ts`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
None: `status-page.md` describes the row as `usage not probed — <reason>`, which stays true.

## Issue acceptance criteria, red tests and mutations
In `scripts/lib/campaign-status/budget.test.ts`.

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | Report and page show `~` | a made-up user's home: the Usage row and the rendered page hold `~/.claude/...` and not the home directory | copy the reason unchanged |
| 1b | Only the home directory | a sibling directory with the same prefix is unchanged | replace the bare prefix |
| 2 | The process's own home by default | the same reason without a given home | another default |

## Task Breakdown
- [ ] **Failing tests**: rows 1, 1b and 2. — **AC**: rows 1 and 2 fail today.
- [ ] **Panel**: replace the home directory in the reason. — **AC**: the spec passes, on Windows too, where the temporary directory lies in the home directory.
- [ ] **Mutations**: apply each once and revert. — **AC**: each fails its named test.

## Execution Strategy & Stop Conditions
- If another field of the panel can hold a path, stop and list it before widening the change.
