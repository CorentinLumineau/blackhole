---
type: review
summary: "Review artifact for issue #1628 (CHANGES REQUESTED)"
status: current
review_trigger: "on file change"
created: 2026-11-30
last_updated: 2026-11-30
issue: 1628
---

# Review: `blackhole/issue-1628-b1` (630494e)

**Verdict: CHANGES REQUESTED** — 1 BLOCK, 3 WARN at merge-readiness.

Diff: PR #1696, branch `blackhole/issue-1628-b1`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 6 BLOCK/WARN row(s) for issue #1628 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/release-cadence.ts:247` | V-TEST-01 | **BLOCK** | New defaultCommitVerified (the isVerified default that must match decideCut) has no test. The ancestry direction, the green-run selection and the fail-closed catch are never exercised, because every test injects a mocked isVerified. The sibling verifyFreshness has an extracted, injected seam with tests at release-cadence.test.ts:585-640. A flipped isAncestor argument or a dropped green check would |
| 2 | `scripts/release-cadence.ts:317` | V-INT-01 | **WARN** | immediatePending is true for any immediate commit in latestTag..HEAD with no check that the commit is covered by the green Verify run V. ADR-063 M2 requires the immediate class's trigger commits to be ancestors of V, and decideCut enforces it with isVerified(c.sha) (scripts/lib/release-policy.ts, decideCut). verifySucceeded(HEAD) only requires some green V to be an ancestor of HEAD, so a hooks or  |
| 3 | `scripts/release-cadence.ts:251` | V-PAT-03 | **WARN** | defaultCommitVerified catches any error from gh api or git and returns false without logging. This is low-confidence as a defect, because it is a deliberate fail-closed design. When gh fails, an immediate-class commit then never cuts and nothing says why. The sibling verifyFreshness logs 'Verify freshness could not be determined'. Pass a log callback and report the reason. |
| 4 | `src/references/phase-loop.md:185` | V-PARETO-02 | **WARN** | The live merge-gate call to `scripts/merge-risk.ts` does not pass `--config`, so `release.version_bump: per-pr` has no effect on the merge hold in any campaign until that file is updated. The default `at-cut` equals today's behaviour, so nothing regresses. The file is outside the plan's Touch-Paths, which the PR body states. File a follow-up (gain about 6, effort about 2) to pass `--config <abs .blackhole/config.json>` there before PR-B2 relies on the declaration. Not a blocker for this PR. |
| 5 | `commit 630494efd:0` | V-GIT-01 | **INFO** | The commit subject is truncated: the title spills into the body, giving 'release.v…' followed by '…ersion_bump (ADR-072)'. The PR title is intact and the Closes/Part-of linkage is present, so a squash merge is unaffected. Cosmetic only. |
| 6 | `scripts/release-cadence.ts:331` | V-INT-05 | **INFO** | PR body evidence predates the fix commit: it quotes 106 pass and 'the only importers' for the first head. It does not mention the new ReleaseCadenceDeps.isVerified dep. Re-run the scoped tests at 36d52da (107 pass) and refresh the body. |
