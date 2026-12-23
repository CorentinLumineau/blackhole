---
type: plan
summary: "fix(stacks): name the forge and the checkout in every stack command on Gitea"
status: archived
outcome: implemented
review_trigger: "on issue-close #2997"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2997"
track: standard
supersedes_adr: null
---

# Plan - Issue #2997

## Objective
Every stack command of the playbooks reads the forge and the instance of its own campaign on Gitea.

## Touch-Paths
- `scripts/lib/forge-adapter/pr-landing.ts`
- `scripts/lib/forge-adapter/checkout-instance.test.ts`
- `scripts/stack-check.ts`
- `scripts/stack-check.test.ts`
- `scripts/stack-parent.ts`
- `scripts/stack-parent.test.ts`
- `scripts/stack-repair.ts`
- `scripts/stack-docs-contract.test.ts`
- `src/references/phase-loop.md`
- `src/references/merge-gate.md`
- `documentation/decisions/ADR-066-gitea-backend-on-gt-as-rest-transport.md`

## Documentation Impact
`phase-loop.md` Step 0.4 and `merge-gate.md` § 7 give complete commands. ADR-066 point 7 names the origins that leave the choice to `gt`.

## Dependency Blast-Radius
- `campaignSlug` has three callers, the three stack scripts. All change with it.
- On GitHub and GitLab `campaignSlug` returns the slug as given, before it reads any file.

## Critical Files
- `scripts/lib/forge-adapter/pr-landing.ts`

## Codebase Conventions
- The instance of a Gitea call is picked in `gt-cli.ts`; scripts only pass the slug and the checkout.
- `checkout-instance.test.ts` starts the scripts as processes with a stub `gt` that records the instance.

## Database/API Schema Changes
None. `stack-check.ts` takes one more optional flag, `--queue`.

## Execution Strategy & Stop Conditions
- **Root cause**: each script worked out the campaign folder on its own, from one place only, and the playbooks left out flags whose defaults are for GitHub.
- **Chosen**: `campaignSlug` takes the queue and the checkout, and uses the first folder of the two that holds a `config.json`.
- **Rejected**: let `--forge` default to the config's forge. It would hide a command without the flag, and a checkout without a config would still fall back to GitHub.
- If a GitHub campaign reads a config it did not read before, stop.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | Step 0.4 commands name the forge | "every command that names the repo names its forge, since the scripts default to github" |
| 2 | The `parent-landed` command names the checkout | "parent-landed names the checkout, whose origin picks the instance" |
| 3 | `stack-check.ts` in a worktree without a config finds the instance through `--queue` | "is the one the config beside the queue names when the checkout holds none, as a linked worktree does" |
| 4 | `stack-repair.ts` with a copy of the queue takes the config of `--repo-root` | "is the one the config of --repo-root names when the queue is a copy with no config beside it" |
| 5 | `stack-parent.ts --pr` answers `unknown`, exit 3, for an unreadable config | "an unreadable config.json is \"unknown\" with exit 3, not a crash" |
| 6 | A dry run with Graphite's `gt` starts only `gt --version` | "a dry run with the gt of Graphite on PATH prints its plan and starts nothing but gt --version" |
| 7 | ADR-066 point 7 names an origin on GitHub or GitLab | the sentence in point 7 |

## Task Breakdown
- [ ] **One lookup of the campaign config** in `campaignSlug`. — **AC**: rows 3 and 4 hold.
- [ ] **Exit 3 for an unreadable config** in `stack-parent.ts`. — **AC**: row 5 holds; a missing `--repo-slug` stays a usage error.
- [ ] **Complete commands in the playbooks and ADR-066**. — **AC**: rows 1, 2 and 7 hold.

## Sprint Contract
Done means the acceptance criteria of the three tasks above and rows 1 to 7.
