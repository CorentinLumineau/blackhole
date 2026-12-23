---
type: review
summary: "Review artifact for issue #2997 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-23
last_updated: 2026-12-23
issue: 2997
---

# Review: `claude/issue-2997` (5c29c3b)

**Verdict: LGTM** — 0 BLOCK, 2 WARN at merge-readiness.

Diff: PR #3004, branch `claude/issue-2997`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 2 BLOCK/WARN row(s) for issue #2997 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/pr-dependencies.ts:422` | V-PARETO-02 | **WARN** | Outside this diff, and a stack command the contract test cannot see: the `restack` command that pr-deps-sync prints (forge-sync.md says the orchestrator runs it) has no `--forge`, so stack-repair.ts defaults to github on a Gitea campaign. Gitea does produce these restack rows (only gitlab is excluded). Pass the adapter's forge into the template and add a test assertion on the printed command. |
| 2 | `scripts/stack-docs-contract.test.ts:54` | V-TEST-05 | **WARN** | The new playbook contract test does not guard one of the edits it covers. `includes('--forge <config.forge>')` is also true for the old optional form `[--forge <config.forge>]`: run on origin/main's merge-gate.md, the `repair` command already satisfies it, so putting the brackets back keeps the test green. The `parent-landed` check at line 58 is `.filter(...).every(...)`, which passes when no command matches (the `length > 5` guard does not cover that subset). The test still fails on base for the phase-loop.md commands. Fix: reject `[--forge` and assert the parent-landed subset is non-empty. |
