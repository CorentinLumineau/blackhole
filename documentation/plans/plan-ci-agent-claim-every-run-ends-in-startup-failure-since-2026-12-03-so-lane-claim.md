---
type: plan
summary: "Find why every agent-claim run ends in startup_failure and restore lane claim labels"
status: archived
outcome: implemented
review_trigger: "on issue-close #1847"
created: 2026-12-03
last_updated: 2026-12-03
---


# Plan: agent-claim startup_failure on every run (#1847)

## Objective

Every `agent-claim` run (event `pull_request_target`) ends `startup_failure` since 2026-12-03T06:32Z (26 runs, all of them; the last success is 2026-12-02T19:41:50Z). GitHub rejects the workflow before any job is created: the run has 0 jobs, 0 check runs, and `display_title` equals the workflow name. So `apply claim labels` never adds `in-progress:<lane>` / `review:pending`, and `pr-lint` fails V-GIT-01 on lane PRs whose issue lacks `ready` (#1838, #1845). The goal is to identify the cause and restore label application from a lane PR.

Evidence already gathered (read-only, no API error treated as data):
- `.github/workflows/agent-claim.yml` is functionally identical to the last-success version. The only change since is a one-line comment added by #1815 (`d026fde82`, 2026-12-02 18:18Z, before the last success). No commit touched `.github/` between 2026-12-02T19:41Z and the first failure.
- `actionlint` reports no finding on the file; the YAML parses; pinned `actions/checkout@3d3c42e5...` resolves (`gh api repos/actions/checkout/commits/3d3c42e5...`); repo Actions policy is `allowed_actions: all`, `sha_pinning_required: false`.
- GitHub-hosted `ubuntu-latest` and `windows-latest` jobs of `Verify` and `Release Cadence` start normally today, so it is not billing, quota or hosted-runner availability.
- `agent-claim` is the only workflow with `on: pull_request_target` and the only one with a workflow-level `permissions: {}`. Its two `needs`-chained jobs, `concurrency` group and `pull_request_target.types` list are otherwise ordinary.
- The API exposes no annotation for the rejection (`check-suites/127488422611/check-runs` is empty; run logs 404), so the exact validation message is visible only in the Actions UI. Conclusion: the file does not explain the failure by static inspection, and a cause must be found empirically.

Possibilities, in the order the probe in Task Steps separates them: (A) a block of the file that GitHub now rejects (workflow-level `permissions: {}`, the `concurrency` expression, job `permissions`), fixable in the file; (B) a failure specific to the `pull_request_target` event or to the base-branch copy (repo/account setting or GitHub-side), not fixable by editing the file.

## Touch-Paths

- `.github/workflows/agent-claim.yml` (only the block the probe implicates; owner gate: workflow edits are `needs-owner` / held for the owner at merge, plan does not waive it)
- `.github/workflows/agent-claim-probe-*.yml` (temporary diagnostic files: created and deleted inside the same PR, net diff zero, never present in the merged tree)
- `scripts/verify.plugin-validate-ci.test.ts` (only if the fix changes a pinned string; the existing `agent-claim.yml` assertion at `:141-146` requires the file to contain neither `self-hosted` nor `mba`, keep it that way, including in comments)

No change to `scripts/agent_claim.py` / `scripts/agent_claim_test.py`: the label logic is not the failing part (it works when applied by hand, per the issue).

## Documentation Impact

None - the workflow comment block is the only place the change would be visible; no companion or consumer doc describes the startup behavior.

## Codebase Conventions

- Workflow permissions are least-privilege per job with `permissions: {}` at workflow level where the repo already uses it (`agent-claim.yml:13`, plan-agent-claim-apply-job-403). Do not widen `apply` beyond `contents: read`, `issues: write`, `pull-requests: write`, and do not check out the PR head (base-copy rule, `ref: base.sha`, `persist-credentials: false`).
- `agent-claim.yml` stays GitHub-hosted (`ubuntu-latest`) on purpose; `verify.plugin-validate-ci.test.ts:141-146` pins that.
- Third-party actions stay SHA-pinned with a `# vX.Y.Z` comment.
- NO LOCAL TESTS (owner rule): CI on the pushed head is the verifier; the only local check allowed is `actionlint .github/workflows/*.yml` (static, sub-second).
- Comments in YAML: rationale once, at the definition; no issue numbers (V-DOC-06).

## Task Steps

1. **Probe (diagnostic, pushed to the PR branch, `pull_request` trigger so it runs from the PR head without merging).** Add three tiny workflows, each a copy of `agent-claim.yml` with `on:` replaced by `pull_request` (same `types`, no `branches` change needed) and every `run:` replaced by `echo probe`, so no label is touched:
   - `agent-claim-probe-a.yml`: otherwise byte-identical (keeps `permissions: {}`, `concurrency`, both jobs, `needs`, checkout pin).
   - `agent-claim-probe-b.yml`: as A without the workflow-level `permissions: {}`.
   - `agent-claim-probe-c.yml`: as A without the `concurrency` block.
   Read results with `gh api 'repos/CorentinLumineau/blackhole/actions/runs?head_sha=<sha>' --jq '.workflow_runs[]|[.name,.conclusion]'`; quote each conclusion in the PR body.
2. **Decide from the probe** (table in AC2). Branch A (A fails, B or C passes): edit only the implicated block of `agent-claim.yml`. Branch A' (A and B and C all fail): remove one structural element at a time in a follow-up probe round (job `permissions`, `needs`, the `types` list) until a variant passes. Branch B (A passes): the file is valid, the cause is event- or settings-specific; make no edit to `agent-claim.yml`, finish with the diagnosis and the exact owner action (Settings > Actions, and the Actions UI error text from run 47139857290) in the PR body, and return `status: blocked` with `parked_question` naming it.
3. **Remove all `agent-claim-probe-*.yml` files** in a final commit; confirm with `git diff origin/main --stat -- .github` that only the real fix (Branch A/A') remains, or nothing (Branch B).
4. Run `actionlint .github/workflows/agent-claim.yml` on the final file.
5. **Post-merge verification** (orchestrator, after the owner gate clears): trigger one real event, e.g. reopen or edit a lane PR, then check the run and labels (AC3).

## Acceptance Criteria

- **AC1 (cause identified)** - **AC**: the PR body names the cause in one sentence and quotes the conclusion of each probe run (`agent-claim-probe-a/b/c`, `startup_failure` or `success`) obtained with the `gh api .../actions/runs?head_sha=` command above; a PR body without those three quoted conclusions fails this AC.
- **AC2 (decision table followed)** - **AC**: the final diff matches exactly one branch: probe A `startup_failure` and B or C `success` => the diff changes only the implicated block (workflow-level `permissions` or `concurrency`) in `agent-claim.yml`; probe A `success` => `git diff origin/main --stat -- .github` is empty and status is `blocked` with the owner action; all probes failing => a further probe round is reported before any edit. `ls .github/workflows | grep -c probe` prints `0` on the final head in every branch.
- **AC3 (labels applied again)** - **AC**: after merge, a `pull_request_target` run of `agent-claim` created after the merge has `conclusion: success` (`gh api 'repos/CorentinLumineau/blackhole/actions/workflows/agent-claim.yml/runs?per_page=1' --jq '.workflow_runs[0].conclusion'` prints `success`), and the lane PR it ran for carries `review:pending` and its closing issue carries `in-progress:<lane>` (`gh pr view <n> --json labels`). Not testable before merge because `pull_request_target` runs the base-branch copy; in Branch B this AC stays open and is reported, not claimed.
- **AC4 (guards intact)** - **AC**: final `agent-claim.yml` still has top-level or per-job least-privilege permissions, `ref: ${{ github.event.pull_request.base.sha }}`, `persist-credentials: false`, no `self-hosted` and no `mba` (the `scripts/verify.plugin-validate-ci.test.ts` hosted-only test passes on the CI head), and `actionlint` exits 0.
- **AC5 (CI evidence)** - **AC**: the pushed head shows `Verify` green; the PR body quotes the job names and states (no local suite run).

## Dependency Notes

- Owner gate: `.github/workflows/` edits are `needs-owner`; autonomy `full` lets the agent plan and open the PR, the merge holds for the owner per the issue. No open issue blocks this work.
- Mitigation already shipped, not part of this plan: `pr-lint` accepts the `in-progress` claim label as equivalent to `ready` (`bb0e93080`), so the V-GIT-01 symptom is reduced but the labels are still not applied.

## Pareto

Gain 7, Effort 3, Priority = 7 * (11 - 3) = 56 (>= 30, proceed).
