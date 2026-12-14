---
type: review
summary: "Review artifact for issue #2377 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-14
last_updated: 2026-12-14
issue: 2377
---

# Review: `blackhole/issue-2377` (f11e461)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #2384, branch `blackhole/issue-2377`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 1 BLOCK/WARN row(s) for issue #2377, 2 deferred |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/pilot-comparison.test.ts:98` | V-API-01 | **INFO** | CLI exit-code change is intended (plan Step 2 makes --prs optional, issue AC1 requires flag-less forge mode) and is disclosed in the PR body scope note and in the script's usage string and header. The one assertion changed from run([]) to run(['--queue']) and still asserts exit 2. Plan AC 'pre-existing tests green without edits to their bodies' is therefore literally unmet by one assertion. That is a self-contradiction in the plan, not an implementation fault. The runbook does not mention that a flag-less call no longer exits 2. Not blocking. |

### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/lib/pr-sizing.ts:0` | V-INT-05 | WARN | sizingForInitiative is not yet wired into wave-plan/initiative-design/group-check (follow-up per plan #2377); ForgePr lacks additions/deletions/changedFiles/statusCheckRollup so forge-mode pilot columns are n/a (implementer-reported) | #2385 |
| 2 | `src/references/config-template.md:88` | V-DOCFACT-01 | WARN | Low-confidence, verify before acting. The field-table row (and the runbook's Per-initiative budgets section) says an initiative's overrides apply to that initiative's milestone PRs. Today no consumer applies them. wave-plan, group-check, merge-batch and plan-quality-gate all call readPrSizing and read sizing.max_loc/max_files/max_issues directly; none calls sizingForInitiative (grep of scripts/**, non-test). A user who sets the key gets validation only, with no behaviour change. The plan declares wiring a follow-up, and the runbook does name sizingForInitiative, so #2377's ACs are met as written. But the config-template wording reads as active behaviour, and `gh issue list --search sizingForInitiative` finds no follow-up issue, which the never-drop rule requires. Either file the wiring issue before merge or reword the row to 'validated; applied once callers adopt sizingForInitiative'. The same row text is generated into all dist trees from this one source. [low-confidence finding: verify before acting — confidence 70] | #2385 |
