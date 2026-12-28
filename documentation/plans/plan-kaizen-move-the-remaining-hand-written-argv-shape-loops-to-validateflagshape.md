---
type: plan
summary: "[Kaizen] Move the remaining hand-written argv shape loops to validateFlagShape"
status: archived
outcome: implemented
review_trigger: "on issue-close #3911"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3911"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #3911

## Objective
Eleven of the twelve listed CLIs check the shape of their arguments with `validateFlagShape` instead of a loop of their own. `scripts/release-policy.ts` keeps its loop, because that loop does more than the shape check. Exit codes stay, except the one case named in § Design Decisions.

## Touch-Paths
- `scripts/group-check.ts`
- `scripts/queue-migrate.ts`
- `scripts/record-route.ts`
- `scripts/record-group.ts`
- `scripts/record-adoption.ts`
- `scripts/gh-budget.ts`
- `scripts/plan-gate.ts`
- `scripts/eval-live.ts`
- `scripts/plugin-update-signal.ts`
- `scripts/generate-doc-index.ts`
- `scripts/lifecycle.ts`
- `scripts/queue-migrate.test.ts`
- `scripts/record-route.test.ts`
- `scripts/gh-budget.test.ts`
- `scripts/plan-gate.test.ts`
- `scripts/eval-live.test.ts`
- `scripts/plugin-update-signal.test.ts`
- `scripts/generate-doc-index.test.ts`
- `scripts/lifecycle.test.ts`
- `e2e/scenarios/worker-and-state-cli/golden/trace.json`

The generated copies follow from `bun run build` and are committed with it.

## Critical Files
- `scripts/lib/argv-flags.ts`
- `scripts/plan-gate.ts`
- `scripts/record-route.ts`

## Codebase Conventions
- `validateFlagShape(argv, { valueFlags, booleanFlags, unexpectedArgPrefix })` returns the first problem as text, or null. The exit code stays at the call site.
- The helper's wording is accepted. It gets no message option: that would serve wording only.
- `unknownFlagKeys` runs before the helper, where it runs today, so the text for an unknown flag stays (`unknown flag(s): ...`).
- Checks on a value (a number, an absolute path, a known status, `true` or `false`) stay in the script.
- Never edit a generated copy; edit `scripts/` and build.

## Database/API Schema Changes
None. No flag is added or removed.

## Design Decisions
| Script | Call | What changes for the caller |
|---|---|---|
| `group-check` | all five as value flags; the second loop over parsed values goes too | nothing |
| `queue-migrate` | `campaign-dir` value, `apply` switch, prefix `Unexpected argument` | `needs a value` becomes `requires a non-empty value` |
| `record-route` | the keys of the mode, on `rest` | both `needs ... value` texts become `requires a non-empty value` |
| `record-group`, `record-adoption` | all keys (of the subcommand) as value flags | the same wording change |
| `gh-budget` | `repo-root`; `hasUnexpectedArg` and `badRepoRoot` go | a bad value hidden by a later good one is refused |
| `plan-gate` | all four as value flags; `hasUnexpectedArg` goes, every value check stays | the same; the gate only gets tighter |
| `eval-live` | `VALUE_FLAGS`, prefix `Unexpected argument` | the wording change; a hidden blank value is refused; a blank `--fixtures`, `--k` or `--effort` gets the helper's text |
| `plugin-update-signal` | all three as value flags, thrown as `UsageError`; the `resolve...` functions stay | the helper's text comes before the resolver's; a hidden bad value is refused |
| `generate-doc-index` | two switches, after the `booleanFlag` calls | `--check false --check` says `takes no value` |
| `lifecycle` (`docs`, `contract`) | the known switches, after the `booleanFlag` calls | `--write false --write` says `takes no value` |

- **`release-policy.ts` stays.** Its loop refuses a value that begins with one dash on every `--verified-sha`; the helper accepts `-x`, and the later check sees only the last value. Moving it would let `--verified-sha -x --verified-sha <sha>` pass.
- **`lifecycle move` stays without a shape check**, as today: it accepts an empty `--notes`.
- **One exit code changes.** `plugin-update-signal` with a bad `--plugin-root` directory and a later blank flag exits 2 instead of 1, because the shape is checked first.
- **One golden changes.** `worker-and-state-cli` records the text `plugin-update-signal` prints for a missing `--plugin-root` and `--remote` value; both lines get the helper's text, and the description carries a `Golden:` line.
- **`--__proto__`** is refused by all eleven. `unknownFlagKeys` cannot see that key, so some of them accept it today.
- The same kind of loop in scripts the issue does not name stays out of this pull request.

## Acceptance Criteria
- [ ] AC1: each listed script uses `validateFlagShape`, or the pull request says which loop does more and stays - test: `scripts/plan-gate.test.ts::a bad value hidden by a later good one is refused`
- [ ] AC2: the existing CLI tests pass; a changed message has its test updated - test: `scripts/record-route.test.ts::parseCliArgs rejects bad invocations via onUsage without exiting`

## Task Breakdown
- [ ] **T1 Tests** - update the changed texts in `queue-migrate`, `record-route`, `eval-live`, `plugin-update-signal`, `generate-doc-index` and `lifecycle`; add one test for a hidden bad value in `gh-budget`, `plan-gate`, `eval-live` and `plugin-update-signal`. - **AC**: no assertion on an exit code changes.
- [ ] **T2 Code** - the eleven scripts by the table. - **AC**: AC1 and AC2.
- [ ] **T3 Comparison** - a read-only script runs the parser of each script on the base commit and on the head over the same generated argument lists (missing, blank and `--` values, positionals, repeats, unknown flags), and lists every difference. - **AC**: each difference is one of the table; the summary goes into the Proof section.
- [ ] **T4 Build** - `bun run build`. - **AC**: a second build changes no file.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `plan_over_budget` | ADVISORY: plan exceeds max_files |

## Sprint Contract
Done when the head is green in CI, an independent review found no open blocker, and the comparison shows no difference outside the table.
