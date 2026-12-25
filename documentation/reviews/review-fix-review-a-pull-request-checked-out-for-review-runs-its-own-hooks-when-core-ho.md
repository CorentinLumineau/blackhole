---
type: review
summary: "Review artifact for issue #3215 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-25
last_updated: 2026-12-25
issue: 3215
---

# Review: `claude/issue-3215` (9c34e6e)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #3243, branch `claude/issue-3215`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 4 BLOCK/WARN row(s) for issue #3215 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/improvement-loop/git-io.ts:39` | NONE | **INFO** | Another place still checks out a PR head by hand: the improvement-loop verifier runs `git worktree add --detach --quiet <dir> <sha>` for the base and the head, with hooks on. It then runs `setup_cmd` and `metric_cmd` in that checkout, so it executes the PR's code by design and hooks add little exposure. No other script or text in src/ or scripts/ opens a PR head by hand except the isolation start reported above. |
| 2 | `scripts/review-worktree.ts:61` | NONE | **INFO** | The read-back happens once, while the checkout is detached, so a config that applies only on a branch passes it. Two setups run with git 2.56. (1) The main checkout's `config.worktree` has a `[core]` section followed by `includeIf.onbranch:fix/.path` pointing to a file with `core.hooksPath=.husky`: the script exits 0, then `git checkout -b fix/a pr` and a commit in that checkout ran the branch's `pre-commit` once and `reference-transaction` 7 times, and the effective `core.hooksPath` was `.husky`. (2) The shared config has the same kind of include with `hook.lint.command=./.husky/post-checkout`: exit 0, then the hook ran on the first commit on `fix/a`. No hook ran during creation in either case. None of the texts that name the script put the checkout on a branch: the conflict worker and the plan carry push from a detached HEAD. Exposure is therefore very small and nothing in the campaign reaches it. Known limits says only that a hook 'added to the config later' runs. Adding 'or that the config includes only for a branch, once the checkout is put on that branch' would cover it. |
| 3 | `scripts/review-worktree.ts:58` | NONE | **INFO** | A `config.worktree` of the main checkout that sets `core.hooksPath` or `core.fsmonitor` twice is refused, although a plain `git worktree add --detach` of the same commit exits 0. Git copies the file, and `git config --worktree <key> <value>` then fails with 'cannot overwrite multiple values with a single value'. The script exits 1, leaves no directory and no worktree entry, and prints git's message, which names `--replace-all` but not the file to repair. It fails closed and the setup is rare. The line was already there at the approved head 0c5046b, not in the fix commit; it is reported because the dispatch asked about this setup. The Upgrade note does not list this refusal. Remedy, tried in a copy: `['config', '--worktree', '--replace-all', key, value]` gives exit 0 and no hook runs. The same setting once in `config.worktree`, or twice in the local config, is accepted. |
| 4 | `scripts/review-worktree.ts:60` | NONE | **INFO** | Two sentences of the new read-back say more than what happens. (a) The refusal compares text, so a file that `config.worktree` includes with `core.fsmonitor=0` is refused with 'core.fsmonitor stays on', although the monitor is off. (b) The comment on line 60 says a file that the copied config includes 'wins over what was just written'. It wins only when the include stands below the section git writes to: with a `config.worktree` that holds only the include, the script exits 0, no hook runs and the written value wins. 'Can win' would be true. Both are harmless: (a) fails closed and (b) is wording. |
