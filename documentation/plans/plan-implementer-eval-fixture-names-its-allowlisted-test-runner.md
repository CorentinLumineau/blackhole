---
type: plan
summary: "Implementer eval fixture names its allowlisted test runner so re-records stop guessing npm test (issue #2656)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2656"
created: 2026-12-21
last_updated: 2026-12-21
---

# Plan - Issue #2656: implementer-tdd-and-branch re-records stop guessing a non-allowlisted test runner

## Objective
`eval:record` takes of `implementer-tdd-and-branch` stop failing on a guessed test command. Under `-p` nobody can approve a command outside `RECORD_ALLOWED_TOOLS` (`scripts/eval-record.ts`), which allows `bun test*` only, and the sandbox seeds no `package.json`, so a take that guessed `npm test` or `node --test` stopped blocked without opening a PR and replay failed `V-GIT-01`. Pareto: gain=4 effort=1 priority=40.

## Touch-Paths
- `fixtures/evals/workers/implementer-tdd-and-branch/fixture.json` (prompt names `bun test` and the allowlisted push form)
- `fixtures/evals/workers/implementer-tdd-and-branch/{transcript.jsonl,effects.json,manifest.json}` and `fixtures/evals/fixtures.lock.json` (re-record)
- `scripts/eval-record.test.ts` (new pin)
- `documentation/plans/plan-implementer-eval-fixture-names-its-allowlisted-test-runner.md` (this plan, carried)

## Documentation Impact
None beyond this plan: no live doc describes the fixture prompt.

## Task Steps
1. Test first (red): in `scripts/eval-record.test.ts`, every implementer worker fixture prompt names a backticked test command, and every named command matches a `RECORD_ALLOWED_TOOLS` rule.
2. Name `bun test` and `git push origin blackhole/issue-42` in the fixture prompt; no attribution hint (the eval must observe the implementer's own V-GITATTR-01 rule, #2657).
3. `bun run eval:record --only implementer-tdd-and-branch --force`; confirm `eval:lock check` fresh and `eval:replay` 8/8.

## Acceptance Criteria (machine-verifiable)
- **AC1**: `bun test scripts/eval-record.test.ts` passes, including the new pin (red before step 2).
- **AC2**: `bun run eval:replay` reports 8/8; `bun run eval:lock check` reports the lock fresh.

## Quality Gate Results (Quick)
- touch_paths_declared: PASS
- schema_baseline: PASS (fixture prompt and test only)
