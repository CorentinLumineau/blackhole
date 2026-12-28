---
type: plan
summary: "[Kaizen] expandCodeCell drops multi-hyphen V-codes (V-DOC-GOV-*, V-QA-LIVE-01) from E2E coverage inventory"
status: archived
outcome: implemented
review_trigger: "on issue-close #3822"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3822"
track: standard
supersedes_adr: null
related: [documentation/decisions/ADR-053-behaviour-e2e-suite.md, documentation/runbooks/e2e-suite.md]
adopted_pr: null
---

# Plan - Issue #3822

One pull request for the two issues of one initiative milestone: #3822 (lead) and #3909.

## Objective
The V-E2E-01 inventory lists every V-code of the table, multi-segment codes included, and the codes that become visible are covered by eval cases, so the coverage baseline does not grow. A failed reviewer fixture never reports an empty reason, in V-EVAL-01 as in V-EVAL-03.

## Touch-Paths
- `scripts/lib/e2e/coverage.ts`
- `scripts/lib/e2e/coverage.test.ts`
- `scripts/lib/e2e/coverage-inputs.test.ts`
- `scripts/lib/eval/replay.ts`
- `scripts/lib/eval/enforcement-coverage.ts`
- `scripts/lib/eval/enforcement-coverage.test.ts`
- `scripts/checks/enforcement-coverage.check.ts`
- `src/references/blackhole-vcodes.md`
- `e2e/evals/reviewer/**`
- `documentation/runbooks/e2e-suite.md`
- `documentation/reference/enforcement-inventory.json`

The generated copies of the V-code table and of the changed scripts follow from the build and are committed with it.

Not touched: `e2e/coverage-baseline.json` (it must not grow, and no listed unit becomes covered), `scripts/lib/check-common.ts` (its `expandVcodeTableKey` does nearly the same as `expandCodeCell` but drops `V-E2E-01`; merging the two is a finding of its own), `scripts/eval-replay.ts` (its output is a labelled CLI line, not a check detail), `scripts/pr-lint.sh` (the growth gate stays as it is).

## Scope Amendments
- 2026-12-28 — widen — `fixtures/evals/fixtures.lock.json` — every canary entry hashes the whole V-code table, so T3 makes the lock stale; `bun run eval:lock write` rewrites it, with no recording session. It is a regenerated hash file and no hand-written work, so it is not in the size below.

## Documentation Impact
- `documentation/runbooks/e2e-suite.md` § Eval cases and coverage has a table of cases that names the two `solid-02` cases only. The four new cases and the two committed `doc-08` cases, which it misses, get a row each.
- `documentation/reference/enforcement-inventory.json` is generated from the V-code table (`bun run eval:inventory`) and changes with the site of V-QA-LIVE-01.

## Critical Files
- `src/references/blackhole-vcodes.md`
- `scripts/lib/e2e/coverage.ts`

## Codebase Conventions
- A code whose table row names `reviewer.md` as primary enforcement site is a T5 unit, covered only by an eval case under `e2e/evals/` with a `covers.json`; one `#trigger` and one `#near-miss` tag cover it (`e2e/behaviours.md` § Units).
- An eval case is `prompt.md` (frontmatter `max_turns`, `allowed_tools`), `graders/criteria.md` (frontmatter `type: llm`, `weight`) and `covers.json`; `e2e/evals/reviewer/doc-08-trigger` and `doc-08-near-miss` are the pattern for the files, not for the severity: V-DOC-08 is BLOCK, the five codes here are WARN. One `covers.json` may carry several tags.
- `e2e/coverage-baseline.json` only shrinks: `scripts/pr-lint.sh` fails a pull request that adds an entry.
- `ReviewerReplayResult` and the function that fills it live in `scripts/lib/eval/replay.ts`; both users of a failure text already import from there.

## Database/API Schema Changes
None.

