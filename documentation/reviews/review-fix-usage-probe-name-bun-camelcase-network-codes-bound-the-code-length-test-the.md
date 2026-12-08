---
type: review
summary: "Review artifact for issue #2042 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-08
last_updated: 2026-12-08
issue: 2042
---

# Review: `blackhole/issue-2042` (50e86fc)

**Verdict: LGTM** — 0 BLOCK, 1 WARN at merge-readiness.

Diff: PR #2048, branch `blackhole/issue-2042`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 1 BLOCK/WARN row(s) for issue #2042 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/claude-oauth-usage.ts:18` | V-PARETO-02 | **WARN** | Defense in depth: the widened ERROR_CODE_SHAPE echoes any dash-free value of 1-64 chars in [A-Za-z0-9_], so the token guard rests on real bearer tokens containing '-' or exceeding 64 chars (executed: code 'sk_ant_oat01_ABCdef' -> 'network error (sk_ant_oat01_ABCdef)'; a 64-char alnum value is echoed, 65 is not). No runtime path is known to put the token on error.code, so this is not a vulnerability. Cheap hardening: networkErrorMessage could also refuse a code that is a substring of the bearer token, which fetchOAuthUsage already holds. The PR body's claim 'A bearer token contains -, so it cannot match' holds only for the sk-ant-oat01- format. |
