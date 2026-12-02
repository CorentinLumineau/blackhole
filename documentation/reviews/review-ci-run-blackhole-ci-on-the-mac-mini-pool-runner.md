---
type: review
summary: "Review artifact for issue #1814 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-02
last_updated: 2026-12-02
issue: 1814
---

# Review: `blackhole/issue-1814` (44d4e23)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #1815, branch `blackhole/issue-1814`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 0 BLOCK/WARN row(s) for issue #1814, 6 deferred |

## Findings

_No BLOCK/WARN findings at merge-readiness._


### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `.github/workflows/pr-lint.yml:22` | V-SEC-01 | WARN | Reasoned, not executed. A same-repo `pull_request` from any user with branch-write access runs checked-out PR code, including `bun install` lifecycle scripts, on the persistent Mac mini pool. That is the owner-accepted trust boundary: the allow-list is push or `head.repo.full_name == github.repository`, and a fork or null head falls back to hosted. The PR comment says the pool runners are ephemeral. This repo has no dependabot.yml, so no bot-authored same-repo PRs reach the pool today. Keep the pool runners ephemeral and credential-free. | #1822 |
| 2 | `.github/workflows/verify.yml:131` | V-DOCFACT-01 | WARN | The comment, the PR Threat Model DoS row and the plan all claim the hosted `always()` aggregate means the required check always reports even if the Mac mini is offline. The aggregate declares `needs: [verify, claude-plugin-validate]`, so it still waits for a queued pool job. This head shows it: Claude Plugin Validate has been queued about 35 minutes and the aggregate has not started. Hosting it does avoid queuing the aggregate itself and holding the `verify-<ref>` concurrency group, which is a real gain. But with the pool offline or busy the required check stays pending until the job's queue t | #1822 |
| 3 | `.github/workflows/verify.yml:100` | V-CI-01 | WARN | CI state on the head: Claude Plugin Validate is queued for the pool and the aggregate is pending. This is pool capacity (lane max 1, monorepo#6474), not a code defect. The earlier head cc2a31d0 passed this job on the pool, per the PR body. The merge gate must wait for both jobs to finish. The aggregate will also be red until the #1811 trunk fix (#1813) lands, so that merge ordering is a precondition. | #1822 |
| 4 | `.github/workflows/verify.yml:22` | V-INT-02 | WARN | The PR body's Reuse Check line is a hybrid of the 'reusing' and 'none found' forms. It names the trust-split pattern and also says no shared helper exists. My own repo-wide search found no other workflow `runs-on` trust expression, so the negative claim holds. The trust expression is copied across 5 jobs in 3 files. The plan accepts this and the per-job test pins one canonical string. Informational. | #1822 |
| 5 | `documentation/plans/plan-ci-run-blackhole-ci-on-the-mac-mini-pool-runner.md:28` | V-DOCFACT-01 | WARN | The carried plan is now `status: archived`, `outcome: implemented`. It still says agent-claim check and apply use the trust expression (Task Step 2, AC1) and that the pool path is covered. The delivered PR keeps agent-claim hosted on purpose and asserts it never names the pool. That deviation lives only in the PR body, so the durable doc contradicts the shipped workflows. Add a one-line deviation note to the plan, or amend AC1 and Step 2. Not blocking. | #1822 |
| 6 | `scripts/gitleaks-scan.test.ts:173` | V-TEST-05 | WARN | All new gitleaks cases stop at exit 3 (wrong digest) or exit 2 (unsupported platform). None feeds a matching digest to check that the script then goes on to extract the archive. The pinned SHA values are asserted as literals in the test rather than read from the script, so a pin typo that changes both the script and the test the same way passes. Live secret-scan on the pool is the real check of the darwin pin. Under `set -eu`, a failing `sha256sum` or `shasum` exits with its own code, not 3. That cannot happen after a successful curl, so it is ignorable. | #1822 |
