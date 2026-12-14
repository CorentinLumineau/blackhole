---
type: analysis
summary: "Pre-plan evidence for issue 2348: the decide-round publish step runs git push origin HEAD to the target branch, which sends every unpushed commit on HEAD, not only the decision commit. Catalogues the push, refusal and config conventions in decide-round.ts against the explicit-commit pattern in state-branch.ts and stack-merge.ts, and flags decide-round.test.ts lines 411-417 which pin the direct target-branch push that a fix would change."
status: current
created: 2026-12-14
last_updated: 2026-12-14
review_trigger: "on file change"
issue: 2348
confidence: 80
computed_at_revision: null
---

# Issue #2348 analysis: campaign-record decision pushes state commits to the target branch

Scope: pre-plan evidence for `planner.md` Standard Track. Read-only; no fix is proposed here.

Revision caveat: the #2348 entry in `.blackhole/queue.json` (`issues["2348"]`) carries no `route` object, so no `route.revision` was available. `computed_at_revision` is therefore `null`, not a guessed value.

## Conventions Catalog

Declared touch path: `scripts/lib/campaign-status/decide-round.ts` (`touch_paths` in the queue entry).

| Pattern | Source | Usage (non-test production sites) | Note |
|---------|--------|-----------------------------------|------|
| Commit only decision files, then push `HEAD:<target>` | `scripts/lib/campaign-status/decide-round.ts:173-178` (`systemPublishDeps.commitAndPush`) | 1 site (`decide-round.ts:177`) | The defect: `HEAD:<branch>` pushes every commit on HEAD not yet on origin, not only the one just made. |
| Push one explicit commit object to a ref | `scripts/lib/state-branch.ts:472` (`${commit}:refs/heads/${STATE_BRANCH}`) | 1 site | Pushes exactly the commit it created. |
| Push one explicit commit object to a ref | `scripts/lib/stack-merge.ts:216` (`${sha}:refs/heads/${branch}`) | 1 site | Same shape as above. |
| Refuse tracked-state write when behind or off target | `scripts/lib/repo-state-kind.ts:45` (`checkStateWrite`), called at `decide-round.ts:207` | 1 call site | Existing guard, runs before the push. |
| Read `target_branch` from campaign config, default `main` | `scripts/campaign-record.ts:241-244` (`systemPublisher`) | `target_branch` appears on 42 non-test lines under `scripts/` | No `state_publish` key exists in code or in `.blackhole/config.json` (grep found none). |
| Injectable publish seam for tests | `decide-round.ts:164-168` (`PublishDeps`), `decide-round.test.ts:409` | 1 test seam | Tests can replace the git calls. |

Counts are from `grep` over `scripts/` and `src/`, excluding `*.test.*`. `test-fixtures.ts:269,276` also use `HEAD:` pushes but are test helpers and are excluded.

## Architecture Coherence

- The defect is local. It sits in `systemPublishDeps.commitAndPush`, behind the injectable `PublishDeps` seam. The caller (`campaign-record.ts`) and the refusal guard (`checkStateWrite`) are not the problem.
- The fix shape already exists in the codebase. `state-branch.ts` and `stack-merge.ts` push an explicit commit object to a ref. Switching decide-round to that form would follow an existing convention rather than add a new variant (no V-INT-03 new-pattern concern).
- The issue offers two options: a new config key (`state_publish: pr|direct|none`), or a default that stays local. A new key is a new configuration surface. The repo has a precedent for opt-in flags (`docs_governance.enabled`, present in `.blackhole/config.json`).
- Test impact: `decide-round.test.ts:411-417` asserts `State: pushed target-branch` for decision, park and resolve on a tracked repo. Any fix that stops the default direct push changes behaviour these tests pin. The plan must state that expected change. `decide-round.test.ts:519` only asserts that `commitAndPush` is a function, so no current test covers unrelated unpushed commits on HEAD.
- Governance wording: `.claude/rules/blackhole-protocol.md` says direct commits to `main` are "strictly blocked (V-BRANCH-01)". The V-code table row for V-BRANCH-01 is "Force-push to protected branches", severity BLOCK. It does not cover a plain fast-forward push. The issue's objection therefore rests on the prose rule, not on the V-code row. The planner should not cite V-BRANCH-01 as the enforcing code for a non-force push.
- Inference, not executed: the `HEAD:<branch>` push behaviour (pushing every commit ahead of origin) follows from git refspec semantics as read in the code. This analysis did not run the push, and the issue's 2026-12-14 report is not independently reproduced here.

## Performance Baselines

No measurable baseline exists for this surface. The push runs once per decide round, and the repo holds no latency or query-count figures for it. No numbers are cited.
