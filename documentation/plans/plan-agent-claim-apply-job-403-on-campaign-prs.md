---
type: plan
summary: "Grant the agent-claim apply job pull-requests: write and handle review:pending GhError cleanly"
status: archived
outcome: implemented
review_trigger: "on issue-close #1728"
created: 2026-12-01
last_updated: 2026-12-01
---

# Plan: agent-claim apply job 403 on campaign PRs (#1728)

## Objective

The `apply claim labels` job in `.github/workflows/agent-claim.yml` must stop failing HTTP 403 when it labels a campaign PR `review:pending`, and a `review:pending` API failure must surface as a clean error, not a raw traceback.

Root cause: `scripts/agent_claim.py:233` calls `gh.add_label(repo, pr_number, "review:pending")`; `add_label` (`:116-121`) POSTs `repos/{repo}/issues/{pr}/labels`. The `apply` job (`agent-claim.yml:47-50`) grants `contents: read`, `pull-requests: read`, `issues: write`. Labeling a PR through the issues API needs `pull-requests: write`. The `in-progress:<lane>` label goes on an issue, so `issues: write` covers it.

By design and unchanged: a lane-conflict `exit 1` (issue already claimed by another lane, `:222-225`).

## Touch-Paths

- `.github/workflows/agent-claim.yml:47-50` (`apply` job `permissions:` only; the `check` job at `:23-26` stays read-only)
- `scripts/agent_claim.py:232-234` (wrap the `review:pending` call)
- `scripts/agent_claim_test.py` (new test beside `test_apply_adds_claim_and_review_pending_keeps_ready` at `:77-85`; `FakeGh` at `:11-45`)

## Critical Files

- `.github/workflows/agent-claim.yml` (token scope, `pull_request_target` trigger)
- `scripts/agent_claim.py` (forge label writes)

## Codebase Conventions

- Workflow `permissions:` stay least-privilege per job, `permissions: {}` at workflow level.
- `GhError` is the forge-call failure type in `agent_claim.py`; handlers print `error: ...` to stderr and return a non-zero exit code.
- Tests use the `FakeGh` double in `scripts/agent_claim_test.py`; no network.

## Threat Model

Trigger: `route.security_review_required: true`. Surface: the `apply` job token gains `pull-requests: write` under `pull_request_target`. Controls kept unchanged: `ref: base.sha` checkout (base copy of the script runs), `persist-credentials: false`, PR head never checked out or executed, PR body only regex-parsed (`closes_issues`), only the event's own PR number is labeled, subprocess calls use an argv list (no shell). `permissions: {}` stays at workflow level and the `check` job stays read-only.

| STRIDE | Threat | Severity | Mitigation status |
|---|---|---|---|
| Spoofing | Fork PR author impersonates a lane to claim an issue | Medium | Mitigated: lane derives from the base-repo branch/event data, lane conflict exits 1 (`agent_claim.py:222-225`) |
| Tampering | PR-controlled code or script runs with the widened token | High | Mitigated: `ref: base.sha`, no PR-head checkout or execution, `persist-credentials: false` |
| Tampering | PR body injects labels or other PR numbers | Medium | Mitigated: body only regex-parsed for issue numbers; label targets are the event's own PR number and parsed issues; argv-list subprocess |
| Repudiation | Label change cannot be attributed | Low | Mitigated: changes are made by the Actions bot, visible in the issue/PR timeline and the job log |
| Information Disclosure | Token or PR data leaks through logs or checkout credentials | Medium | Mitigated: `persist-credentials: false`, token not echoed, errors print the exception text only |
| Denial of Service | Label-call failure leaves a raw traceback or blocks other work | Low | Mitigated: `review:pending` `GhError` caught, clean `exit 1`, claim labels kept |
| Elevation of Privilege | `pull-requests: write` lets a compromised job modify PRs beyond labels | High | Mitigated: scope limited to the `apply` job only, workflow-level `permissions: {}`, `check` job stays `pull-requests: read`, no PR-head code runs, only label POSTs on the event PR |

## Task Breakdown

1. RED: add `test_apply_survives_review_pending_failure` to `scripts/agent_claim_test.py`. A `FakeGh` subclass raises `ac.GhError("HTTP 403")` from `add_label` when `name == "review:pending"` and records other calls normally.
   - **AC**: `python3 scripts/agent_claim_test.py -k review_pending_failure` fails before step 2. After step 2 it passes and asserts (a) `cmd_enforce(...)` returns 1 without raising, (b) `(10, "in-progress:grokbot")` is in `gh.added`, (c) captured stderr contains `review:pending` and `403` and no `Traceback`.
2. GREEN: in `scripts/agent_claim.py`, wrap the `gh.add_label(repo, pr_number, "review:pending")` call at `:233` in `try/except GhError`. On failure print `error: could not add review:pending to PR #N: <exc>` to stderr and set `exit_code = 1`. The failure is not swallowed (V-PAT-03), and the claim labels already applied stay applied.
   - **AC**: the step 1 test passes, and `python3 scripts/agent_claim_test.py` passes in full, including `test_apply_refuses_foreign_claim` (lane-conflict exit 1 unchanged) and `test_apply_adds_claim_and_review_pending_keeps_ready`.
3. Grant `pull-requests: write` to the `apply` job in `.github/workflows/agent-claim.yml:47-50`, giving `contents: read`, `issues: write`, `pull-requests: write`. Leave the `check` job permissions untouched.
   - **AC**: `grep -c 'pull-requests: write' .github/workflows/agent-claim.yml` returns `1`, the line sits inside the `apply:` block, and the `check:` block still lists `pull-requests: read`. After merge, `apply claim labels` on the next lane PR concludes success (CI evidence).

## Test Plan (TDD)

One new unit test (step 1) for the secondary fix. The workflow permission change cannot be unit-tested locally; its verification is the CI run on the next lane PR. Per ci-first-verification, run only the scoped `agent_claim_test.py` locally.

## Documentation Impact

None. No public API or doc references the job's permission list (justify with a grep of `documentation/` for `agent-claim` at implement time; update if a hit lists permissions).

## Quality Notes

Pareto: Gain 7, Effort 2, Priority = 7 x 9 = 63 (>= 30). V-KISS-01: no new helper or abstraction.

## Execution Strategy & Stop Conditions

- If the full `agent_claim_test.py` run fails on `test_apply_refuses_foreign_claim` after step 2, revert step 2 and halt: the lane-conflict exit must not change.
- If the `check` job's permissions block differs from `pull-requests: read` after step 3, revert the workflow edit and stop.

## Sprint Contract

Per-task AC under `## Task Breakdown` are the definition of done: scoped `agent_claim_test.py` green locally, workflow diff limited to the `apply` job, CI evidence on the next lane PR.

## Scope Amendments

- Carried: `documentation/investigations/agent-claim-apply-job-403-on-campaign-prs.md` (staged investigate note, manifest entry route `investigate`, `target_kind: new_file`). It is a documentation-only carry and adds no code Touch-Path.

## Quality Gate Results

- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change)
- ac_mapping: PASS
- critical_files_exist: PASS
- mitigation_concrete: PASS
