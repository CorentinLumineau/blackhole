---
type: plan
summary: "Plan for issue 2423 (S4c-1): the review-changes-loop and design-aggregate-verdict e2e scenarios plus an exhaustive 11-edge queue model test over QUEUE_TRANSITIONS, with no fast-check dependency; sleep-park-resume and carry-staged-artifacts deferred to S4c-2"
status: archived
outcome: implemented
review_trigger: "on issue-close #2423"
created: 2026-12-15
last_updated: 2026-12-15
related:
  - documentation/plans/plugin-e2e-behaviour-suite.md
  - documentation/decisions/ADR-053-behaviour-e2e-suite.md
  - documentation/runbooks/e2e-suite.md
---

# Plan - Issue #2423

## Objective

Slice S4c of #1244, delivered as **S4c-1 in this PR** and **S4c-2 as a named follow-up** (split decision below).
S4c-1 adds two pure-stdout e2e scenarios, `review-changes-loop` (`scripts/review-aggregate.ts`) and
`design-aggregate-verdict` (`scripts/design-aggregate.ts`), plus `scripts/lib/e2e/queue-model.test.ts`, a
**deterministic, exhaustive** test that takes each of the 11 legal `QUEUE_TRANSITIONS` edges through the real
queue-writing path (`installStateFile`, `scripts/lib/state-write-guard.ts`) and fails when one edge is removed
from the model.

**Decision (owner, not re-opened): no `fast-check` dependency.** The issue's "fast-check model-based sequence" becomes
an exhaustive enumeration over the 11 edges. With 11 edges the full set is checked in one pass, which a random
sequence would only approximate; this also leaves `package.json` and `bun.lock` untouched. The PR body's scope note
says so.

**Split decision.** Non-golden, non-seed changed lines: `queue-model.test.ts` about 130, two `scenario.json` about
90, catalogue/runbook about 12, baseline 1, so about 235; all four scenarios would be about 400, **under the
650-line threshold**. The split is made on feasibility and risk, not line count: the two deferred scenarios need
work this plan verified is not "no new argv":
- `sleep-park-resume`: `forge-sync` reads owner-decision comments with `GET repos/<repo>/issues/<n>/comments`, which is
  not in the fake forge's documented subset (`documentation/runbooks/e2e-suite.md` § How a scenario runs), so it exits
  97 until `scripts/lib/e2e/fake-forge.ts` answers it, with a test. `campaign-record park` also publishes state
  (`publishDecideState`), whose behaviour in the throwaway repo is unverified.
- `carry-staged-artifacts`: needs a `docs_governance` seed, a staged manifest, a base ref (`--base-ref HEAD`; the
  throwaway repo has no `origin/main`) and writes `documentation/**` markdown that the runner cannot golden
  (outputs are JSON-only), so only stdout (the carried-path list) can be asserted.
Reasoned goldens for those two would be guesses; S4c-1 ships the two whose scripts need no forge at all.
The PR body uses `Part of #2423` (not `Closes`) so the issue stays open for S4c-2. The orchestrator files the S4c-2
issue (this planner cannot write to the forge).

Pareto (Step 5): the issue states `gain=5 effort=6 priority=25`. Re-scored for S4c-1: Gain 6 (two behaviours with no
e2e coverage today, `design-aggregate` leaves the baseline, and the edge test pins `QUEUE_TRANSITIONS` against silent
edits), Effort 4 (two copied-shape scenarios, one test file, no new dependency), Priority 6 x (11 - 4) = 42, at or above
the 30 knee; planned. The orchestrator had already routed it (R-00363).

**Observation, filed not fixed (out of Touch-Paths):** ADR-053 line 197 says "illegal edges rejected by the write
guard", but `validateStateWrite` only rejects an out-of-enum `status`/`phase`; it accepts `merged -> ready`. The edge
test therefore asserts only what the guard enforces (enum membership, receipt for `in-flight`); the orchestrator should
file an issue to either enforce edge legality in the guard or amend the ADR sentence.

## Touch-Paths

