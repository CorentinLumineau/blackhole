---
type: plan
summary: "[Kaizen] Resolve retrospective touch-path hotspots from local git history before per-number REST calls"
status: archived
outcome: implemented
review_trigger: "on issue-close #3311"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3311"
track: skip
route: {"task_type":"refactor","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3311

## Objective
Issue #3311 needs no implementation plan: its route is `plan_mode: skip` (`task_type: refactor`), and it asks for the retrospective touch-path hotspots heuristic (`src/references/hunt/retrospective.md`) to resolve merged PRs and their touched files from local git history first, with the per-number `gh api` calls kept as a fallback.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation; it is not a plan that preceded the code.

- **Implementation**: PR #3313, branch `antigravity/issue-3311`, head `41ffcda65a08122dbddbd3c57f1d83280f1fdaf9`. Another campaign lane wrote the first version; the review lane reworked it and then rewrote it as a script.
- **What it does**: heuristic 2 now runs `git fetch origin <target_branch>`, then `scripts/hunt-hotspots.ts --campaign-dir <dir> --ref origin/<target_branch> --from <n> --to <n>` on a band of at most 100 numbers. The script reads the first-parent history of the ref with rename detection off, so a rename counts for both names, and takes a pull request number from a squash subject ending in `(#<n>)`, from a `Merge pull request '...' (#<n>) from ...` subject or from GitHub's `Merge pull request #<n> from ...` subject; numbers that are issues in `queue.json` and commits without a parent (such as the oldest one of a shallow clone) are left out. When any number of the band is not such an issue and was not yielded by the history, the script first lists one pull request through the forge adapter (`prList`), so that an absent or hidden repository fails the band instead of answering 404 for every number. Each of those numbers is then read through the forge adapter (`prView`, then `prFiles` for a merged pull request); HTTP 404 or 410 and unmerged numbers are skipped, and any other failure fails the band. It prints `prs_read` and `hotspots` (each file that 3 or more of those pull requests touch, most touched first) and writes nothing. Exit 0: the band was read; 1: it could not be; 2: usage.
- **Source files**: `scripts/hunt-hotspots.ts` (new) and `src/references/hunt/retrospective.md`.
- **Specs**: `scripts/hunt-hotspots.test.ts` (new) covers `findHotspots` in temporary git repositories with a fake forge, and the command's exit codes and output, including GitHub merge commits, renames, an unreadable repository and a band of exactly 100 numbers. `scripts/kaizen-retrospective-kind.test.ts` now expects the script invocation in place of the two `gh api` paths. The `merged-branch-sweep` e2e scenario gains a `hunt-hotspots` step, its `covers` entry, the seeded `prFiles` and the golden trace step.
- **Documentation**: the changed page is the reference itself, which also tells the hunter to open the pull requests of a hotspot before confirming it, since an old squash subject can end with an issue number alone. The pull request diff also carries the generated copies of the reference and of the script.
- **API surface**: one new command, `scripts/hunt-hotspots.ts`, which exports `findHotspots`; no existing exported code changes.

## Rollback
N/A — this record changes no code. The change is carried by PR #3313.
