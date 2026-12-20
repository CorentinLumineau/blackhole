---
type: plan
summary: "Resolve the run-context forge channel against the configured forge so Gitea and GitLab repos stop reporting gh"
status: archived
outcome: implemented
review_trigger: "on issue-close #2605"
created: 2026-12-20
last_updated: 2026-12-20
adopted_pr: 2614
---
# Plan - Issue #2605

## Objective
Make `run-context` resolve the forge channel against the repo's configured forge, so a Gitea or GitLab repo no longer reports `forge gh` just because `gh auth status` succeeds for github.com. Retroactive plan for the already-open PR #2614 (adopted, ADR-084): the diff gates `ghAuthenticated` and the `GH_TOKEN`/`GITHUB_TOKEN` rest channel on `githubForge` (`scripts/run-context.ts`), and `routeRunContext` takes a `nonGithubForge` option that turns the no-channel case into a warning naming the adapter instead of a `missing` entry (`scripts/lib/run-context.ts`). Pareto 5 x (11-4) = 35, above the gate.

Root cause: `ghAuthenticated` came from `checkForgeAuthSync('github')` regardless of `config.forge`, and the rest channel from any GitHub token env var, so both channels were claimed on a repo they cannot reach. The review's open findings (F-01776, F-01778, F-01779) are carried as tasks below.

## Touch-Paths
- `scripts/run-context.ts`
- `scripts/lib/run-context.ts`
- `scripts/run-context.test.ts`
- `scripts/lib/run-context.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerated copies of `run-context.ts` / `lib/run-context.ts` under `.cursor/scripts`, `codex-skills/scripts`, `plugins/*/scripts`)

## Documentation Impact
None — internal script behaviour fix; no companion or consumer doc changes (route docs_impact false).

## Task Steps
1. **Gitea/GitLab gating (already in PR #2614)**: `ghAuthenticated` and the rest token are computed only when `githubForge` (`!resolvedForge.ok || resolvedForge.forge === 'github'`); `routeRunContext` warns with the adapter name when `nonGithubForge` is set and no channel exists. — **AC**: `bun run scripts/run-context.ts --tools agent,background-agents,ask-decision --no-write` in a repo with `forge: gitea` prints `forge none`, not `forge gh`.
2. **F-01779 (V-TEST-05, WARN)**: in `scripts/run-context.test.ts`, extend the Gitea test to assert the new warning text (`forge: gitea repo; gh porcelain commands cannot reach it`); in `scripts/lib/run-context.test.ts`, add unit tests for `routeRunContext(ctx, { nonGithubForge: 'gitea' })`: no channel yields a warning and no `forge:` entry in `missing`; without the option the `missing` entry is unchanged; a present channel ignores the option. — **AC**: the new tests fail when the `nonGithubForge` branch is removed and pass with it; run scoped through `with-test-lock`, one file at a time.
3. **F-01776 (V-BUILD-01, BLOCK)**: run `bun run build` and commit the 14 regenerated copies of `run-context.ts` / `lib/run-context.ts` under `.cursor/scripts`, `codex-skills/scripts` and `plugins/*/scripts`. — **AC**: after the build, `git status` shows no uncommitted generated-tree changes and the PR diff includes every regenerated copy.
4. **F-01778 (V-FIX-01, BLOCK)**: add a Root-Cause Decision Record to the PR body naming the root cause above and the harder alternative considered (resolve the channel from the forge adapter for every forge instead of gating the two GitHub channels). — **AC**: `gh pr view 2614 --json body` contains a Root-Cause Decision Record section.
5. **Verify integrity**: local typecheck/lint of the touched files and one focused spec per test file only; push and read CI for the full suite (ci-first-verification). — **AC**: CI on the pushed head is green, job names and statuses quoted.

## Sprint Contract
Close #2605 via PR #2614 once F-01776, F-01778 and F-01779 are resolved; no change outside Touch-Paths.