- `scripts/lib/e2e/queue-model.test.ts` (new)
- `e2e/scenarios/review-changes-loop/scenario.json`
- `e2e/scenarios/review-changes-loop/seed/.blackhole/{config.json,audit-context.json,prior-open.json,reviewer-1.json,reviewer-2.json,reviewer-3.json,reviewer-4.json}`
- `e2e/scenarios/review-changes-loop/seed/forge.json`
- `e2e/scenarios/review-changes-loop/golden/{queue.json,forge-writes.jsonl,trace.json}`
- `e2e/scenarios/design-aggregate-verdict/scenario.json`
- `e2e/scenarios/design-aggregate-verdict/seed/.blackhole/{config.json,returns/design-ready.json,returns/design-dominance.json,returns/design-disagreement.json,returns/design-critical.json,returns/design-breaking.json}`
- `e2e/scenarios/design-aggregate-verdict/seed/forge.json`
- `e2e/scenarios/design-aggregate-verdict/golden/{queue.json,forge-writes.jsonl,trace.json}`
- `e2e/behaviours.md` (two new rows: `review.changes-loop-converges`, `design.aggregate-verdict`)
- `e2e/coverage-baseline.json` (delete the one line `"script:design-aggregate",`)
- `documentation/runbooks/e2e-suite.md` (one bullet under "Narrowings of ADR-053 slice S1" naming the two scenarios)

