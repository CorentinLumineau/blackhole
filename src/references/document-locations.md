# Document Locations

Every project document a campaign writes ends up under the repository's `documentation/` folder,
through the pull request of the issue that produced it. `.blackhole/` holds runtime state and the
drafts of issues that have no pull request yet. Folder and file names: `artifact-contract.md`
§ Route → artifact table and `doc-governance.md`.

## Documents

| Document | Durable location | Draft before the pull request |
|---|---|---|
| Plan | `documentation/plans/` | `.blackhole/plans/issue-N.md` |
| Analysis | `documentation/audits/` | `.blackhole/plans/issue-N-analysis.md` |
| Investigation, research, diagnosis | `documentation/investigations/` | `.blackhole/plans/issue-N-investigation.md`, `issue-N-research.md` |
| Improvement-hunt report | `documentation/audits/hunt-<kind>-wave-<n>.md`, with `-<issue>` before `.md` when an earlier campaign's report has that name | `.blackhole/plans/hunt-<kind>-wave-<n>.md` |
| Architecture decision (ADR) | `documentation/decisions/` | `.blackhole/staged/<issue>/` |
| Brainstorm | `documentation/brainstorms/` | `.blackhole/plans/issue-N-brainstorm.md` |
| Review | `documentation/reviews/` | none: rendered from the findings ledger at merge readiness |
| Owner rulings, product principles | `documentation/reference/product-principles.md` | none |
| Initiative and milestones; the plan file with their results is `documentation/milestones/<name>/plan.json` (`schemas/initiative-plan.json`) | `documentation/milestones/` | none |
| Roadmap, when `roadmap.path` is set | that path | none |
| Runbook | `documentation/runbooks/` | none |
| `ARCHITECTURE.md`, `AGENTS.md`, `DESIGN.md` | repository root | none |

The three root files stay at the root: tools and people look for them there, and the documentation
layout shared with Mercure keeps them there too.

**Names**: two issues can have the same title. When the name is taken by another issue's document,
the new one ends in `-<issue>`.

**Reading**: the dispatch gates and the planner read the draft, because it exists before the pull
request does. The review audit and the milestone planner fall back to the committed plan when the
draft is gone (`landedPlan`, `scripts/lib/stage-document.ts`); a member of a group finds the group's plan. A draft from before this layout stays
readable in place; staging copies it.

## Why drafts start in `.blackhole/`

Planning runs before the issue has a branch. Creating the branch at plan time would make other
campaigns see the issue as claimed, and writing to the main checkout would leave it dirty. So
`scripts/stage-document.ts` copies a draft to `.blackhole/staged/<issue>/` and the implementer
commits it into `documentation/` in the issue's pull request.

Three cases never reach `documentation/`: the documents of an issue closed without a pull
request, whose manifest entries get a `waiver_reason` (`scripts/stage-manifest.ts waive`); the working notes of a design or brainstorm, whose content becomes the ADR or
brainstorm document; and a hunt wave that files no issue, whose findings stay in the ledger. With
`docs_governance.enabled: false` no draft is carried at all.

## State that stays out of `documentation/`

These files change on every turn, are read by scripts rather than people, or belong to one machine.
Committing them would put a diff in every pull request and a conflict between parallel ones.

| State | Files under `.blackhole/` |
|---|---|
| Claims and queue | `queue.json`, `pending-decisions.json`, `resume-request.json`, `merge-train.json` and its lock |
| Findings before they become issues, hunt progress | `findings-ledger.json`, `archive/` |
| Configuration and machine-read answers | `config.json`, `owner-decisions.json`, `decide-baseline.json` |
| Session handoff | `campaign-checkpoint.md`, `run-context.json`, `worker-context.json`, `wave-plan.json`, `wave-receipt.json` |
| Caches and status output | `status-artifact.json`, `status-refresh.json`, `doc-health.json`, `plugin-update.json`, `pr-files-cache.json` |
| Usage measurements | `pace-log.jsonl`, `pace-baseline.json`, `usage-history.jsonl`, `usage-stale-aborts.jsonl` |
| Staging manifest and temporary files | `staged/<issue>/manifest.json`, `.tmp/` |

A repository that opts into improvement loops commits `.blackhole/loops/` and `.blackhole/metrics/`:
they are the measurement definition and its data points, which the verifier reads from a fixed path
on the base commit (`improvement-loop.md`), not documents.

Two kinds of state live outside the repository: the list of running campaigns under the shared git
directory, and worker slots under the user's state directory. An owner answer that is a lasting
ruling is also written to `documentation/reference/product-principles.md`.
