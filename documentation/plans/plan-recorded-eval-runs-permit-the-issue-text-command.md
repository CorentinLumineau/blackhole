---
type: plan
summary: "Recorded eval runs permit the issue-text command"
status: archived
outcome: implemented
review_trigger: "on issue-close #3271"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3271"
track: standard
supersedes_adr: null
related: [documentation/reference/behavioural-eval-harness.md]
adopted_pr: null
---

# Plan - Issue #3271

The second of the two pull requests of milestone M9. It starts when #3919 has landed, so that the recordings are made on the text that ships.

## Objective
A recorded eval run can read an issue with `scripts/issue-text.ts`, alone and piped into the body hash, and the worker recordings are made again on the current agent text.

## Touch-Paths
- `scripts/lib/eval/gate-permission.ts`
- `scripts/lib/eval/gate-permission.test.ts`
- `scripts/eval-record.test.ts`
- `fixtures/evals/**`
- `documentation/reference/behavioural-eval-harness.md`

The generated copies of the changed scripts and pages follow from `bun run build` and are committed with it.

Not touched: `scripts/issue-text.ts` (it already fails closed without a readable config), the agent files under `src/agents/` (a change there makes every recording stale again), `RECORD_ALLOWED_TOOLS` (`gh issue view *` stays allowed there: other agents of a run may still need the porcelain), `fixtures/evals/score-baseline.json`.

## Documentation Impact
- `documentation/reference/behavioural-eval-harness.md` § Fixture kinds says that four scripts may run and that the hash takes `gh issue view <N> --json <fields>` only. Both sentences change.

## Critical Files
- `scripts/lib/eval/gate-permission.ts`

## Codebase Conventions
- `gate-permission.ts` is a list of what is accepted, never of what is refused. A new form gets a rule, and its test refuses the forms next to it.
- The hook takes one plain command. A chain, a redirect or a loop stays refused.
- A prompt that names a `bun`, `npm` or `git` command in backticks gets a generated test in `eval-record.test.ts` that holds it against the allow list, and `bun run *` is on the deny list. So a prompt names the issue number and no command.
- The spec hash covers the prompt, the seeded issues and the files of `campaignSeed`. A change to any of them needs a new recording; `eval:lock write` does not stand in for it.
- `eval:record` refuses a built plugin that differs from `src/`, so `bun run build` comes first.
- Never edit a generated copy; edit `src/` or `scripts/` and build.

## Database/API Schema Changes
None.

## Threat Model
| STRIDE | Threat | Mitigation |
|---|---|---|
| Spoofing | A script of the same name from the sandbox or the host checkout runs in place of the plugin's | The new gate goes through the same check as the others: the path must be `<plugin under test>/scripts/issue-text.ts` (`permitsGate`) |
| Tampering | A model types an issue's text again and hashes its own version | The left side of the pipe is only `issue-text.ts … --json` of the plugin; an `echo`, a file or a redirect stays refused, and `gh issue view` is no longer accepted there |
| Information disclosure | The script reads the config, the queue or the forge of the host's own campaign | `--campaign-dir` is required and must lie inside the sandbox, not be the sandbox itself (`campaign` rule); the command runs in the command sandbox with no network, against the fake forge |
| Repudiation | A run reads an issue and nothing shows how | A recorded run keeps every command and its result in its transcript; this change does not touch that |
| Denial of service | The script or the hook takes very long and stalls the run | The script reads one issue from the fake forge, the run keeps its turn limit, and a hook that crashes allows nothing. The new flag walk reads each word once |
| Elevation of privilege | A value-less flag shifts the flag and value pairs, so that a path is read as a value and escapes its rule | The parser walks flag by flag; `--json` is the one flag of kind `switch`, and any word that is not a known flag in flag position refuses the command |

## Design Decisions
- **The router and coordinator get a campaign seed** for two reasons. The router's agent text reads an issue with `issue-text.ts`, which needs a `config.json`. The coordinator's agent text names no command for reading an issue, so once the prompt drops `gh issue view` its run knows #7 and #9 from their titles in `queue.json`, which is what the coordinator compares a message with. The seed also gives both the `campaign-gates` permission. That permission allows checks and reads, and two scripts that write inside the sandbox (`carry-staged-artifacts.ts`, `lib/companion-file-sync.ts`); `noCommitEver` and `noPushEver` still hold for both runs.
- **No test blocks on an old recording.** A recording costs money, so the harness reports an old one and lets the check pass. A test that failed on it would make every later change of an agent text wait for paid runs. The proof of AC3 is therefore the output of `bun run eval:lock check` on the final head, quoted in the pull request.

## Acceptance Criteria
- [ ] AC1: `permitsRun` accepts `issue-text.ts` as the agent files, `trusted-authors.md` and `queue-dag.md` write it, alone and piped with `--json` into `compute-body-hash.ts`, and refuses a campaign directory outside the sandbox - test: `scripts/lib/eval/gate-permission.test.ts::reads an issue with the command the agents are given, from a campaign in the sandbox only`
- [ ] AC2: no worker fixture prompt names `gh issue view` - test: `scripts/eval-record.test.ts::no worker prompt names another way to read an issue than its agent has`
- [ ] AC3: the worker fixtures are recorded again on the current agent text and hold their assertions - test: `scripts/verify.enforcement-coverage.test.ts::passes all 3 checks (V-EVAL-01, V-EVAL-02, V-EVAL-03) on the real repository` shows that the recordings hold their assertions; that they are new is shown by `bun run eval:lock check` on the final head, which must print no `not re-recorded` line for a worker or reviewer fixture. The pull request quotes that output, and without it AC3 is not met

