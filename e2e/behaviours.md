---
type: reference
summary: "Catalog of the units the behaviour e2e suite must cover and the covers-tag convention a scenario assertion uses to claim one"
status: current
review_trigger: "on a new unit kind, tier, scenario or user-visible behaviour"
created: 2026-12-15
last_updated: 2026-12-23
---

# Behaviour e2e coverage catalog

`bun run scripts/e2e-inventory.ts` enumerates the units below and prints one line per unit kind and tier,
`covered/total`, never an overall percentage. `scripts/checks/e2e-coverage.check.ts` (V-E2E-01) fails on a unit
that is neither covered nor listed in `e2e/coverage-baseline.json`, and on a baseline that grew. The baseline only
shrinks: cover a unit, then run `bun run scripts/e2e-inventory.ts --write-baseline`. Design: ADR-053.

## Units

| Kind | Source of truth | Tier | Covered when |
|---|---|---|---|
| `script` | non-test `scripts/*.ts` | T2; the tier `SCRIPT_TIER_ROUTES` (`scripts/lib/e2e/coverage.ts`) names, with its reason, for a script no scenario can run meaningfully (the harness itself, live, network, host, credentials, a scanner of this checkout, a library with no CLI) | a scenario step has `"run": "<name>"` (or an assertion tags it); a T1 route: the test file it names exists (`scripts/<name>.test.ts` unless the route names another); a T5 route: an eval case tags it. A route naming no script fails V-E2E-01 |
| `vcode` | rows of `src/references/blackhole-vcodes.md`, `V-SEC-01/02` expanded | T2; T5 when the row's primary enforcement site is `reviewer.md` | one `#trigger` and one `#near-miss` tag; a T5 code is tagged by an eval case under `e2e/evals/` (`covers.json`, runbook § Live tier) |
| `hook` | ids in `templates/hooks/pretooluse/patterns/file-patterns.json`, replayed from `e2e/hook-corpus/` by `scripts/e2e-hook-replay.ts` | T3 | one `#deny` and one `#allow` tag |
| `transition` | `QUEUE_TRANSITIONS` in `scripts/lib/campaign-status/queue.ts` | T2 | one tag per legal edge |
| `behaviour` | the table below | T2 | one tag |

## Tagging

A scenario assertion claims a unit with a `covers` array in `e2e/scenarios/<id>/scenario.json`:

```json
{ "golden": "trace.json", "covers": ["vcode:V-SCRIPTCALL-01#trigger", "script:script-call-usage"] }
```

- A tag is `kind:id`, plus `#<case>` for `vcode` (`#trigger`, `#near-miss`) and `hook` (`#deny`, `#allow`).
  A transition id is `<from>-><to>`, for example `transition:in-flight->merged`.
- A tag sits on an assertion that names a `golden` file of the scenario (`outputs.json` when the scenario declares
  `outputs`). The golden comparison is the evaluation; the runner refuses an `expect` entry. A tag on the scenario, or
  on an assertion with no golden, is a failure.
- A `#trigger` without a `#near-miss` (and a `#deny` without an `#allow`, in either direction) is a failure, and
  the unit stays uncovered. An eval case under `e2e/evals/` is exempt from the pairing failure, since a live case lands one half at
  a time: the unit stays uncovered and baselined until both halves are tagged.
- A T5 unit is covered only by eval-case tags; a scenario tag naming one is a failure.
- A tag naming a unit that is not in the inventory is dangling and fails.

`bun run scripts/e2e-inventory.ts --prove-falsifiable` then requires evidence that links each scenario tag to its
golden. An empty golden proves nothing, and:

| Tag | The named golden must |
|---|---|
| `script:<name>` | change when the steps running `<name>` are stubbed (in `trace.json`: hold output from such a step) |
| `behaviour:<id>` | change when every script step is stubbed; this does not show which behaviour it records, so review does |
| `vcode:<id>#trigger` | mention `<id>` (in `trace.json`: in a step's stdout or stderr, not its arguments) |
| `vcode:<id>#near-miss` | be `trace.json`, where a script that reports `<id>` also runs without reporting it |
| `hook:<id>#<case>` | be `trace.json` with a step output line `<id>: ... <n> <case>`, `n` above zero |
| `transition:<from>-><to>` | be `queue.json`, with an issue at `<from>` in the seed queue and at `<to>` in the golden |

## User-visible behaviours

| Behaviour | What a user sees |
|---|---|
| ingest.new-issue | a new forge issue appears in `queue.json` after forge-sync |
| ingest.outside-author | an issue of an author who is not trusted waits for the owner with no text or priority of its own, while one of a bot in `trusted_authors` is ready |
| dispatch.singleton | each unrelated issue gets its own PR |
| dispatch.grouped | issues grouped into one wave open one PR closing all members |
| grouping.mixed-concern-refusal | a group of mixed concerns is refused by group-check |
| grouping.demotion-after-plan-rescore | a group the plan rescored over budget is demoted to singletons |
| review.missing-criterion-detach | when a review finds a member's criterion unmet, `record-group --split` takes that member out of the group and back to planning, and the lead keeps the PR (a criterion with no verdict re-dispatches the reviewer instead) |
| stacking.child-replay-after-parent-merge | once its parent squash-merges, `stack-repair repair` retargets a stacked child to main and pushes the replay merge |
| epic.milestone-stacked-prs | an epic becomes milestone PRs stacked in order |
| status.page-github-forge-read | the status page datasets read a GitHub forge: a PR's review label, check runs and merged PRs become board cards |
| status.page-gitea-ci-signals | on a Gitea forge a PR's combined commit status reads as failing, running or green on the board |
| status.untracked-and-unclassified | an open PR no queue entry names, and an entry with an undocumented status, are listed instead of dropped |
| status.held-pr-waiting-on-you | a PR held with `needs-chef` is a move for the owner and the campaign reports `waiting_on_you` |
| status.stale-state | the status page reports `state_kind` stale when no state write is recent, even while an item waits on you |
| worker-return.per-role-validation | every worker role return is validated and malformed decision records are rejected |
| forge-sync.large-repo | forge-sync ingests a repo whose forge API payload exceeds 1 MiB without buffer truncation |
| ci.red-ci-trunk-red | red CI job logs are fingerprinted and shared unowned failures across PRs classify as trunk-red |
| ci.async-drain | with `pipeline.ci_mode: async` a new issue is planned while a pull request waits for CI, a red one is planned as a `ci-fix` ahead of it, a push starts a new wait, a green one goes to the merge gate, and once merged its record says so |
| review.changes-loop-converges | a review that still blocks is changes_requested until the third iteration and then rethink, a repeated finding is not raised twice, and a recheck-fixed finding is approved |
| design.aggregate-verdict | the design aggregate is ready only when three scorers agree on a winner by more than the dominance margin with no critical finding and no breaking consumer, otherwise blocked with the reason |
| forge-sync.queue-status-edges | forge-sync moves each queue entry along the status edges the forge decides: a closed issue ends it merged or closed, a landed PR on an open issue parks it blocked, and a PR closed unmerged releases it to ready |
| decisions.park-resolve-resume | a decision parked for the owner holds its blocked issue, and once it is resolved and the owner's answer is on the issue, forge-sync releases the issue to ready |
| docs.carry-staged-artifacts | a staged analysis note is carried into documentation/ and the root index is regenerated, so the carry step reports both paths |
