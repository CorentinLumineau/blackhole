---
issue: 2031
rulings_checked_at: 0
ruling_conflicts: []
type: plan
status: archived
outcome: implemented
summary: "Append the fetch error code and a CA hint to the usage-probe OAuth 'network error' message so TLS chain failures behind a proxy diagnose themselves"
review_trigger: "on file change"
created: 2026-12-07
last_updated: 2026-12-07
---

# Plan - Issue #2031: usage-probe --from-oauth hides TLS chain failures

## Objective

`fetchOAuthUsage` (`scripts/lib/claude-oauth-usage.ts:49-52`) maps every non-timeout fetch failure to the literal `network error`. Make it `network error (<CODE>)` when the thrown error (or its `cause`) carries a code, and for TLS/certificate codes add `; try NODE_USE_SYSTEM_CA=1`. The token must still never reach a message.

Root cause: the catch block reads only `error.name` and discards `error.code`. Harder alternative considered: pass the error's own message through. Rejected, because the existing test (`claude-oauth-usage.test.ts:116-124`) and the file header contract forbid a caught error's message in output (it can carry the bearer token).

Pareto: Gain 5, Effort 2, Priority 45 (>= 30).

## Touch-Paths

- `scripts/lib/claude-oauth-usage.ts`
- `scripts/lib/claude-oauth-usage.test.ts`

## Task Steps

1. Red first: add tests in `claude-oauth-usage.test.ts` (use the existing `SENTINEL` token fixture):
   - fetch rejects with `Object.assign(new Error(\`x ${SENTINEL}\`), { code: 'ECONNREFUSED' })` -> message is exactly `network error (ECONNREFUSED)`, no sentinel.
   - code on `error.cause.code` (undici shape) is read the same way.
   - code `PATH_LENGTH_EXCEEDED` (also `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `SELF_SIGNED_CERT_IN_CHAIN`, `CERT_HAS_EXPIRED`) -> message ends with the hint `try NODE_USE_SYSTEM_CA=1`.
   - a `code` that is not `^[A-Z][A-Z0-9_]*$` (e.g. a string embedding the sentinel, or a non-string) is ignored -> plain `network error`.
   - the existing plain `Error` test (`:116-124`) still expects `network error`.
2. Green: in `claude-oauth-usage.ts` add a small `fetchFailureMessage(error)` helper used by the catch at `:49-52`. It reads `code` from the error, else from `error.cause`, accepts it only when it matches `^[A-Z][A-Z0-9_]*$` (the allowlist shape is what keeps the token out), and appends `(<code>)`. Treat as TLS when the code is `PATH_LENGTH_EXCEEDED`, or starts with `CERT_`, `ERR_TLS_`, `UNABLE_TO_`, or `SELF_SIGNED_`, or `DEPTH_ZERO_SELF_SIGNED_CERT`, and then append `; try NODE_USE_SYSTEM_CA=1`. Timeout/AbortError behaviour is unchanged.
3. Leave the `response.text()` catch at `:56-58` on the same helper so both `network error` sites stay consistent (one source, `V-DRY-01`).
4. Update the file's header comment line on `OAuthUsageError` (`:14-15`) to state that a message may now carry an allowlisted error code, never an error message.
5. Documentation Impact: `documentation/plans/plan-usage-read-claude-usage-from-the-oauth-usage-endpoint-so-catchup-works-without-a.md:67` lists errors as fixed strings including `network error`. Do not edit the historical plan; None otherwise (no public API or config change).

## Acceptance Criteria

- **AC1**: `bun test scripts/lib/claude-oauth-usage.test.ts` passes, including the five new cases above.
- **AC2**: for a rejection with `code: 'PATH_LENGTH_EXCEEDED'` the thrown `OAuthUsageError.message` contains both `PATH_LENGTH_EXCEEDED` and `NODE_USE_SYSTEM_CA=1`.
- **AC3**: no test message contains the sentinel token (existing `not.toContain(SENTINEL)` assertions retained).

## Execution notes

Run only the one focused spec locally (CI-first rule); CI runs the rest. Threat check: no auth/endpoint change, token handling unchanged; the code allowlist regex is the only new output channel.
