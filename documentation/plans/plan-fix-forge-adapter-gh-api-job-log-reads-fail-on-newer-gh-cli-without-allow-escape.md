---
type: plan
summary: "Plan for issue #1823: pass --allow-escape-sequences for gh api job log reads, with older-gh fallback"
status: archived
outcome: implemented
review_trigger: "on file change"
created: 2026-12-03
last_updated: 2026-12-03
---
# Plan: issue 1823, pass --allow-escape-sequences for gh api job log reads

## Objective
`runGhApiText` fails on newer `gh` when an Actions job log holds ANSI escape sequences, breaking `ci-diagnosis.ts` job-log reads. Pass `--allow-escape-sequences`, and fall back cleanly on an older `gh` that rejects the flag.

## Touch-Paths
- `scripts/lib/forge-adapter/cli.ts`
- `scripts/lib/forge-adapter/cli.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Codebase Conventions
- `runGhApiText` is the single raw-text `gh api` entry point; `GitHubForgeAdapter.getJobLog` and `getFailedRunLog` both go through it, so the fix lives there and not in `github.ts`.
- Reuse the existing `runGh` and `runGhText` helpers; no new utility (V-INT-02).
- Tests spy `childProcess.spawnSync` and assert the exact argv, following the neighbouring `runGhApiText` test.

## Task Steps
1. In `runGhApiText`, call `runGh(['api', '--allow-escape-sequences', endpoint], options)`; return stdout on status 0.
2. If stderr matches /unknown flag/i and names the flag, retry once via `runGhText(['api', endpoint], options)`.
3. Any other failure throws an Error carrying trimmed stderr, else stdout, else `gh api <endpoint> failed`.
4. Update the existing argv assertion and add two tests: fallback on unknown flag, and no retry on another failure.

## Acceptance Criteria
- **AC**: `runGhApiText` invokes spawnSync with argv `['api','--allow-escape-sequences',endpoint,...]` (cli.test.ts, argv assertion).
- **AC**: when stderr is `unknown flag: --allow-escape-sequences`, a second spawnSync call uses argv `['api', endpoint]` and its stdout is returned.
- **AC**: for stderr `HTTP 403`, the call throws containing `HTTP 403` and spawnSync is called exactly once.
- **AC**: CI is green on the PR head (no local test run).
