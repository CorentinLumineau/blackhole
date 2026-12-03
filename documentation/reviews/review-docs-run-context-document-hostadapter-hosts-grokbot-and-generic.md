---
type: review
summary: "Review artifact for issue #1772 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-03
last_updated: 2026-12-03
issue: 1772
---

# Review: `blackhole/issue-1772` (7c7ad46)

**Verdict: LGTM** — 0 BLOCK, 1 WARN at merge-readiness.

Diff: PR #1833, branch `blackhole/issue-1772`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 1 BLOCK/WARN row(s) for issue #1772 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `src/references/run-context.md:8` | V-DOCFACT-01 | **WARN** | Low-confidence, verify before acting: the new intro says grokbot/generic 'record usage none unless --usage-file <path> supplies a reading', but scripts/run-context.ts takes no --usage-file flag and calls usageSourceFor(host, config, { historyPath }) with no usage file, so the usage block it writes to run-context.json is always none for these hosts. --usage-file is accepted by usage.ts, usage-budget.ts and campaign-status.ts, and the adapter's own unavailableReason text carries the same hint. Suggest rewording to say the --usage-file reading is supplied to those readers, not to run-context.ts. Same wording is mirrored in the 9 build copies. [low-confidence finding: verify before acting — confidence 62] |
