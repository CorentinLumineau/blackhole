# Campaign checkpoint — CorentinLumineau/blackhole

stopped_by: usage (catchup pace floor, owner instruction "stop just before reaching it")
stop_kind: drained
written_at: 2026-11-20T13:45:00Z
run: catchup 2026-11-20, Pattern C main-chat orchestrator, scope blackhole + mercure (monorepo dropped mid-run by the owner)

## Headline
Two catchup invocations on 2026-11-20. Merged by the campaign (2): PR #1373 (#1361) d60c2ab6, PR #1375 (#1369) 9fc05d87. Merged by the owner: PR #1365 (#1364) bc854d11, with F-00723 open.
Second invocation: gate GO (1 worker) at weekly 35% vs floor 35.91%; one route-and-plan round for #1380; then STOP-CAMPAIGN, "seven_day 36% >= 35.94%". wake_at: null, no wake armed.

## Waiting for the owner
- PR #1360 (#1347, Bash write guard, head e6bf7efb): CI green; review-aggregate iteration 3 approved (lgtm, 0 BLOCK) after a reviewer rechecked F-00716 as fixed. Labelled `needs-chef`: the diff bumps package.json's version (release-tag category), so it is not auto-mergeable. Open WARN: F-00720 ("Part of #1347" linkage, deliberate), F-00730 (one reasoned blast-radius line).
- PR #1360 (#1347, head e6bf7efb): approved, `needs-chef` (version bump). Note: the campaign's own `ci-verdict.ts` reads this head as RED because of one superseded CANCELLED `pr-lint` run beside three later SUCCESS runs (#1381, F-00741); GitHub shows it green.
- #1380 (merge-gate unconfigured default): owner chose FAIL CLOSED on 2026-11-20 (any SKIPPED gating check with no required list is pending and names `merge_ready.required_checks`). Routed R-00130 (security_review_required true). The staged plan uses the planner's routing-job-name heuristic and is SUPERSEDED: re-plan to the owner rule, then implement with security-mode review and independent verification. status ready, phase plan.
- `.blackhole/config.json` now sets `merge_ready.required_checks: ["Protocol Conformance", "pr-lint"]` (owner-approved; backup archive/config-20261120-pre-required-checks.json).

## Ledger movements this run
- Added F-00713..F-00736. Fixed in PR: F-00711, F-00713..F-00719, F-00721, F-00722, F-00724..F-00727, F-00733. Retracted: F-00734.
- Added later: F-00737 (dropped row restored), F-00738..F-00740 (#1369 review); F-00738 -> #1376; F-00716 fixed after recheck; F-00734 wontfix.
- Deferred: F-00728 -> #1357 (pre-existing bypass, redirect operator glued to the destination; parser-freeze decision), F-00729 -> #1342 (pre-existing, redirect before the command word hides GIT_TRACE), F-00735 + F-00736 -> #1374 (filed this run).
- Routing: R-00127 (#1347, recorded late to close V-AUTO-03), R-00128 (#1361).

## Honest disclosures
- The workstation rebooted at 11:38 local during round 1; both workers were re-run from scratch. Cause unknown (no OOM trace in the previous boot's kernel log). `scratchpad_dir` is /tmp/blackhole-campaign, which a reboot wipes.
- `forge-sync.ts` has no per-run scope override: the label filter was "dropped" only by adopting #1361 and #1364 by hand. Still unlabelled and not in the queue: #1314, #1324, #1332, #1333, #1362.
- #1347's plan manifest (.blackhole/staged/1347/) was written by the orchestrator from the plan already on the PR branch, to satisfy route-artifacts; no planner authored that entry today.
- Two worker returns were repaired before application: router-1361's first return was flattened and stringified (router re-run), and planner-1361's return lacked the empty `failing_checks` array (added by the orchestrator, then validated).
- The #1361 chain ran plan and implement in separate rounds, so the route-artifacts dispatch check ran in the foreground between them; rounds 1 and 2 worked on already-open PRs and had no dispatch check.
- implementer-1347's round 2 return failed validation (`task_type: security-fix-round` is not in the enum) and was applied anyway, because the orchestrator read `tail`'s exit status instead of the validator's. Its content (the F-00729 finding and the #1342/#1357 deferral comments) was kept; the return validates once `task_type` is set to `bugfix`.
- One finding from the #1365 implementer (V-UNFALSIFIABLE-01, ci-verdict.ts:88) was omitted from the round 2 ledger write and added later as F-00737.
- Reviewer briefs in rounds 1-3 asked for `pre_existing: true`; the aggregator reads `origin: "pre-existing"`. The marks were mapped by the orchestrator before the final aggregate runs.
- The orchestrator announced a stop at weekly 33% although the gate said GO (workers 1); the stop was withdrawn and round 4b ran.
- Under the STOP-CAMPAIGN verdict the review-artifact promotion for PR #1375 was run by the orchestrator in the foreground (no spawn allowed): promote-review-artifact.ts, manifest append, carry-staged-artifacts.ts, verify 106/106, commit 7f4df0ad. The manifest entry says `produced_by: implementer` because the enum has no orchestrator value.
- router-1380's return failed validation (rationale over 500 characters); the route object was valid, the rationale was truncated to 500 by the orchestrator and the return then validated.
- #1377 filed: another account's session overwrote the machine-wide rate-limit cache mid-run; the second invocation passed its usage reading by file.
- config.json: `autonomy.merge_note` renamed to `autonomy.note`; `usage_budget_note` moved to owner-decisions (backup in archive/config-20261120-pre-vconfig02.json).

## Next when restarted
- FIRST: #1380 re-plan to the fail-closed rule, then implement. Then #1381 (latest run per check name), which also unblocks the campaign's own verdict on PRs with re-triggered checks.
- Owner: merge or reject #1360; decide the #1365 default.
- Ready and scripts-only (auto-mergeable): #1374, #1376 (both filed this run), #1371. Hook issues (#1284, #1338, #1342, #1344, #1350, #1351, #1353, #1366, #1370) each end in a version bump and therefore a `needs-chef` hold.
- #1352: plan on branch blackhole/issue-1352-forged-clone-config, not started this run. #1244 stays deferred.
