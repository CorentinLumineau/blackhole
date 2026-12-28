---
type: plan
summary: "fix(pipeline): async CI mode waits on a pull request for a check that only runs on the target branch"
status: archived
outcome: implemented
review_trigger: "on issue-close #3899"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3899"
track: standard
supersedes_adr: null
related: [documentation/decisions/ADR-146-async-ci-mode.md]
adopted_pr: null
---

# Plan - Issue #3899

## Objective
A repository can name the checks of its target branch apart from the checks of a pull request head. With one check of the pull request in `merge_ready.required_checks` and the target's check in the new `merge_ready.target_required_checks`, `ci-drain.ts` calls a green head `ready`, and every step that reads the target branch still waits for the target's check. Moving the check to the new key is only half of it: with no name left in `required_checks`, a head with skipped checks stays `pending`, as it does today.

## Touch-Paths
- `scripts/lib/merge-gate/merge-ready-config.ts`
- `scripts/lib/merge-gate/merge-ready-config.test.ts`
- `scripts/lib/merge-gate/ci-verdict.ts`
- `scripts/lib/merge-gate/merge-train-target.ts`
- `scripts/lib/merge-gate/merge-train-target.test.ts`
- `scripts/ci-verdict.ts`
- `scripts/ci-verdict.test.ts`
- `scripts/merge-train.ts`
- `scripts/merge-train.test.ts`
- `scripts/ci-drain.test.ts`
- `e2e/scenarios/merge-inputs/golden/trace.json`
- `scripts/lib/doctor/repo-checks.ts`
- `scripts/lib/doctor/repo-checks.test.ts`
- `src/references/config-template.md`
- `src/references/merge-gate.md`
- `src/references/ci-pipeline.md`

The generated copies follow from `bun run build` and are committed with it.

Sixteen entries, four above the file budget: seven are tests or stored output and three are pages, and `ci-verdict.ts` changes by one type and one re-export. Splitting them would leave a key without its check or its page.

Not touched: `scripts/ci-drain.ts` and `scripts/merge-check.ts`. Both read `merge_ready.required_checks` for a pull request head, which stays the meaning of that key; `merge-check.ts` takes its target read from `makeDeps` of `merge-train.ts`.

## Documentation Impact
- `src/references/config-template.md`: a row for the new key, which says that a repository that moves a check there names one check that runs on every pull request in `required_checks`; the row of `merge_ready.required_checks` says that it judges a pull request head, and the target branch too while the new key is absent; the rows of `ignored_paths` and `target_health_policy` name the list that judges the target.
- `src/references/merge-gate.md` § Target health: which list applies and what a named check that did not run on the tip does. The batch sweep (step 3 of the ordered merge) reads the same tip with `ci-verdict.ts`: its line gets the `--target` flag.
- `src/references/ci-pipeline.md`: one bullet for a head that waits for a check of the target branch, with both steps of the way out.

## Critical Files
- `scripts/lib/merge-gate/merge-ready-config.ts`
- `scripts/lib/merge-gate/merge-train-target.ts`

## Codebase Conventions
- A `merge_ready.*` key has a `…_KEY` constant and a `…FromConfig` reader in `merge-ready-config.ts`. Absent gives the default; a wrong type throws, so the gate fails closed. `ci-verdict.ts` re-exports both.
- `D-MERGEGATE-01` in `repo-checks.ts` validates every such list.
- Each key has a row in `config-template.md`, with its resolution when absent.
- A check that was asked for and did not run is `pending`, never a pass. `missing_config` makes that `pending` hold under `target_health_policy: "red_only"` too.
- Never edit a generated copy; edit `src/` or `scripts/` and build.

## Database/API Schema Changes
One optional config key, `merge_ready.target_required_checks`, an array of exact check names. No existing key changes its type or its name, and a config without the key reads as before in both CI modes.