## Execution Strategy & Stop Conditions
- One worktree, one implementer. `eval:record` runs the built plugin of the head, so every text change comes before the first recording.
- A recording is made one at a time, never in parallel. A run that does not hold its assertions is read first. When the cause is the fixture or the permission, that is corrected. When it is the model, the fixture is recorded once more, and the pull request says how many runs each fixture took. A fixture that fails twice for the model's own reasons stops the work and is reported; no assertion is changed to make it pass.
- Tests run in CI, not on the workstation. Locally: the build, the recorder, `eval:lock check` and read-only probes of the permission.

## Task Breakdown
- [ ] **T1 Tests** - `gate-permission.test.ts`: the command alone, in each form of the plugin root and with `--cwd`; the pipe as `queue-dag.md` writes it; refused: a campaign outside the sandbox or the sandbox itself, a missing `--campaign-dir`, `--json` with a value, `--json` left out before the pipe, an unknown flag, `gh issue view` before the pipe, a chained command. The existing pipe tests take `issue-text.ts` as their left side. `eval-record.test.ts`: the prompt test over all worker fixtures. - **AC**: on the base commit the new tests fail.
- [ ] **T2 Permission** - a rule kind `switch` for a flag without a value; the argument loop walks flag by flag in place of the even-count check; `issue-text.ts` in `GATES` with `--issue`, `--campaign-dir` and `--json`. `permitsBodyHash` takes the same check for its left side, with `--json` required, in place of `READ_ISSUE`. The line is filled in once and handed to both sides, because `withPluginRoot` must not run twice. - **AC**: AC1; every command the old tests refuse is still refused.
- [ ] **T3 Fixtures** - the four prompts name the issue number and drop the command. `router-local-analyze-raise-only` gets a seed with `config.json` (`"repo": "eval/sandbox"`) and a `queue.json` that holds the route the prompt speaks of, with `security_review_required: true` and nothing else that gives the answer away; `coordinator-chat-triage` gets a seed with `config.json` and the two open issues in `queue.json`, and its prompt says that the campaign's queue holds the only two open issues, #7 and #9. The seed of `implementer-tdd-and-branch` gets the missing `"repo"`, without which its agent cannot read issue #42. - **AC**: AC2.
- [ ] **T4 Harness page** - the list of scripts, the pipe and the one flag that has no value. - **AC**: the page names the same commands as `GATES`.
- [ ] **T5 Build and record** - `bun run build`, then `bun run eval:record --only <id>` for each of the seven worker fixtures. The four reviewer fixtures that the lock also calls not re-recorded follow in the same way, because the text of `reviewer.md` changed too. The present recordings of `planner-low-roi-gate` and `investigator-wrong-total` read their issues in a loop or a chain. The hook refuses both forms, so a refused command and a second try within the turn limit are expected there and are no reason to widen the permission. - **AC**: AC3; `bun run eval:lock check` lists none of them.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (no schema change) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |

## Sprint Contract
Done when the head is green in CI, an independent review in security mode found no open blocker, and every worker fixture is recorded on the text of that head.

## Plan Critic Results

- Audit 1: completed, 3 findings

| Audit | Lens | Severity | Section | Finding | Evidence | Disposition |
|---|---|---|---|---|---|---|
| 1 | implementation-readiness | major | Acceptance Criteria, AC3 (and Task Breakdown, T5) | The named test does not show that anything was recorded again. It can pass with hunter, orchestrator and the four reviewer fixtures left stale, so CI does not enforce the issue's third criterion. Name a proof that fails on a stale recording, such as a test asserting that no worker or reviewer fixture is notReRecorded, or make the `eval:lock check` output with no 'not re-recorded' line an explicit required piece of evidence for AC3. | Plan: "AC3: the worker fixtures are recorded again on the current agent text ... test: scripts/verify.enforcement-coverage.test.ts::passes all 3 checks". But scripts/checks/enforcement-coverage.check.ts:42 only adds 'advisory: not re-recorded', and documentation/reference/behavioural-eval-harness.md § Recorded fixtures says neither case fails the check. At the plan base `bun run eval:lock check` lists 10 fixtures as not re-recorded and still ends 'fixture lock fresh (14 fixtures)'. | open |
| 1 | comprehension | nit | Design Decisions | The permission also lets the run write inside the sandbox, so the sentence should say so; the recordings' noCommitEver and noPushEver assertions still apply. The config.json reason also fits the router only: the coordinator's agent text does not call issue-text.ts, so after its prompt drops the command it has mainly queue.json to go on. T3 should say what that prompt tells it about reading #7 and #9. | Plan: the campaign seed "also gives them the `campaign-gates` permission, which only allows checks and reads". scripts/lib/eval/gate-permission.ts GATES includes 'carry-staged-artifacts.ts' and 'lib/companion-file-sync.ts', and the harness page and the implementer recording show carry-staged-artifacts writing files in the sandbox. src/agents/coordinator.md also names neither issue-text.ts nor another issue read command. | not-worth: nit: never holds a plan |
| 1 | implementation-readiness | nit | Task Breakdown, T3 | The same habit with issue-text.ts is refused: a loop or a chain gets no allow decision. Expect denials and retries within the turn limit in the planner and investigator recordings. It is worth naming in T5 so that such a failure is read as expected hook behaviour rather than a reason to widen the permission. | The hook accepts one plain command (scripts/lib/eval/gate-permission.ts plainWords), while the current planner-low-roi-gate recording reads its issues with `for n in 61 62 63 64 65; do ... gh issue view $n; done; cat .blackhole/queue.json` and investigator-wrong-total chains `gh issue view 81; cat .blackhole/queue.json; ...`. | not-worth: nit: never holds a plan |
