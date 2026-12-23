---
type: plan
summary: "feat(verify): refuse a new lint that starts with a non-empty baseline"
status: archived
outcome: implemented
review_trigger: "on issue-close #2832"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2832"
track: standard
supersedes_adr: null
---

# Plan - Issue #2832

## Objective
A change that adds a lint which starts with known violations already accepted fails the pull request lint, and the planner states that a new lint starts with an empty baseline.

## Design decisions
- **The check compares the change with its merge base.** "Adds" is a property of a change, not of a tree. `scripts/pr-lint.sh` already computes the merge base and runs small library commands, so `verify` needs no list of grandfathered baselines.
- **A baseline is either of two things**, new at head and not empty:
  - a data file matching the baseline file pattern of `scripts/lib/improvement-loop/diff-guard.ts` (export it rather than repeat it), outside `e2e/scenarios/`, which holds seed data (`fixtures/evals/score-baseline.json` is a live ratchet and stays in scope);
  - a list declared under `scripts/` (tests excluded) whose name ends in `BASELINE`, `ALLOWLIST`, `EXEMPTIONS`, `EXEMPT_PATHS`, `EXEMPT_FILES`, `EXEMPT_REL_PATHS`, `GRANDFATHERED` or `DIVERGENCES`: a variable, a property or a static member, read through a wrapping call, a method call and a name declared in the same file.
- **New means unknown at the merge base:** a path absent there (a rename is not new), or a name that none of the changed files declared there. A moved list left one of them, so it keeps its name and passes; a second list with a name used in an unchanged file is new.
- **Empty** means no accepted entry, split as the diff guard splits it: no list item, no non-zero count, since a count such as `"no-any": 37` is accepted debt, and no text, `true` or null, since a path mapped to its reason is an entry. The keys that describe a baseline (`$schema`, `version`, `schema_version`, `note`, `description`, `comment`, `meta`) are never entries, so settings go under `meta`. In a floor file (the diff guard's floor pattern, coverage files included) and a score baseline numbers are scores to keep and do not count, list items still do. A list in code follows the same rule. A text file is empty with only blank and comment lines.
- **Fail closed:** if the merge base cannot be read, the command fails with the git error.
- **Stated limit:** the rule goes by name, so a list named otherwise is left to review and to the planner rule. A map that classifies non-violations is not a baseline: the one planned for #2833 is named `PATHS_OUTSIDE_THIS_REPO`, which carries none of these names. A list imported from another file or computed at run time is not read either.

Alternative considered: a `verify` check with a frozen list of today's baselines. It runs without a base reference, but the list is itself a baseline that starts non-empty, and the same change can extend it. Extending the improvement loop's diff guard alone is not enough: it judges loop attempts only, and does not see lists declared in code.

## Touch-Paths
- `scripts/lib/baseline-launch.ts`
- `scripts/lib/baseline-launch.test.ts`
- `scripts/lib/improvement-loop/diff-guard.ts`
- `scripts/pr-lint.sh`
- `scripts/pr-lint.test.ts`
- `src/agents/planner.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

Not touched: `scripts/checks/` (named in the issue's touch hints; the rule needs a base reference, which `verify` does not have).

Overlap: #2834 and #2835 also edit `src/agents/planner.md`. Keep this edit to one bullet under step 6, "Enforce V-codes". No overlap with #2833.

## Documentation Impact
`src/agents/planner.md` states the rule. No other document changes.

## Critical Files
- `scripts/pr-lint.sh`
- `scripts/lib/improvement-loop/diff-guard.ts`

## Codebase Conventions
- A library command for the pull request lint lives in `scripts/lib/` with an `import.meta.main` block, as `scripts/lib/group-closes.ts` does.
- `scripts/pr-lint.sh` reports through `err` with a short prefix; no new V-code.
- `scripts/pr-lint.test.ts` stubs `bun`; a new command gets its own stub case.
- The decision is a pure function over file lists and contents; git is read only in the command block.

## Database/API Schema Changes
None.

## Execution Strategy & Stop Conditions
- If the command reports anything on its own pull request, stop: the change adds no baseline, so the detection is too wide.
- If #2834 or #2835 changes step 6 of `planner.md` first, stop and rebase that one bullet.
- If `verify` asks for a new coverage unit or a baseline entry, stop: a module in `scripts/lib/` should add none.

## Issue acceptance criteria, red tests and mutations
| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | A new non-empty baseline file fails | `baseline-launch.test.ts`: an added `x-baseline.json` with one entry, and an added `.txt` with one line: one finding each naming the file | return no findings; judge only JSON |
| 1b | A new non-empty list in code fails | same file: an added `FOO_ALLOWLIST` with one entry, in a new file and in an existing one: one finding each | read added files only |
| 1c | An empty start passes | an added baseline file with empty collections and a version; an added `FOO_EXEMPTIONS = []`: no finding | treat any added baseline as a finding |
| 1d | A count is debt, a floor is not | an added baseline with `{"version":1,"no-any":37}`: one finding; the same count at 0, and an added coverage baseline holding only floors: none; a coverage baseline with one `uncovered` item: one finding | ignore scalar numbers; count floor numbers |
| 2 | Existing baselines are not this rule's business | a grown existing file, a grown existing list, a list moved to another file, a renamed baseline file: no finding | decide newness by the diff's added lines |
| 2b | Seed data is not a baseline, other fixtures are | an added file under `e2e/scenarios/`: no finding; under `fixtures/`: one | drop the exclusion; widen it to `fixtures/` |
| 3 | The command fails closed and the lint fails with it | command on a temporary git repository: exit 1 on a finding and on an unknown base; `pr-lint.test.ts`: a stub failure makes the lint exit 1 and print it | exit 0 on a git error; remove the call from `pr-lint.sh` |
| 4 | `planner.md` states the rule | a test in `baseline-launch.test.ts` reads the file for the sentence that a new lint starts with an empty baseline | delete the bullet |

The existing no-growth rules keep their code: the only edit to the diff guard is an export, and its tests, like those of the end-to-end coverage baseline, pass unchanged.

## Task Breakdown
- [ ] **Failing tests**: write the rows of the table and the stub case. — **AC**: each new test fails for the missing behavior.
- [ ] **Library and command**: `scripts/lib/baseline-launch.ts`, taking the base reference as `--base`. — **AC**: rows 1 to 2b and the command half of row 3 pass.
- [ ] **Wiring**: call it from `pr-lint.sh` with the merge base it already computes. — **AC**: row 3 passes, the existing lint and diff guard tests pass, and the command reports nothing on this branch.
- [ ] **Rule**: the bullet in `planner.md`, then `bun run build`. — **AC**: row 4 passes, `bun run verify` passes and `planner.md` stays within its content budget.
- [ ] **Mutations**: apply each mutation of the table once and revert it. — **AC**: each fails its named test.

## Sprint Contract
Done means the acceptance criteria of the five tasks above, with the mutations listed in the pull request.

## Quality Gate Results
Checked on 2026-12-23, before implementation.

- touch_paths_declared: PASS (judged by hand: sources listed, generated copies covered by the build-targets phrase)
- schema_baseline: PASS (judged by hand: no schema change)
- ac_mapping: PASS (`plan-quality-gate.ts`)
- critical_files_exist: PASS (`plan-quality-gate.ts`)
- mitigation_concrete: PASS (`plan-quality-gate.ts`)
