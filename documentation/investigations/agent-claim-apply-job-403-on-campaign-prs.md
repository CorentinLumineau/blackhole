---
type: analysis
summary: "Root cause of the agent-claim apply job HTTP 403 on campaign PRs (issue #1728)"
status: current
created: 2026-12-01
last_updated: 2026-12-01
review_trigger: "on file change"
---

# Investigation - Issue #1728: agent-claim "apply claim labels" HTTP 403

Investigator run wf_a57dea88-646 (investigate sub-mode, confidence 85) with an independent refuter pass. Both were read-only.

## Root cause (H1, confirmed by run evidence)
- `scripts/agent_claim.py:233` calls `gh.add_label(repo, pr_number, "review:pending")`.
- `add_label` (`:114-119`) POSTs `repos/{repo}/issues/{pr_number}/labels` with the **PR** number.
- The apply job in `.github/workflows/agent-claim.yml` (~l.44-50) has `contents: read`, `pull-requests: read` and `issues: write`. Writing a label onto a pull request needs `pull-requests: write`, so the integration token gets HTTP 403.
- Evidence:
  - Run 46646434348, on PR #1727: the traceback ends at `cmd_enforce` :233, then `add_label` :117, then `api` :100, then `GhError: Resource not accessible by integration (HTTP 403)`.
  - In that run the issue claim was skipped because of a foreign lane claim, so the only write attempted was the PR label.
  - `gh run list --workflow agent-claim.yml` shows only 2 runs, both failed, both on 2026-12-01. The job never succeeded, so this is a latent defect from introduction, not a regression.

## Refuted
- H2, a label created on the fly: every label exists (`gh label list`), and the script checks `label_exists` first.
- H3, a fork token or the wrong number: the branches are same-repo, the checkout is base.sha, and the PR number is the one POSTed.

## Fix and security
- Grant `pull-requests: write` to the apply job only; the check job stays read-only.
- Wrap the `review:pending` POST in the script's `GhError` handling, so a failure exits 1 cleanly with no traceback.
- Risk under `pull_request_target` is acceptable: the job checks out base.sha with `persist-credentials: false`, never checks out or runs PR-head content, and only regex-parses the PR body for `Closes #N`.
- That conclusion holds only while those guards stay in place.

## Residual uncertainty
The refuter rated the cause "uncertain until rerun": the docs allow either issues or pull-requests write on that endpoint. The widened permission covers both readings. The first lane PR after merge confirms it.