## Threat Model
| STRIDE | Threat | Mitigation |
|---|---|---|
| Tampering | A pull request merges without a check the repository requires, because the check moved from one list to the other | `required_checks` is still read for every head by `ci-drain.ts`, `merge-check.ts` and `ci-verdict.ts`; only a read of the target takes the new key, and only when it holds a name |
| Elevation of privilege | The target branch counts as healthy although a named check never ran there | With the new key every name must be on the tip; one that is missing is `pending` with `missing_config`, which no policy lets through (`judgeTargetSha`) |
| Elevation of privilege | A cancelled run of a target check is cleared by a later skip | `cancelledClearsOnLaterSkipFromConfig` drops the names of both lists |
| Spoofing | Someone other than the campaign sets the key | No change: the key is read from the campaign's own `config.json`, as its neighbours in `merge-ready-config.ts` are |
| Repudiation | A held merge leaves no reason | No change: `targetHealthBlock` returns the reason with the key and the check names, and the train prints it |
| Information disclosure | A check name reaches a log it did not reach before | No change: `targetHealthBlock` prints names the old list printed too |
| Denial of service | A typo in the key stops every merge with no reason | A wrong type throws with the key's name, and `D-MERGEGATE-01` reports it; the block reason of the train names the key that asked for the check |


## Design Decisions
- **A new key for the target, not for the pull request.** `required_checks` is documented as "must have run and succeeded before CI counts green" and three scripts read it for a head. The target read is the later use, and the one that needs a list of its own.
- **Rejected: guess from the name or from the workflow files** which check belongs to the target. A check that has not started yet looks the same as one that never runs there, and the guess would let that head through.
- **Rejected: count skipped checks as passed when the target key is set.** With no `required_checks`, a head with skipped checks stays `pending` and the warning names that key, as today. A repository in the case of the issue moves its target check to the new key and names one check of the pull request in `required_checks`. The reporting repository has such checks: six of them ran and passed on each of its last 12 merged pull requests (read on 2026-12-28). A repository where no check runs on every pull request keeps today's answer: `ci-drain.ts` warns at the first read that `merge_ready.required_checks` is not set, so the head does not wait for two hours without a reason.
- **A name that is missing on the tip.** Today a listed check that did not run on the tip is left out when another one ran, because the one list also holds checks of a pull request that never run there. The new list holds checks of the target only, so that reason is gone and every name counts.

- **`ci-verdict.ts --target`.** The batch sweep judges the tip of the target with that script, which knows only one list. The flag has no value (`booleanFlag`, exit 2 when it gets one) and says that the snapshot is of the target branch; the script then takes the target list. Without the new key the flag changes nothing. `--required` still overrides either list.
- **The walk back stays as it is.** It starts only when no named check is on the tip. When some are there and one is missing, the tip is held and no older commit is read, so a running check on the tip is never passed over.

## Acceptance Criteria
The tests of AC1, AC2 and AC5 pin the drain, whose code does not change: they pass on the base commit. The case of the issue is shown by the tests of AC3 and of the `--target` flag, which fail there: today the only config that lets the target be judged is the one that holds the head.
- [ ] AC1: with `target_required_checks` set, a pull request head whose own checks are green becomes `ready` - test: `scripts/ci-drain.test.ts::a check of the target branch does not hold a pull request head`
- [ ] AC2: a required pull request check that is missing or pending still holds the head - test: `scripts/ci-drain.test.ts::a required check of the pull request that is missing or running still holds its head`
- [ ] AC3: a red or missing target-branch check still holds the merge - test: `scripts/merge-train.test.ts::target_required_checks judges the tip: a red or a missing name holds it, a check of the pull request does not`, and `scripts/ci-verdict.test.ts::--target takes the checks of the target branch and holds on a missing one`
- [ ] AC4: a config without the key reads as before in `blocking` mode, for the head and for the target - test: `scripts/lib/merge-gate/merge-ready-config.test.ts::targetRequiredChecksFromConfig falls back to required_checks and rejects bad types`
- [ ] AC5: a head with only passed and skipped checks, next to a required check that exists only on the target branch, is `ready` - test: `scripts/ci-drain.test.ts::a check of the target branch does not hold a pull request head`

