---
type: review
summary: "Review artifact for issue #2929 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-23
last_updated: 2026-12-23
issue: 2929
---

# Review: `claude/issue-2929` (888f970)

**Verdict: LGTM** — 0 BLOCK, 3 WARN at merge-readiness.

Diff: PR #2930, branch `claude/issue-2929`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 3 BLOCK/WARN row(s) for issue #2929 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/drain-shape.ts:1` | V-DOC-05 | **WARN** | Low-confidence, judgment call. The reason 'the state write guard is loaded on CLI starts, so planner and forge modules must not follow' is stated in three places: the drain-shape.ts header, the wave-receipt.ts header and the new guard test comment. Each also states a constraint local to its file. If tightened, keep it once at the guard test and point to it from the two headers. [low-confidence finding: verify before acting — confidence 55] |
| 2 | `scripts/lib/drain-shape.ts:6` | V-DOC-01 | **WARN** | Low-confidence, internal helpers only. isObject and isNumberList were private in pr-drain.ts and are now exported from drain-shape.ts with no docstring. [low-confidence finding: verify before acting — confidence 60] |
| 3 | `scripts/lib/drain-shape.ts:6` | V-PARETO-02 | **WARN** | Optional, not for this PR. isObject has the same body as the one exported by scripts/lib/worker-json/predicates.ts:5, and other local copies exist under scripts/lib. It is moved code, not a new implementation, so it is not V-INT-02. Importing predicates.ts here would also pull ../pareto.ts into the guard's load path. |