Not touched: `package.json`, `bun.lock` (no `fast-check`), `scripts/lib/e2e/fake-forge.ts` (no new argv: both
scripts make no forge call), `scripts/checks/**` (no new `.check.ts`, so no check-count fact moves),
`scripts/lib/campaign-status/queue.ts`. `scripts/lib/e2e/queue-model.test.ts` is a test file, not a mirrored build
source; no generated dist tree changes (`scripts/lib/build/targets.ts` is the SSOT; CI's V-BUILD gate confirms).

## Documentation Impact

- `e2e/behaviours.md`: rows `review.changes-loop-converges | a review that still blocks is changes_requested until the third iteration and then rethink, a repeated finding is not raised twice, and a recheck-fixed finding is approved` and `design.aggregate-verdict | the design aggregate is ready only when three scorers agree on a winner by more than the dominance margin with no critical finding and no breaking consumer, otherwise blocked with the reason`. Ids match `behaviourIds` (`scripts/lib/e2e/coverage.ts`).
- `documentation/runbooks/e2e-suite.md`: one bullet, "Two aggregate scenarios (`review-changes-loop`, `design-aggregate-verdict`) run `review-aggregate` and `design-aggregate` on seeded worker returns and golden their stdout in `trace.json`; no forge call is made."
- No new `documentation/` file apart from the staged durable plan; search-before-write: runbook and catalogue already cover the suite.

## Codebase Conventions

- **Golden hygiene** (`documentation/runbooks/e2e-suite.md` § Golden hygiene; `scripts/checks/e2e-golden-hygiene.check.ts`): no ISO timestamp, 40-hex sha or `/tmp/` `/home/` `/Users/` path in any `golden/*` line. Neither scenario writes a timestamp or path into stdout.
- **Goldens are CI-derived, never run locally** (owner rule, issue AC): author the goldens as the reasoned copy below; if CI's first `bun test scripts/e2e.test.ts` run differs, adopt the printed actual output verbatim, never hand-tune. Do not run `bun run e2e` or any test locally (`ci-first-verification`).
- **`Golden:` PR-body lines** (`scripts/pr-lint.sh`, `missingGoldenLines`): one per scenario, `Golden: review-changes-loop — new scenario: <reason>` and `Golden: design-aggregate-verdict — new scenario: <reason>`, em dash, non-empty reason.
- **Mandatory golden files**: every scenario ships `golden/queue.json`, `golden/forge-writes.jsonl`, `golden/trace.json` (`GOLDEN_FILES`, `scripts/lib/e2e/golden.ts`). Neither scenario writes a queue or calls the forge, so `queue.json` is exactly `null` plus newline, `forge-writes.jsonl` is empty (0 bytes), matching `e2e/scenarios/worker-return-per-role/golden/`.
- **Seed shape**: only `seed/.blackhole/` and `seed/forge.json` are copied into the throwaway repo (`runScenario`); worker-return fixtures go under `seed/.blackhole/` (as `worker-return-per-role` does), never at the seed root. `forge.json` is `{"repo":"acme/widgets","issues":[],"prs":[]}`; `config.json` `{"repo":"acme/widgets","target_branch":"main","forge":"github","parallel_max":2}`.
- **Tags live on `assert[]` entries that carry a `golden`** (`collectTags`): `{"golden":"trace.json","covers":["behaviour:<id>"]}`; never `covers` on the scenario. A `script:` tag is unnecessary: a step with `"run":"<name>"` already marks the script covered.
- **`assertNoUnscripted` / exit-97 rule** (`scripts/lib/e2e/runner.ts`, runbook § Exit 97 rule): checked after every `run` step. Both scripts make no `gh`/`gt` call, so it can only fail if a step shells to the forge; a failure here means the plan's no-forge premise is wrong: stop, do not loosen the shim.
- **JSON reads** in the new test go through `readJsonFile` (`scripts/lib/fs.ts`), never `JSON.parse(fs.readFileSync(...))`; temp dirs through `makeTempDir` (`scripts/lib/fs.ts`) (V-INT-02, not a local helper).
- **Section naming**: no `.check.ts` is added, so the `.check.ts` section-naming and check-count conventions do not apply; do not edit `scripts/lib/build/facts.ts`.
- **Reuse, do not reimplement**: the edge test calls `installStateFile` and `QUEUE_TRANSITIONS`/`QUEUE_STATUSES` as they are, builds the one receipt it needs with `receiptId` (`scripts/lib/wave-plan.ts`) exactly as `scripts/lib/state-write-guard.test.ts` ("wave receipt binding", `receiptOf`) does, and does not copy any guard logic.
- **Reviewer-return shape and audit context**: copy `e2e/scenarios/review-missing-criterion-detaches-member/seed/.blackhole/{audit-context.json,reviewer-output.json}` as the working shape; its `audit-context.json` (`changedFiles: ["src/sync/retry.ts"]`, `loaded_modules: []`) is proven to pass `findUnloadedAuditModules` and the `--reviewer-agent reviewer` check.
- **Build mirrors**: no Touch-Path is a build source or mirrored script; do not hand-enumerate dist trees (`scripts/lib/build/targets.ts`).
- **Comment discipline**: no issue numbers or review history in code comments; the pinned-edge list carries one comment stating why it is duplicated from `queue.ts`.

## Task Breakdown

- [ ] **T1 Edge test** `scripts/lib/e2e/queue-model.test.ts`. Define `PINNED_EDGES`, a literal array of the 11 `from->to` ids (`blocked->ready`, `blocked->merged`, `blocked->closed`, `ready->blocked`, `ready->in-flight`, `ready->merged`, `ready->closed`, `in-flight->ready`, `in-flight->blocked`, `in-flight->merged`, `in-flight->closed`), the independent second statement of the model, and a pure helper `edgeGaps(model, edges)` returning `{ missing, extra }` as set differences. Tests: (a) `edgeGaps(PINNED_EDGES, QUEUE_TRANSITIONS ids)` is `{ missing: [], extra: [] }`; (b) for each pinned edge, in a `makeTempDir` fixture write `queue.json` `{issues:{"42":{status:<from>,phase:"implement"}}}`, call `installStateFile({ livePath, archiveDir, content: <entry at to>, entityKey: "issues" })`, assert `{ ok: true }` and that `readJsonFile(livePath).issues["42"].status` is `<to>`, and that the edge is recorded in a `taken` set; `ready->in-flight` first writes `wave-receipt.json` (receipt of one unit `acme#42`, `config.json` `{repo:"acme"}`) because the guard binds that edge to a receipt; (c) `taken` equals the 11 pinned edges (`edgeGaps(taken, PINNED_EDGES)` empty); (d) mutation: for each pinned edge, `edgeGaps(PINNED_EDGES minus that edge, QUEUE_TRANSITIONS ids).missing` is exactly `[that edge]`, and `edgeGaps(taken minus that edge, PINNED_EDGES).missing` is exactly `[that edge]`, proving removing any one edge from the model fails the completeness assertion; (e) a candidate with `status: "done"` (outside `QUEUE_STATUSES`) is refused by `installStateFile` with a reason containing `valid values:`. — **AC**: the file exists; CI's `bun test` run of `scripts/lib/e2e/queue-model.test.ts` shows 11 edge cases taken plus the completeness and mutation tests passing; `grep -c "'in-flight->closed'" scripts/lib/e2e/queue-model.test.ts` is at least `1`; deleting one line from `PINNED_EDGES` makes test (a) fail, evidenced by test (d) asserting that exact outcome.
- [ ] **T2 Scenario `design-aggregate-verdict`**. `scenario.json`: `forge: github`, `repo: acme/widgets`, five `run: "design-aggregate"` steps each with `args ["--input-file", ".blackhole/returns/<f>.json"]` and `expect_exit: 0`, `assert: [{"golden":"trace.json","covers":["behaviour:design.aggregate-verdict"]}]`. Seeds (weights `{"fit":50,"cost":50}`, options `A` and `B`, `refactoring_impact: []`, critics' `findings: []` unless stated; one critic block repeated for `critic_a` and `critic_b`): `design-ready` (all three scorers A `{fit:4,cost:4}`, B `{fit:2,cost:2}`); `design-dominance` (all three A `{4,4}`, B `{3,3}`, margin 25, under the 30 delta); `design-disagreement` (primary and critic_a favour A `{4,4}` vs B `{2,2}`, critic_b favours B `{4,4}` vs A `{2,2}`); `design-critical` (ready input plus a `critic_a` finding `{option:"A",tag:"discriminating",severity:"CRITICAL",note:"..."}`); `design-breaking` (ready input plus `primary.refactoring_impact: [{consumer:"x",classification:"BREAKING"}]`). Reasoned `trace.json` stdout (`aggregateDesign`, `DESIGN_DOMINANCE_DELTA = 30`; all margins use `(top - runner) / top * 100`, 50 and 25 are exact in floating point): ready -> `status "ready"`, `winner "A"`, `reasons []`, three scorer rows margin `50`; dominance -> `blocked`, `winner null`, `reasons ["dominance"]`, margins `25`; disagreement -> `blocked`, `winner null`, `reasons ["disagreement"]`, winners `A`,`A`,`B` margin `50`; critical -> `blocked`, `reasons ["critical-finding"]`; breaking -> `blocked`, `reasons ["breaking-consumer"]`. `queue.json` golden `null`, `forge-writes.jsonl` empty. — **AC**: CI shows `ok design-aggregate-verdict` in `bun test scripts/e2e.test.ts`; `jq -r '.[].stdout | fromjson | .status' e2e/scenarios/design-aggregate-verdict/golden/trace.json` prints `ready` then `blocked` four times, `jq -r '.[].stdout | fromjson | .reasons | join(",")'` prints an empty line, `dominance`, `disagreement`, `critical-finding`, `breaking-consumer` in that order, and every trace entry has `exit` `0`.
- [ ] **T3 Scenario `review-changes-loop`**. `scenario.json`: four `run: "review-aggregate"` steps, each with `--reviewer-file`, `--issue-ref 21`, `--pr-ref 31`, `--reviewer-agent reviewer`, `--audit-context-file .blackhole/audit-context.json`, `--review-iteration N`, `expect_exit: 0`; `assert: [{"golden":"trace.json","covers":["behaviour:review.changes-loop-converges"]}]`. Seeds: `audit-context.json` copied from `review-missing-criterion-detaches-member`; one BLOCK finding `F` = `{vcode:"V-TEST-11", severity:"BLOCK", file:"scripts/lib/example.test.ts", line:12, summary:"assertion cannot fail"}` (V-TEST-11 is BLOCK in `blackhole-vcodes.md`); `reviewer-1.json` = `{status:"complete",findings:[F],loaded_modules:[]}`; `prior-open.json` = `[F + {id:"F-00001", status:"open", issue_ref:21, pr_ref:31}]`; `reviewer-2.json` = the same finding again (a repeat); `reviewer-3.json` = `{status:"complete",findings:[],recheck:[{finding_id:"F-00001",verdict:"fixed",evidence:"assertion now keyed on the buggy input"}],loaded_modules:[]}`; `reviewer-4.json` = a fresh BLOCK on a different file (`scripts/lib/other.test.ts`). Steps: (1) reviewer-1, iteration 1, no prior -> `changes_requested`, `blockers_count 1`; (2) reviewer-2, iteration 2, `--prior-file prior-open.json` -> still `changes_requested`, `findings` is the one prior row, `rechecked` lists `F-00001` (no-repeat rule, `dropRepeatsOfPrior`); (3) reviewer-3, iteration 2, prior-open -> `approved`, `lgtm true`, `findings []` (`resolveRecheckExclusions`); (4) reviewer-4, iteration 3, no prior -> `rethink` (`MAX_REVIEW_ITERATIONS = 3`, `rethink = !lgtm && iteration >= 3`). Stdout key order is `aggregateReview`'s return then `reviewer_agent`: `status, findings, blockers_count, lgtm, pareto_candidates, unresolved_recheck, rechecked, unverified, reviewer_agent`. Stderr warnings (`--base-ref omitted`, `--verification-file omitted`) are not in the trace. `queue.json` golden `null`, `forge-writes.jsonl` empty. — **AC**: CI shows `ok review-changes-loop`; `jq -r '.[].stdout | fromjson | .status' e2e/scenarios/review-changes-loop/golden/trace.json` prints `changes_requested`, `changes_requested`, `approved`, `rethink` in that order, and `jq -r '.[].stdout | fromjson | .blockers_count'` prints `1`, `1`, `0`, `1`.
- [ ] **T4 Catalogue, baseline, runbook**. Add the two rows to `e2e/behaviours.md`; delete the line `"script:design-aggregate",` from `e2e/coverage-baseline.json` (it is covered by T2's spawned step; the new behaviour units are covered in the same PR so they never enter `uncovered`; do not run `--write-baseline` locally); add the runbook bullet. — **AC**: CI's `V-E2E-01` coverage check passes (covered `script:design-aggregate`, no dangling tag, no growth); `git diff --stat -- e2e/coverage-baseline.json` shows one deletion and no insertion.
- [ ] **T5 CI confirmation**. Push once; read the `e2e` and unit-test jobs; if a golden differs, replace it with the printed actual output only when the delta is a field the reasoning above did not predict AND the run exit codes are 0 (otherwise stop: the model of the script is wrong). — **AC**: the CI run on the pushed head shows `ok review-changes-loop`, `ok design-aggregate-verdict` and `queue-model.test.ts` green; the job name and status are quoted in the completion evidence.

## Execution Strategy & Stop Conditions

- If any seeded step exits non-zero in CI (for example `reviewer skipped on-demand audit module`), then stop and re-copy `audit-context.json` verbatim from `review-missing-criterion-detaches-member`; if it still fails, report rather than weakening `findUnloadedAuditModules`.
- If CI reports `unscripted argv` for either scenario, then abort that scenario: its no-forge premise is false, and extending `scripts/lib/e2e/fake-forge.ts` is outside this plan's Touch-Paths.
- If `installStateFile` refuses an edge other than `ready->in-flight` in test (b), then stop and report the refusal reason: the guard enforces more than this plan found, and the model needs that rule, not a bypass.
- If the hygiene check flags a golden line, then revert that line to its placeholder and report that `scripts/lib/e2e/normalize.ts` needs a fix, which is out of Touch-Paths.
- If the diff outside the golden and seed files exceeds 650 lines, then abort the PR and split further before pushing.

## Sprint Contract

Done when: T1-T5 ACs hold, the PR body carries `Part of #2423`, the scope note (no `fast-check`: exhaustive 11-edge enumeration), both `Golden:` lines, and a "Deferred to S4c-2" list (`sleep-park-resume`, `carry-staged-artifacts`, queue-edge tags via a `forge-sync` scenario, fake-forge `GET issues/<n>/comments`), and CI is green on the pushed head.

**S4c-2 (named follow-up, not in this PR)**: `sleep-park-resume` (`campaign-record park` -> `resolve` -> `forge-sync` takes `blocked -> ready`; needs fake-forge `GET repos/<repo>/issues/<n>/comments` with a test, and a check that `publishDecideState` is inert in the throwaway repo), `carry-staged-artifacts` (docs_governance seed, `.blackhole/staged/<N>/manifest.json`, `--base-ref HEAD`, golden the carried-path stdout), and one `forge-sync` scenario tagging `transition:` units so the 11 `transition:` baseline entries can actually shrink (they only shrink from scenario-assertion tags; `queue-model.test.ts` is a unit test and cannot tag).