## Execution Strategy & Stop Conditions
- One worktree, one implementer, one commit for the change, then the review documents.
- Stop and report when an existing test has to change its expectation: the behaviour without the key must not move. The exceptions are texts: the `D-MERGEGATE-01` detail, if it gains a count, and the usage text of `ci-verdict.ts` that an end-to-end golden stores.
- Tests run in CI, not on the workstation. Locally: the build and a read-only probe.

## Task Breakdown
- [ ] **T1 Tests** - the tests named above, plus: a name of the target list is dropped from `cancelled_clears_on_later_skip`; a tip of `ignored_paths` only, with one target check running and one missing, is held and not walked back from; the doctor reports a wrong type. - **AC**: on the base commit all fail except the drain tests, which are regression pins.
- [ ] **T2 Reader** - `TARGET_REQUIRED_CHECKS_KEY` and `targetRequiredChecksFromConfig(config)`, which returns `{ names, targetOnly }`: the new key when it holds a name, else `required_checks` with `targetOnly: false`. Absent and empty are the same, as they are for `required_checks`. The three readers of a list of check names share one validation. `cancelledClearsOnLaterSkipFromConfig` drops the names of both required lists. - **AC**: AC4.
- [ ] **T3 Target health** - `evaluateTargetHealth` takes `targetOnly` next to the names. When it is set, every name must be on the tip; one that is missing makes the tip `pending`, and `missing_config` names the new key (its type in `CiVerdict` gains that value). The block reason lists the pending names, running and missing together, and for the new key ends with "not every check it names ran on the tip". - **AC**: AC3; the existing tests of `merge-train-target.test.ts` and `merge-train.test.ts` stay as they are.
- [ ] **T4 Wiring** - `merge-train.ts` `makeDeps` reads the target list; `ci-verdict.ts` takes it with `--target`. The doctor validates the key. - **AC**: AC3 for both readers; AC1, AC2 and AC5 hold as before.
- [ ] **T5 Pages and build** - the three pages, then `bun run build`. - **AC**: a second build changes no file.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |

## Sprint Contract
Done when the head is green in CI, an independent review in security mode found no open blocker, and no existing expectation of the merge gate tests changed.

## Plan Critic Results

- Audit 1: completed, 4 findings
- Audit 2: completed, 4 findings

