---
type: plan
summary: "Redact security-sensitive deferred discoveries in the text dashboard filed section via redactFindingSummary"
status: archived
outcome: implemented
review_trigger: "on issue-close #2274"
created: 2026-12-11
last_updated: 2026-12-11
issue: 2274
---

# Plan - Issue #2274

## Objective

Redact the summary of a security-sensitive deferred discovery in the text dashboard's "Issues filed (deferred discoveries)" section by default, reusing `redactFindingSummary` from `scripts/lib/campaign-status/security-text.ts` (the helper #2272 added). `renderFiledSection` (`dashboard.ts:137`) prints `f.summary` raw; `renderLedgerOpenSection` (`dashboard.ts:191`) is the call-site pattern to mirror. `--include-security-text` already sets `withhold` to `null` in `formatDashboard` (`dashboard.ts:396`), so it unlocks the section with no new flag. The `--json` report does not build a filed-discoveries list (`discoveryFilings` is not referenced in `report.ts`), so nothing changes there.

Pareto: Gain 5, Effort 2, Priority 5 x 9 = 45 (>= 30).

## Touch-Paths
- `scripts/lib/campaign-status/dashboard.ts`
- `scripts/lib/campaign-status/dashboard.test.ts`

Plus all generated dist trees per `scripts/lib/build/targets.ts` (no hand edits; regenerate with `bun run build` if a target mirrors `scripts/lib/**`).

## Documentation Impact
None - internal rendering fix; the existing security-text redaction contract is unchanged and `--include-security-text` semantics are untouched.

## Task Steps
1. Add a failing test in `dashboard.test.ts` (next to the `formatDashboard security text` describe near line 330, reusing its `opts` shape): a ledger finding `{ vcode: 'V-SEC-03', status: 'deferred', deferred_to_issue: 55, summary: 'SECRET-DEFERRED' }` plus a clean `{ vcode: 'V-DRY-02', status: 'deferred', deferred_to_issue: 56, summary: 'CLEAN-DEFERRED' }`. Default output must not contain `SECRET-DEFERRED`, must contain `- **#55** — details withheld (security-sensitive) (\`V-SEC-03\`)` and `CLEAN-DEFERRED`; with `includeSecurityText: true` it must contain `SECRET-DEFERRED`.
2. Change `renderFiledSection(filed, withhold: SecurityLookup | null = null)` to print `redactFindingSummary({ vcode: f.vcode, issue_ref: f.issue, summary: f.summary }, withhold)` instead of `f.summary`; pass `withhold` at the call site (`dashboard.ts:450`). `issue_ref: f.issue` also withholds a filed issue that is itself security-sensitive per the lookup. Keep `discoveryFilings`' return shape unchanged (its `toEqual` test at `scripts/campaign-status.test.ts:287` stays green).
3. Run the campaign-status tests and lint.

## Task Breakdown
- [ ] **TDD Baseline**: run `bun test scripts/lib/campaign-status/dashboard.test.ts scripts/campaign-status.test.ts`. - **AC**: pass/fail counts quoted.
- [ ] **Write failing test** for the deferred V-SEC finding in the filed section (default redacted, `includeSecurityText` unredacted, clean row intact). - **AC**: the new test fails before the change because `SECRET-DEFERRED` appears in default output.
- [ ] **Redact in `renderFiledSection`** via `redactFindingSummary`, wired from `formatDashboard`'s `withhold`. - **AC**: new test passes; `grep -n "f.summary" scripts/lib/campaign-status/dashboard.ts` shows no raw print in `renderFiledSection` (scope: that file; no exemptions); no file outside Touch-Paths modified.
- [ ] **Verify integrity**: campaign-status tests plus `bun run lint`/typecheck as the repo defines. - **AC**: green output quoted.

## Sprint Contract
- Acceptance criteria 1-3 of #2274 map to Task Steps 2, 2 (`includeSecurityText` path), and 1.