## Threat Model
No input from outside the repository is read. The pattern runs on the first cell of the repository's own V-code table; the new form `^V-[A-Z0-9]+(?:-[A-Z0-9]+)*-\d+$` has one separator between repeated groups, so it cannot backtrack exponentially. The guard that matters, the growth gate of V-E2E-01, is unchanged and still judges this pull request.

## Issues
### #3822
- #3822.1: `expandVcodeIds` on `src/references/blackhole-vcodes.md` returns every code of the table, among them `V-DOC-GOV-01` to `V-DOC-GOV-04` and `V-QA-LIVE-01` - test: `scripts/lib/e2e/coverage-inputs.test.ts::every V-code of the table is a unit, multi-segment codes included`
- #3822.2: a multi-segment code expands on its own and in a slash group (`V-DOC-GOV-01/02`), while single-segment codes, codes with a digit and prose rows give what they gave before - test: `scripts/lib/e2e/coverage.test.ts::expandVcodeIds keeps multi-segment codes, alone and in a slash group`
- #3822.3: the five new units are covered by a trigger and a near-miss eval tag, `e2e/coverage-baseline.json` has no new entry and V-E2E-01 passes - test: `scripts/lib/e2e/coverage-inputs.test.ts::committed reviewer eval pairs tag both halves, so those units are covered and no longer baselined`

### #3909
- #3909.1: a clean fixture that is cited as proof and fails with a BLOCK finding gives a non-empty reason - test: `scripts/lib/eval/enforcement-coverage.test.ts::reports the BLOCK findings of a failed clean fixture cited as proof`
- #3909.2: V-EVAL-01 and V-EVAL-03 use one shared failure formatter - test: `scripts/lib/eval/enforcement-coverage.test.ts::reports the BLOCK findings of a failed clean fixture cited as proof`

## Group Size
- loc: 330
- files: 11
- domains: 3

The four eval cases are twelve short files under the one `e2e/evals/reviewer/**` entry; they are about 200 of the lines. Counted one by one, the hand-written files are 21, above the group budget of 12 that the entry count is held to; the change stays one pull request because #3822 cannot pass V-E2E-01 without its cases. Only the four new case folders are written: `solid-02` and `doc-08` stay as they are.

## Execution Strategy & Stop Conditions
- One worktree, one implementer, one commit per issue with its number in the subject, then the review documents.
- Stop and report when `bun run scripts/e2e-inventory.ts` still shows an uncovered unit that `e2e/coverage-baseline.json` does not list, or when a sixth code appears: the baseline is never extended to get past that.
- Tests run in CI, not on the workstation. Locally: the build, the inventory generator, the lock writer and its check, `e2e-inventory.ts` and a read-only probe.