| Audit | Lens | Severity | Section | Finding | Evidence | Disposition |
|---|---|---|---|---|---|---|
| 1 | implementation-readiness | major | Design Decisions / Acceptance Criteria (merge-gate.md not updated for the batch sweep) | This is a second read of the target tip that the plan misses. Once the target check moves to `target_required_checks`, the sweep no longer requires it, so a missing target check no longer holds a merge (AC3). `required_checks` then holds a pull request check that may never run on the tip, so the same read stays pending and stops the sweep. The plan must say how this step gets the target list (for example `--required` with the target names, or a flag), and update that line. | src/references/merge-gate.md:204-207: in the gated-batch merge, "Before each merge, read the check verdict of `target_branch`'s tip (`scripts/ci-verdict.ts`)". scripts/ci-verdict.ts:56 takes `requiredChecksFromConfig(config)` unless `--required` is given. The plan says scripts/ci-verdict.ts reads that key "for a pull request head, which stays the meaning of that key", and only plans a change to § Target health. | resolved: the plan was revised for it, and audit 2 read the new version |
| 1 | implementation-readiness | major | Task Breakdown, T3 (walk-back while a name is missing) | With partial presence, a tip that touches only `ignored_paths`, has target check A still running and target check B absent, walks back and can return the parent's green. The running check on the tip is discarded, so the merge proceeds. Decide the rule, for example walk back only when no target name is on the tip, or when every present one passed, and add a test for a present but pending name. | T3: "a commit where one is missing is walked back from like one where none ran". scripts/lib/merge-gate/merge-train-target.ts:80-92 returns only the parent's verdict once it walks back, and stops early only for `hasRequired` or `red`. Today any required check present on the tip sets `hasRequired` (lines 57-59), so a queued or running one is never skipped over. | resolved: the plan was revised for it, and audit 2 read the new version |
| 1 | implementation-readiness | major | Acceptance Criteria AC1/AC5, Documentation Impact | Moving the check to the new key alone still leaves every such head `awaiting-ci`, then stuck. The required second step appears only in Design Decisions. AC1 and AC5 read as if the target key were enough, and no listed doc change tells the user to name a pull request check that runs on every PR (config-template row for the new key, or the ci-pipeline bullet). State it in the Objective, the ACs and the docs. | scripts/lib/merge-gate/ci-verdict.ts: `missingConfig = (options.requiredChecks ?? []).length === 0 && failing.length === 0 && skippedGating.length > 0`. The issue's case is 15 passed, 25 skipped, and only `verify main` in `required_checks`. Design Decisions: the repository "moves its target check to the new key and names one check of the pull request in `required_checks`". | resolved: the plan was revised for it, and audit 2 read the new version |
| 1 | implementation-readiness | major | Task Breakdown, T1 and T4 acceptance criteria | The AC1, AC2 and AC5 tests pass on the base commit, so T1's criterion cannot be met and these tests do not show the new behaviour. Label them as regression pins, or prove the issue's case with a test that fails before the change (the same config read by `merge-train` for the tip and by `ci-drain` for the head). | T1: "AC: on the base commit they fail." scripts/ci-drain.ts:86-91 builds its options from `required_checks` only and ignores unknown keys. A head with `required_checks: ['unit']`, unit passed and others skipped is already `ready` on the base commit, and a missing or running required check already holds it. T4 claims AC1, AC2 and AC5, but changes no code on the ci-drain path. | resolved: the plan was revised for it, and audit 2 read the new version |
| 2 | comprehension | major | Objective / Design Decisions (count skipped checks as passed rejected) / AC5 | For the reported repository shape, moving the check to the new key leaves the head `awaiting-ci` and then `stuck`, the same symptom. The fix holds only if a check that runs and passes on every pull request exists and is added to `required_checks`, and the plan neither shows that one exists nor covers a repository without one. AC5's test passes only because it adds such a name. Either handle the set-target-key, empty-`required_checks` head, or record that the reporter has such a check, or put this limit to the owner as a decision. | Plan: 'with no name left in `required_checks`, a head with skipped checks stays `pending`, as it does today'. The issue's case has `required_checks: ["verify main"]` only, 15 passed and 25 skipped checks, and per-PR gates in `decisions.owner_gate.gate_workflows`; its AC asks that a head whose own checks are green becomes `ready`, including 'a head with only passed and skipped checks and a required check that exists only on the target branch'. scripts/lib/merge-gate/ci-verdict.ts:227 sets `missing_config` whenever the required list is empty and a gating check was SKIPPED; gate workflows do not count as required. | intentional: accepted trade-off: still reported after the one revision |
| 2 | implementation-readiness | nit | Task Breakdown, T3 | With a partly missing target list the fixed text is false, and `CiVerdict` cannot tell absent from running. The implementer has to choose between a new field and a reworded message. | Plan: 'The block reason names the checks that did not run.' scripts/lib/merge-gate/merge-train-target.ts:19-21 builds the reason from `health.pending` with the fixed text 'no required check ran on the tip'; scripts/lib/merge-gate/ci-verdict.ts:217-225 puts running and absent names into the same `pending` list. | not-worth: nit: never holds a plan |
| 2 | implementation-readiness | nit | Task Breakdown, T2 | Add the change to T2 so the step is not left to be inferred from a test. | The Threat Model says '`cancelledClearsOnLaterSkipFromConfig` drops the names of both lists' and T1 tests it, but no implementation task (T2-T4) states the change; scripts/lib/merge-gate/merge-ready-config.ts:47-48 filters only `required_checks`. | not-worth: nit: never holds a plan |
| 2 | reuse | nit | Design Decisions, `ci-verdict.ts --target` | Name `booleanFlag` (usage exit 2) and add `target` to the `unknownFlagKeys` list, so the valued form is not read in two different ways. | Plan: 'The flag has no value'. scripts/lib/argv-flags.ts exports `booleanFlag`, which rejects a valued switch; `parseFlags` would bind `--target x` as a string. | not-worth: nit: never holds a plan |
