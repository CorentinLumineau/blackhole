---
type: analysis
summary: "Root cause of release-cadence run 46688738994: v1.2.0 tag push rejected after main push"
status: current
created: 2026-12-02
last_updated: 2026-12-02
review_trigger: "on file change"
issue: 1776
confidence: 60
---

# Issue 1776 investigation: release-cadence cut failing

## Symptoms
- Run 46688738994 (event workflow_run, main, 2026-12-01T16:14Z) failed in step 'Cut release'. Earlier and neighbouring runs succeeded (46686444574, 46672253752, 46663774465).
- Log (job 142789923245): build OK, 'Prepared release v1.2.0', validation OK, annotated tag created on aade5d23, 'main -> main c6480575..aade5d23' pushed, then '! [remote rejected] v1.2.0 -> v1.2.0 (failed)' about 8 s later; script deletes the local tag and exits 1. Tracking issue #1776 opened by the workflow.
- State after: main contains 'chore(release): prepare v1.2.0 [skip release]' (aade5d23); remote has no v1.2.0 tag (latest tag v1.1.0); release.yml never ran.

## Hypotheses
1. Transient GitHub server-side failure on the tag ref update (leading). For: bare '(failed)' with no pre-receive/hook message, after an 8 s delay; same GITHUB_TOKEN pushed main one second earlier; previous cuts succeeded the same way. Against: no second run yet to show recurrence.
2. Tag protection or ruleset rejecting tag creation. Against: gh api rulesets returns [], rules/branches/main returns [], main is unprotected. Refuted for repo-level rules.
3. Token lacks permission to push a commit touching workflow files. Against: the same commit was already accepted on main, and GitHub names this reason explicitly. Refuted.
4. Tag already existing remotely. Against: tags API lists v1.1.0 as newest; v1.2.0 is 404. Refuted.

## Root Cause
Proximate: remote rejected the v1.2.0 tag push (most likely transient, unverified). Structural: scripts/release.ts:210-211 pushes main and the tag as two separate pushes, and scripts/release-cadence.ts:620-632 on failure only deletes the local tag. A tag-push failure therefore leaves main ahead with a [skip release] release commit and no tag. The [skip release] HEAD guard (scripts/release-cadence.ts:564) can then skip future cuts until the PR threshold is reached, stranding v1.2.0 and keeping the failure persistent rather than self-healing.

## Resolution
- Immediate (owner or CI step): push the tag for aade5d23 (git tag -a v1.2.0 aade5d23 then push) or re-run release-cadence via workflow_dispatch after confirming behaviour; then confirm release.yml publishes.
- Code fix: push atomically (git push --atomic origin main v1.2.0) or push the tag first, retry the tag push up to 2x on 'remote rejected', and detect the orphan state (release commit at HEAD whose tag is missing) to resume tagging instead of skipping.
- Not verified locally: no tests or builds were run (read-only investigation); hypothesis 1 would be confirmed or refuted by the next cadence run.

