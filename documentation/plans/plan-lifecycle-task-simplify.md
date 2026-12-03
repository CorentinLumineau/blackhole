---
type: plan
summary: "Remove dead CLOSED filter in findOpenDocLifecycleTask, cover its branches, document lifecycle_debt counting semantics"
status: archived
outcome: implemented
review_trigger: "on issue-close #1851"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1851

## Objective
Verify F-01004/F-01006 and act only on what holds: remove the dead CLOSED filter in `findOpenDocLifecycleTask`, pin its remaining branches with tests, and state the `lifecycle_debt` counting semantics once.

## Verification findings
- Forge branch: `readOpenIssues` (`scripts/lib/campaign-status/forge.ts:18`) calls `issueList({state: 'open'})`, so `i.state !== 'CLOSED'` (`scripts/campaign-status.ts:236`) can never exclude anything: dead (V-YAGNI-01). Remove it.
- Queue branch and ledger branch are reachable: forge read fails (`ok:false`) or is skipped (`--no-gh`). Covered by `scripts/campaign-status.test.ts` ~1328-1385 (queue match, ledger match, forge match, merged queue entry excluded). Keep.
- Uncovered sub-conditions inside the ledger branch (summary-prefix miss, status resolved/archived, deferred target already done in queue): add tests rather than delete (they encode never-drop semantics).
- `lifecycle_debt` (`scripts/lib/doc-lifecycle-sweep.ts:196`) is the size of a unique-path set across non_enum, stale_current, archived_open; non_enum needs no queue. `doc-governance.md` § Doc-Tree Health Signal (sixth field) does not state either. Add one sentence there.

## Touch-Paths
- scripts/campaign-status.ts
- scripts/campaign-status.test.ts
- src/references/doc-governance.md (build source of the lifecycle_debt definition) plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`doc-governance.md` § Doc-Tree Health Signal gains the counting-semantics sentence; `scripts/lib/doc-lifecycle-sweep.ts` stays unchanged (code is correct).

## Codebase Conventions
- Tests: bun test, existing `makeLifecycleRepo` / `collectStatusReport` helpers in `campaign-status.test.ts`.
- Edit `src/references/doc-governance.md` and regenerate via `bun run build` (CI regenerates; never hand-edit mirrors). Do not restate in blackhole-state.md (V-DRY-01).

## Task Steps
1. Drop `i.state !== 'CLOSED' &&` from the forge filter. **AC**: grep `CLOSED` in `findOpenDocLifecycleTask` returns 0; existing forge-match test still green in CI.
2. Add tests for the ledger branch: a resolved/archived finding, a finding whose summary lacks the prefix, and a finding whose deferred issue is merged in queue each yield `task: null`. **AC**: three new assertions in `campaign-status.test.ts` pass in CI.
3. In `src/references/doc-governance.md` § Doc-Tree Health Signal sixth-field paragraph, add: counted as unique doc paths (a doc in several buckets counts once) and non-enum statuses are counted even without a queue.json. **AC**: the sentence appears once across src/references; `lifecycle_debt` semantics not duplicated in blackhole-state.md.
4. PR body states code in doc-lifecycle-sweep.ts verified correct, no change.

## Pareto
Gain 3, Effort 2, Priority 27 (below 30 as filed; issue already ready in backlog, tiny chore, proceeding).
