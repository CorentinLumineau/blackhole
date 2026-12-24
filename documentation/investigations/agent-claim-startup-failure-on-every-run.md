---
type: analysis
summary: "The agent-claim startup_failure of 2026-12-03 to 2026-12-07 (issue #1847): GitHub's default policy refused pull_request_target; fixed by a repository Actions policy"
status: current
created: 2026-12-03
last_updated: 2026-12-24
review_trigger: "on issue-close #1847"
---

# Investigation - Issue #1847: agent-claim startup_failure

Read-only pass by the planner (no tests run, no state written).

## Findings

- 26 of 26 `agent-claim` runs since 2026-12-03T06:32:20Z are `startup_failure`; the last success is 2026-12-02T19:41:50Z. All are `pull_request_target`. Runs have 0 jobs, 0 check runs; `display_title` is the workflow name (file rejected at queue time).
- `agent-claim.yml` differs from the last-success version only by a comment added in `d026fde82` (2026-12-02T18:18Z, before the last success). No `.github/` commit landed between the last success and the first failure.
- `actionlint` exits 0 on the file; YAML parses; `actions/checkout@3d3c42e5...` resolves; repo `allowed_actions` is `all`, `sha_pinning_required` is false; the repo is public.
- GitHub-hosted jobs of `Verify` (ubuntu, windows) and `Release Cadence` start normally, so billing, quota and hosted-runner supply are ruled out.
- `agent-claim` is the only workflow using `pull_request_target` and the only one with workflow-level `permissions: {}`.
- No API surface exposes the rejection message (`check-suites/<id>/check-runs` empty, run logs 404); the exact message is only in the Actions UI.

## Conclusion

The cause is not determinable from the file or the REST API. The plan separates a file-level cause from an event/settings-level cause with three `pull_request` probe workflows (identical copy; without `permissions: {}`; without `concurrency`).

## Outcome

All three probes succeeded on the head where the real workflow ended in `startup_failure` (PR #1872), so the file was not the cause: only the `pull_request_target` event was refused.

The annotation on the page of run 47694860929 names the cause (issue #1887): GitHub now restricts `pull_request_target` on public repositories by default, until an Actions policy allows it. The repository policy `allow-pull_request_target` allows it for `.github/workflows/agent-claim.yml` only, since 2026-12-07. The first run after it, on PR #2027, passed and applied the claim labels. The workflow file did not change.
