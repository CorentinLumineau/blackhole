---
type: analysis
summary: "docs(merge-gate): show that every merge passes the one gate, and what it covers without branch protection"
status: current
created: 2026-12-25
last_updated: 2026-12-25
review_trigger: "on file change"
issue: 3210
confidence: 88
computed_at_revision: 1
---

# Issue #3210 investigation: which paths can land a change on the target branch

Read at `1d9133f6a`. Three searches ran apart from each other (scripts, workflows and hooks, playbooks), and a fourth pass tried to refute each row.

## Symptoms

On a repository without branch protection nothing on the forge stops a merge that skipped the checks. No text says that the campaign's merge gate is then the only control, and none lists the paths that lead to a merge.

## Hypotheses

1. **Every campaign merge goes through one protocol, with no exception.** Refuted. Five paths go around part of it even when the text is followed.
2. **Code enforces the protocol.** Refuted. Each script answers one question; no code ties the answers to the merge call. `mergeEligible` is pseudo-code, and no hook blocks a merge (`templates/hooks/README.md:3`).
3. **The normal per-PR merges share one protocol.** Confirmed for `immediate`, `gated-batch`, batched verification, stacked children and adopted pull requests.

### Paths that can merge a pull request

| Path | Where | Result |
|---|---|---|
| `immediate` merge | `phase-loop.md` § Merge protocol | through the gate, by text |
| `gated-batch` loop | `merge-gate.md` § 4 | through the gate, by text |
| batched verification | `merge-gate.md` § 9 | through the gate, but the list of steps that stay per PR is short: 2.5, review independence, 2.6 and 2.7 are not named |
| native stack, bottom PR | `scripts/merge-stacks.ts` | through the gate when step 4 calls it; run alone it reads no `merge_mode`, CI or review |
| merge train | `scripts/merge-train.ts` | **skips part of it**: the script checks CI, base, labels and target health, but not `mergeEligible`, LGTM, review independence or merge risk, and it does not read `merge_mode` |
| one PR that closes several issues | `scripts/lib/pareto-order.ts` (`prCarrier`) | **skips part of it**: only the carrier issue was judged, so a hold on another member did not stop the merge (reproduced with the pure functions) |
| fold of a stack | `queue-dag.md` § Step 3b | no text says to check the holds and the review of the folded issues |
| PR held as `needs-chef`, after the decision | `phase-loop.md` step 4 | **no written way**: the classifier has no override, so the only way forward was a merge outside the protocol |
| stacked child into a sibling branch | `merge-gate.md` § 8 | through the gate twice |
| adopted PR | `phase-catchup.md` | through the gate; merge risk does not compare lanes, the claim check does |

### Landings that do not use the gate, by design

- `leave-open` and audit draft pull requests: a person merges.
- `decide_publish: "direct"`: `scripts/campaign-record.ts` pushes two decision files to the target branch. Off by default; the only shipped code that pushes there.
- The host repository's own checkpoint and release flows.

## Root Cause

The gate was written for one issue, one pull request and one merge call. Shared pull requests, the train, folds and the decision after a hold came later, and each one names the part of the gate it adds or replaces, not the part it must still run. No single place lists the paths, so the gaps were not visible.

## Resolution

- The shared pull request is fixed by #3183 (its pull request is open): the plan offers no merge while one member is held, and `mergeEligible` reads every open issue of the pull request.
- The rest is this issue: the train and the two lists, the way out of a `needs-chef` hold, the fold, a refusal in code for `leave-open` in the two scripts that can merge, and one section that lists the paths and what is not covered without branch protection.
- The text let the orchestrator take a `needs-chef` decision alone ("Chef (the orchestrator / owner)"), while `decision-parking.md` makes every merge an owner gate. This issue follows the second: only the owner's recorded answer lifts the hold.

Not run: a real fold, and the Gitea and GitLab transports.
