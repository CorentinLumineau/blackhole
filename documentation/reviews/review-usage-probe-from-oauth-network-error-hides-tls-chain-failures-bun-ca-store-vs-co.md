---
type: review
summary: "Review artifact for issue #2031 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-07
last_updated: 2026-12-07
issue: 2031
---

# Review: `blackhole/issue-2031` (4e4acbd)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #2041, branch `blackhole/issue-2031`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 0 BLOCK/WARN row(s) for issue #2031, 2 deferred |

## Findings

_No BLOCK/WARN findings at merge-readiness._


### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/lib/claude-oauth-usage.test.ts:149` | V-PARETO-02 | WARN | Test coverage gap on the security path: the allowlist-rejection cases (`bad ${SENTINEL}`, 'lower_case', 42, null) put the bad code only on error.code. No test puts a sentinel-bearing code on error.cause.code. The implementation handles it: an executed probe with cause.code = 'x <token>' gives 'network error'. But a refactor that checked the shape only on the top-level code would still pass the suite. Add one cause-path case, e.g. cause: { code: `bad ${SENTINEL}` } -> 'network error'. | #2042 |
| 2 | `scripts/lib/claude-oauth-usage.ts:18` | V-PARETO-02 | WARN | ERROR_CODE_SHAPE /^[A-Z][A-Z0-9_]*$/ drops Bun's CamelCase network codes. Executed on Bun 1.4.2: a fetch to 127.0.0.1:1 rejects with code 'ConnectionRefused', which the shape rejects, so a refused connection under Bun (this script's runtime) still reads a bare 'network error'. The pattern also has no length bound: an executed 100000-character uppercase code is echoed in full. TLS codes are unaffected: a local self-signed server gives top-level code 'DEPTH_ZERO_SELF_SIGNED_CERT', which matches. The behaviour follows the plan, so this is an improvement, not an Objective failure. Allowing [A-Za-z][A-Za-z0-9_]{0,63} would keep bearer tokens out (they contain '-') and name Bun's codes. | #2042 |
