# Campaign checkpoint — CorentinLumineau/blackhole

stopped_by: in progress (catchup pace floor; rewritten before each spawn)
stop_kind: none yet
written_at: 2026-11-20T15:10:00Z
run: catchup 2026-11-20 invocation 3, Pattern C main-chat orchestrator, a different account from invocations 1-2 (weekly 9% at start, floor 12.26%)

## Headline
Merged by the campaign this invocation (2): PR #1382 (#1380, unconfigured merge gate fails closed) b24d1a29; PR #1384 (#1374, usage readers reject a mixed desktop payload) 5da26117.
Open: PR #1385 (#1381, latest run per check name), review iteration 1 changes_requested with 1 confirmed BLOCK (F-00746).

## Owner answers this invocation
- Scope = all issues: labelled #1314 #1324 #1332 #1333 #1362 #1378 #1379 blackhole/backlog (owner-decisions 36).
- Status page = no artifact this invocation; the stored page 404s from this account (owner-decisions 37, status-artifact last_probe failed).
- Merge, Pacing, Budget, Kaizen: accepted as shown.

## PR #1385 (#1381) — next step
F-00746 (BLOCK, confirmed by an independent verifier): latestPerName groups by check name alone, so two producers sharing a name (two workflows with a `build` job, one workflow on push + pull_request, or a commit status and a check run named alike) collapse to the later-started run and an older FAILURE is hidden. Red on main, green on head 5095e129.
Grouping by check suite is NOT the fix: each pr-lint rerun of the #1384 shape sits in its own suite (it would re-open #1381). Workflow name alone fails the push+pull_request case.
Foreground evidence (#1384 head 80e3639f): REST check runs carry check_suite.id; `actions/runs?head_sha=` maps suite -> workflow_id + event; a rerun reuses its suite (attempt 2). statusCheckRollup carries workflowName but no event.
Re-plan (planner) against this red-first matrix, then FULL review in security mode with independent verification (#1383 on the same function was routed security-relevant; this PR produced a confirmed fail-open):
1. same workflow, same event, distinct suites, older CANCELLED then newer SUCCESS -> green (#1384 snapshot)
2. two workflows sharing a job name, older FAILURE then newer SUCCESS -> red
3. one workflow on two events for one SHA, older FAILURE then newer SUCCESS -> red
4. a commit status and a check run sharing a name -> never grouped
5. same producer, older FAILURE then newer SKIPPED/NEUTRAL -> red (F-00747)
6. queued rerun with null or zero start time beside an older SUCCESS -> pending (F-00748)
7. no provable producer identity -> keep every run (fail closed)
8. latest SKIPPED in an unconfigured repo -> pending (#1382 rule)
The campaign's own merge step feeds ci-verdict from REST check-runs: the plan must resolve identity on that path (suite -> workflow_id/event join) or change the snapshot source, else #1381 stays unfixed for the campaign.
Also open on #1385: F-00749 (plan premise "filter=latest dedupes" is false across suites), F-00750 (Touch-Paths prose omits the plugins/blackhole-claude mirror and carried docs).

## Ledger movements this invocation
- Added F-00742..F-00751. F-00742, F-00743 fixed-in-pr #1382. F-00744 -> #1383 (filed). F-00745 open (INFO). F-00746..F-00750 open on PR #1385. F-00751 -> #1386 (filed).
- Routing: R-00131 (#1374), R-00132 (#1381), R-00133 (#1383).
- Filed: #1383 (checksFromSnapshot ignores total_count; depends on #1381), #1386 (ciOf in pr-signals judges superseded runs; depends on #1381).

## Honest disclosures
- The installed plugin is 0.31.0 and lacks the #1361 desktop get_usage fix; every script ran from this worktree's main checkout instead. Republish + reinstall the plugin to clear it.
- Round-3 review data used an orchestrator schema that did not match the reviewer contract (origin diff/NOTE). The orchestrator mapped diff->new and NOTE->INFO and estimated gain/effort for two V-PARETO-02 rows (labelled in their summaries).
- The orchestrator wrote ledger status `fixed` (not in the enum) for F-00742/F-00743; the review artifact rendered CHANGES REQUESTED; corrected to fixed-in-pr, artifact re-rendered and re-pushed (491479f0) before merge.
- The orchestrator wrote queue phase `loop` once; the write guard refused it; `done` used.
- #1384's campaign verdict read red on a superseded CANCELLED pr-lint run (#1381); the cancelled run was re-run rather than the verdict overridden.
- The #1382 review artifact was re-rendered and carried by the orchestrator in the foreground (pure scripts) after the implementer's promotion.
- Round 8 chained implement + review + verify under one gate reading.
- #1374 lacked the `ready` label pr-lint requires; added by the orchestrator.

## Next when restarted
- FIRST: #1381 re-plan DONE (standard track: proved producer via suite -> actions/runs join, new ci-verdict --runs flag). Fix round on PR #1385 dispatched 15:20Z; then on PR #1385, then full security-mode review. Do not merge #1385 before that.
- Then #1383 and #1386 (both depend on #1381).
- Owner: merge or reject #1360 (needs-chef, version bump).