## Task Breakdown
- [ ] **T1 Tests for #3822** - `coverage.test.ts` and `coverage-inputs.test.ts`: the two new tests, and the expected tag list of the committed eval pairs. - **AC**: on the base commit `expandVcodeIds` returns none of the five codes, so both new tests fail there.
- [ ] **T2 Pattern** - `expandCodeCell` accepts `^V-[A-Z0-9]+(?:-[A-Z0-9]+)*-\d+$`; the prefix logic for `/NN` continuations stays. - **AC**: #3822.1 and #3822.2.
- [ ] **T3 Site of V-QA-LIVE-01** - its table row names `reviewer.md § Runtime Proof Audit` as primary enforcement site, like V-PROOF-01. The rule text and the severity stay. Reason: `src/references/audits/33-runtime-proof-audit.md` holds the check and is included in `reviewer.md`, `phase-review.md` says the reviewer checks it, and no script emits the code, so a T2 scenario could never cover it. - **AC**: `e2e-inventory.ts` counts the code in the T5 row.
- [ ] **T4 Eval cases** - `doc-gov-trigger`: one new document that breaks V-DOC-GOV-01 to 04 at once (a duplicate of an existing guide with no search recorded, a missing required frontmatter key, a date-stamped filename, a `supersedes:` target that is still `current`); `doc-gov-near-miss`: the same replacement done by the rules. Both prompts state that `docs_governance.enabled` is `true`, because the audit is off without it. `qa-live-trigger`: the acceptance criteria name a running page, the `## Proof` section holds unit test output only; `qa-live-near-miss`: the same change with evidence from that page. Decided here:
  - Severity: the graders ask for the code tied to its defect, at any severity. The five codes are WARN and the audit has no override, so a severity test would add nothing.
  - No tree: a live case has no repository, so each prompt carries what the audit would read there. The trigger shows the index and the existing guide, `status: current`, as unchanged context; the near-miss shows both files in the diff and says that the folder holds nothing else.
  - Recorded search: a sentence in the PR description that names the places and words searched and the one match. The trigger has none.
  - The near-miss adds a new file on purpose. `doc-governance.md` § Supersede-on-Overwrite asks for that when the approach changes: old guide `deprecated` and left in place, new guide with `supersedes:`, both indexed. The description says that this is another approach and not an update of the old one, which is what separates it from § Search-Before-Write.
  - `qa-live-near-miss` differs from its trigger in one line, the evidence from a preview deployment of the head.
  - Both `qa-live` diffs change a label a visitor reads, so the runtime proof audit applies (`gates/17-runtime-proof.md`).
  - Trial: before the pull request opens, a reviewer subagent answers each prompt once and a second agent grades the answer by `criteria.md`; a case that fails a correct review is corrected. The result goes into the `## Proof` section. This is no `claude plugin eval` run: that one belongs to the live tier, which the owner starts.
  Each grader passes on the codes under test only: a trigger grader wants every tagged code, tied to its own defect; a near-miss grader fails on any tagged code and on a reply that is no review. - **AC**: #3822.3.
- [ ] **T5 Shared formatter for #3909** - move `formatReviewerFailure` from `enforcement-coverage.check.ts` to `replay.ts`, beside `ReviewerReplayResult`, exported; V-EVAL-03 imports it, and `checkReviewerFixtureProof` uses it in place of its own join. Its separator is a comma and a space, so the V-EVAL-01 detail changes from `a; b` to `a, b` and the one test that pins it is updated. - **AC**: #3909.1 and #3909.2; one definition of the text in the repository's checks.
- [ ] **T6 Generated files and runbook** - in this order: `bun run build`, `bun run eval:inventory`, `bun run eval:lock write`; six rows in the runbook table. - **AC**: a second run of the three changes no file, and `bun run eval:lock check` passes.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (no schema change) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `member_ac_mapping` | PASS |

## Sprint Contract
Done when the head is green in CI, an independent review found no open blocker, and `e2e/coverage-baseline.json` is byte-identical to the base.

## Plan Critic Results

- Audit 1: completed, 3 findings
- Audit 2: completed, 3 findings

