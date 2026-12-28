---
type: review
summary: "Review artifact for issue #3190 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-28
last_updated: 2026-12-28
issue: 3190
---

# Review: `claude/issue-3190` (4ef9035)

**Verdict: LGTM** — 0 BLOCK, 2 WARN at merge-readiness.

Diff: PR #3947, branch `claude/issue-3190`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 2 BLOCK/WARN row(s) for issue #3190 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/unit-size.ts:76` | V-API-01 | **WARN** | Low confidence that this matters in practice; verify before acting. R6 counts the wave unit's members, not the queue's group_members. With recorded group [1,2] in milestone mode, lead #1 at implement, member #2 'in-flight' with no PR or dispatch, and a plan of 13 files, 4 domains and 13 tasks: origin/main refuses with three R6 violations, while the head accepts, record-group reports changed=[] and the group stays recorded. With the member skipped as peer-claim the head also accepts, but record-group then dissolves the group, and replanning rests on the playbook. The live-member state looks like an interrupted or incoherent queue, and group-check already measures files and domains (not plan tasks) at plan time. [low-confidence finding: verify before acting — confidence 60] |
| 2 | `scripts/plan-quality-gate.ts:51` | V-DOCFACT-01 | **WARN** | Pull request description, Reuse Check entry: it says wave-plan-rules.ts and plan-quality-gate.ts are the only two callers of checkUnitSize under scripts/. That is true of the base only. At head plan-quality-gate.ts calls planOverruns, and wave-plan-rules.ts is the only non-test caller. A description edit is enough; no code change. [low-confidence finding: verify before acting — confidence 75] |
