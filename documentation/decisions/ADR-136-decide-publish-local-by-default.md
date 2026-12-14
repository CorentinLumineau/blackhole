---
type: adr
summary: "campaign-record decision, park and resolve stay local on a tracked-state repo by default; the opt-in decide_publish direct restores the push to the target branch and refuses while HEAD has unpushed commits; the three-valued state_publish key is rejected"
status: accepted
review_trigger: "on a change to decide-round publishing, the decide_publish key, or a consumer needing a pull-request publish mode"
created: 2026-12-14
last_updated: 2026-12-14
related:
  - documentation/plans/plan-fix-decide-round-direct-push.md
  - documentation/audits/analysis-issue-2348.md
---

# ADR-136: Decide-round state stays local by default

## Status

accepted. Issue #2348. Owner concept approval: PD-45, 2026-12-14.

## Context

On a tracked-state repo, `campaign-record.ts decision|park|resolve` committed the two decision files and ran `git push origin HEAD:<target_branch>`. That push sends every commit on HEAD not yet on origin, so unrelated local work reached the target branch without review, and `checkStateWrite` only checked "behind", never "ahead". Pushing straight to the target branch also contradicts the rule that no worker lands code on it outside a pull request.

## Options

The issue offered two forms:

1. A three-valued `state_publish: pr | direct | none` key.
2. Default to staying local, with an explicit opt-in for the direct push.

## Decision

Form 2. By default the decision files are written and left modified in the working tree (`State: local target-branch`), for the consumer's checkpoint flow to land. `"decide_publish": "direct"` in `.blackhole/config.json` restores the commit and push, guarded by a refusal when `git rev-list --count origin/<target>..HEAD` is above zero, because pushing a commit still pushes its ancestors.

## Rejected: three-valued `state_publish`

`none` is the new default already, so it needs no value. `pr` has no consumer: nothing opens a pull request for decision files. A three-valued key would ship an unimplemented mode and a second code path to keep (V-KISS-01, V-YAGNI-01). A `pr` mode can be added later without breaking `decide_publish`.

## Consequences

A fresh worktree on a tracked-state repo does not see a decision until the checkpoint PR lands it; `state_store: branch` remains the recommended path for that. Consumers wanting the old behaviour set `decide_publish: "direct"`.