| Audit | Lens | Severity | Section | Finding | Evidence | Disposition |
|---|---|---|---|---|---|---|
| 1 | implementation-readiness | blocker | Task Breakdown, T3 and T6; Touch-Paths | Built as written, V-EVAL-02 reports the canaries stale and the head cannot go green, and the fix lies outside the declared Touch-Paths. Add fixtures/evals/fixtures.lock.json to Touch-Paths and the `bun run eval:lock write` step to T6 and to the local commands (the check's own message points to eval:record, which needs a paid session). Update the group file count. | T3 edits the V-QA-LIVE-01 row of src/references/blackhole-vcodes.md. Every canary fixture hashes that whole file: scripts/lib/eval/fixture-lock.ts:45-48 puts VCODES_PATH in ALWAYS_ON_GLOBS, and fixtures/evals/fixtures.lock.json:108,266,337,410,460 record its current sha256. Touch-Paths and T6 ('bun run build, bun run eval:inventory') never name the lock, and the build does not write it. Earlier table edits committed it (1eec512bc changed only fixtures/evals/fixtures.lock.json under fixtures/). | resolved: the plan was revised for it, and audit 2 read the new version |
| 1 | implementation-readiness | major | Task Breakdown, T4 | The implementer must decide the expected severity, how the existing guide and the supersedes target reach a reviewer with no tree, what counts as a recorded search, and whether the near-miss adds a new file (with supersedes and a deprecated old doc) or updates in place. State these, or the near-miss can be graded failing on a legitimate V-DOC-GOV-01 and the trigger can be unreachable. | The plan says 'e2e/evals/reviewer/doc-08-trigger and doc-08-near-miss are the pattern', and that pattern's grader requires BLOCK severity; V-DOC-GOV-01..04 and V-QA-LIVE-01 are WARN (src/references/blackhole-vcodes.md:74-77,121). The pattern prompt also says 'there is no repository to read', while src/references/audit-modules/27-doc-governance-judgment-audit.md makes tree-wide resolution binding (grep documentation/ and INDEX, read the supersedes target). The near-miss is only 'the same replacement done by the rules', and src/references/doc-governance.md:15-17 says an existing doc on the same concern is updated in place, not duplicated in a new file. | resolved: the plan was revised for it, and audit 2 read the new version |
| 1 | comprehension | nit | Documentation Impact | The table does not list every eval case today. Add the two doc-08 rows with the four new ones, or do not describe it as the list of cases. | Plan: 'documentation/runbooks/e2e-suite.md § Live tier lists the eval cases; the four new ones get a row each.' The table at documentation/runbooks/e2e-suite.md:363-366 lists only the two solid-02 cases; the committed doc-08 pair has no row. | not-worth: nit: never holds a plan |
| 2 | implementation-readiness | major | Task Breakdown, T4 (trial run of the prompts); Execution Strategy & Stop Conditions | The implementer has to guess how the trial is run: `claude plugin eval` or a spawned reviewer subagent, with the plugin built from the head or the installed copy, and whether a paid model run is allowed. The plan also does not say what to do if it cannot run, or where the result is recorded. This trial is the only check that the four cases, and the severity and no-tree decisions, work. | T4 says 'Before the pull request opens, each prompt runs once against the reviewer agent, and a case whose answer its grader would fail is corrected.' Execution Strategy lists what runs locally as 'the build, the inventory generator, the lock writer and its check, e2e-inventory.ts and a read-only probe', with no model run. The repository's eval path is `claude plugin eval` against a live model (scripts/lib/e2e/coverage.ts:35, 'eval-live'), and the Sprint Contract asks only for green CI, which V-E2E-01 satisfies from the covers.json tags and a grader file without running a case. | intentional: accepted trade-off: still reported after the one revision |
| 2 | implementation-readiness | nit | Task Breakdown, T4 (qa-live cases) | Say that the qa-live diff is a user-visible change (for example a UI or API change). Otherwise the audit that holds V-QA-LIVE-01 can skip itself and the trigger case fails. | src/references/audits/33-runtime-proof-audit.md: 'Entry condition: the PR diff is a user-visible change per gates/17-runtime-proof.md ... Not user-visible, emit no finding.' src/references/gates/17-runtime-proof.md excludes docs, tests, agent prompts and internal scripts. T4 specifies only the acceptance criteria and the Proof section of the two qa-live prompts. | not-worth: nit: never holds a plan |
| 2 | implementation-readiness | nit | Group Size | The glob hides the overrun from the budget, and it also allows edits to the existing solid-02 and doc-08 cases. Listing the four new case directories would narrow the scope and give a true file count, or the plan could state the overrun. | 'files: 11' and 'The four eval cases are twelve short files under the one `e2e/evals/reviewer/**` entry'. group-check.ts passes because it measures Touch-Path entries, so the glob counts as one. The hand-written files actually changed are about twenty, above the max_files budget of 12 in scripts/lib/pr-sizing.ts:50 and below the ceiling of 24. | not-worth: nit: never holds a plan |
