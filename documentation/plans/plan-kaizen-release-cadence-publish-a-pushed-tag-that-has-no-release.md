---
type: plan
summary: "[Kaizen] release-cadence: publish a pushed tag that has no release"
status: archived
outcome: implemented
review_trigger: "on issue-close #2760"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2760"
track: standard
supersedes_adr: null
---

# Plan - Issue #2760

## Objective
A later cadence run publishes a pushed tag that has no GitHub Release. The owner decided this on 2026-12-23, with the six limits written on the issue.

## Touch-Paths
- `scripts/release-cadence.ts`
- `scripts/release-cadence.test.ts`
- `scripts/release-cadence-recovery.test.ts`
- `scripts/lib/release-policy.ts`
- `.github/workflows/release-cadence.yml`
- `documentation/runbooks/release-cadence.md`
- `documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md`
- Build outputs of `scripts/lib/release-policy.ts`

## Documentation Impact
`documentation/runbooks/release-cadence.md`: a section on a tag without a release, and which jobs report a failure. ADR-063: an amendment that records the decision and its limits.

## Critical Files
- `scripts/release-cadence.ts`
- `.github/workflows/release-cadence.yml`

## Codebase Conventions
- `release.yml` is the only publisher; the cadence hands it a tag and never creates a release.
- A git or gh read that fails is never read as "absent" (`releaseStateVia`, `remoteTagExists`).
- Side effects of the cut go through `ReleaseCadenceDeps`, so the tests run it without git or GitHub.

## Database/API Schema Changes
None. The `cut` job of the workflow gains the output `unpublished`.

## Execution Strategy & Stop Conditions
- The cut runs first, then the earlier tag is looked at. If a cut was made, the earlier tag is only named in the log.
- If the hand-over could keep a freshly pushed tag from being published, stop: a read that fails after a cut is logged and does not fail the run.
- This change is delivered as code only. No tag or release is made while working on it.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | In the three states of the issue the tag goes to the `publish` job | `release-cadence-recovery.test.ts`, "hands a pushed tag without a GitHub Release to the publish job" |
| 2 | Limit 1: an own output, `publish` takes `tag` or `unpublished`, the failing-cut issue is closed by `tag` only | `release-cadence.test.ts`, "publish job calls release.yml" and "closed only by a run that pushed a tag" |
| 3 | Limits 2 and 4: a young tag, one of unknown age and a draft are left alone | "leaves alone a tag" |
| 4 | Limit 3: a due cut goes first and the log names the version left | "a due cut goes first" |
| 5 | Limit 5: the runbook says that a deleted release comes back | runbook § A tag without a release |
| 6 | Limit 6: a failed `publish` is reported on the tracking issue | "a failed cut and a failed publish are both reported" |

## Task Breakdown
- [ ] **Hand over**: `cutRelease` reports the tag after the cut. — **AC**: rows 1, 3 and 4 hold.
- [ ] **Workflow**: the output, the condition of `publish`, one job that reports both failures. — **AC**: rows 2 and 6 hold.
- [ ] **Documents**: runbook and ADR-063. — **AC**: row 5 holds.

## Sprint Contract
Done means the acceptance criteria of the three tasks above.
