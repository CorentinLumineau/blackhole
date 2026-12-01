---
type: review
summary: "Review artifact for issue #1702 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-01
last_updated: 2026-12-01
issue: 1702
---

# Review: `blackhole/issue-1702` (bf4fd02)

**Verdict: LGTM** — 0 BLOCK, 3 WARN at merge-readiness.

Diff: PR #1737, branch `blackhole/issue-1702`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 3 BLOCK/WARN row(s) for issue #1702 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `.blackhole/config.json:null` | V-PARETO-02 | **WARN** | Process: implementer-1702 ran bun run verify with TESTLOCK_MIN_MB=1200, below the config testlock_carveout 2000MB self-gate and the 2500MB brief floor. No harm observed; future briefs forbid lowering the floor. |
| 2 | `scripts/mercure-drift-issue.test.ts:29` | V-SCOPE-02 | **WARN** | File is outside the plan Touch-Paths, and the plan has no `## Scope Amendments`. It is disclosed in the PR body and necessary: the watermark bump makes 9.18.0 non-drifted, so the old fixture would fail. It is not a V-TEST-10/11 weakening. The `drifted` fixture still drives the create, exists and prefix tests. The non-drift skip loop and the `runMercureDriftIssue` cases (`9.16.9`, `REVIEWED_MERCURE.version`) still assert the no-drift outcome. The other out-of-Touch-Paths files are in scope: the `plugins/blackhole*/scripts/lib/mercure-compat.ts` mirrors are generated copies of a Touch-Path file, `documentation/INDEX.md` is regenerated, and the plan and research notes are carried staged artifacts. The plan's claim that no generated dist tree changes was inaccurate. The two plugin mirrors of `mercure-compat.ts` changed. |
| 3 | `scripts/mercure-drift-issue.test.ts:33` | V-PARETO-02 | **WARN** | The PR body says the fixtures are 'decoupled from the watermark', but they are not. `drifted = mercureCompanion('9.19.0')` and the literals 'reviewed 9.18' / 'newer than the reviewed 9.18' (lines 29, 33, 37) still hardcode the current watermark minor. The next `REVIEWED_MERCURE` bump to 9.19 will break this test again. Deriving the fixture from `REVIEWED_MERCURE.version` would remove the coupling. This is a follow-up and is not requested in this PR. |
