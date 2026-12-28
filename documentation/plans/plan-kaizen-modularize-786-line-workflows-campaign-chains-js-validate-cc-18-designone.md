---
type: plan
summary: "[Kaizen] Modularize 786-line workflows/campaign-chains.js (validate CC=18, designOne CC=19) into build-assembled source parts"
status: archived
outcome: implemented
review_trigger: "on issue-close #3421"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3421"
track: standard
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #3421

## Objective
`bun run build` assembles `workflows/campaign-chains.js` from eleven source parts, by ordered concatenation, the way `scripts/lib/build/status-dashboard.ts` builds the dashboard page. The file stays one script that the `Workflow` tool can run. `validate` and `designOne` are then split so that each has a cyclomatic complexity of at most 10. No behaviour changes: same agent calls, same order, same labels, same prompts, same error texts.

A bundler and generated TypeScript are rejected: the tests assert on the source text, and the runtime needs one function body with a top-level `return`.

## Touch-Paths
- `workflows/src/campaign-chains/**`
- `workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`
- `scripts/lib/build/campaign-chains.ts`
- `scripts/lib/build/campaign-chains.test.ts`
- `scripts/lib/build/status-dashboard.ts`
- `scripts/build.ts`
- `scripts/checks/build.check.ts`
- `scripts/verify.build.test.ts`
- `scripts/lib/build/paths.ts`
- `scripts/lib/stack-overlap.test.ts`
- `.gitattributes`
- `src/references/merge-conflict-protocol.md`
- `documentation/architecture.md`
- `documentation/reference/stitch-contribution-rules.md`
- `documentation/decisions/ADR-055-regenerated-files-exempt-from-stack-overlap.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

This is above the file budget: five entries are tests, four are pages, and the lists change by one line each. Splitting it would leave an assembled file that no check guards.

Not touched: `scripts/lib/build/trees.ts`, `scripts/lib/build/clean.ts`, `scripts/lib/build/claude-plugin-runtime.ts`, `scripts/lib/dispatch-waiver-lint.ts`, `scripts/lib/stack-overlap.ts`, `scripts/lib/stack-parent.ts`, `scripts/lib/plan-touch-paths.ts`, `scripts/verify.campaign-chains-load.test.ts`, `src/references/claude-code-native.md`, `src/references/orchestrator-dispatch.md`.

## Documentation Impact
No page names the file as the place to edit. Four pages say something that stops being complete:
- `documentation/architecture.md` § Committed target trees, the paragraph on the repo-root workflow scripts: it says that the build copies them verbatim. Add one sentence: `campaign-chains.js` is itself assembled from its parts first, so edit the parts.
- `documentation/reference/stitch-contribution-rules.md`, item 2 of "Never touch": one sentence that names the assembled file as a build output and the directory of its parts as the place to edit.
- ADR-055, the amendment section: one bullet, because its text lists the paths the stack-overlap exemption covers.
- `src/references/merge-conflict-protocol.md`, item 1 of the classification rule: one clause, because two pull requests on different parts no longer stack and can meet in the assembled file at merge time. It is in the generated class: resolve the parts first, then rebuild it.

No change: `src/references/claude-code-native.md` tells the caller to read and pass the assembled file, and `scripts/verify.campaign-chains-load.test.ts` pins that sentence in three copies. `src/references/orchestrator-dispatch.md` cites `designOne` and `critiquePlan` in the assembled file, and both names stay declared there. `README.md`, `ARCHITECTURE.md` and `AGENTS.md` do not mention the file.

## Critical Files
- `workflows/campaign-chains.js`
- `scripts/build.ts`
- `scripts/lib/build/paths.ts`

## Codebase Conventions
- An assembled file has a module in `scripts/lib/build/` with an ordered `…_PARTS` constant, a pure `assemble…` function and a `sync…` function that writes the file; `scripts/build.ts` calls the sync before the compile steps. A test compares the assembly with the committed file and holds every part at 300 lines or fewer.
- `readPart` in `status-dashboard.ts` reads a part, turns CRLF into LF, trims the end and throws on a missing part. Export it with an optional third parameter for the name in its error text; do not write a second one.
- In the workflow, a helper that spawns is a plain function that returns the promise of `agent`, and the caller awaits it (`planGateIssue`, `gateIssue`, `auditModulesFor`).
- Never edit a generated copy; edit the source and build.

## Database/API Schema Changes
None. The arguments, the outcomes and the structured-output schemas of the workflow stay as they are.

## Source Parts
The parts live in `workflows/src/campaign-chains/`. Every reader of `workflows/*.js` lists that directory without recursion and keeps names that end in `.js`, so a directory named `src` is outside of all of them: `copyWorkflows` (`trees.ts`), `claudePluginRuntimeErrors` (`claude-plugin-runtime.ts`), `waiverLintTargets` (`dispatch-waiver-lint.ts`). `bun test workflows/` runs only test files. The readers that must see the parts already do, by prefix or by a recursive walk: `GATED_DIRS` (`scripts/lib/release-gate.ts`) and `BUILD_INPUTS` (`scripts/lib/eval/record-preflight.ts`).

| # | Part | Lines of the file on the base commit | Count | Holds |
|---|---|---|---|---|
| 1 | `meta.js` | 1-34 | 34 | `meta`, the argument and outcome contract, the flag constants |
| 2 | `schemas.js` | 36-226 | 191 | every structured-output schema |
| 3 | `helpers.js` | 228-303 | 76 | reading a route, a gate and a return; `failed`, `plannerFailed`, `guarded` |
| 4 | `validate.js` | 305-333 | 29 | `membersOf`, `validate`, the early return on a bad argument |
| 5 | `context.js` | 335-355 | 21 | the arguments taken apart, the paths, the issue context |
| 6 | `route.js` | 357-403 | 47 | the router call, the route flags and the directives that planner and investigator prompts share |
| 7 | `plan.js` | 405-499 | 95 | the plan critic, the revision, `planOne`, `afterPlan`, the plan gate |
| 8 | `design.js` | 501-560 | 60 | the design prompts and `designOne` |
| 9 | `decide.js` | 562-615 | 54 | `investigated`, `decideOne`, `planAndGate` |
| 10 | `dispatch.js` | 617-770 | 154 | the gate, implement and review steps, `dispatchOne` |
| 11 | `main.js` | 772-791 | 20 | the two modes and the top-level returns |

The lines left out (35, 227, 304, 334, 356, 404, 500, 561, 616, 771) are single blank lines. The assembly is the trimmed parts joined with one blank line, plus a final newline. This was checked on the base commit with a read-only script: the result is byte-identical to the committed file. A part is a text fragment, not a module: `main.js` has a top-level `return`, and the parts share one scope. A function may use a name of a later part (`routeIssue` and `revisionPrompt` call `quarantined` of `design.js`), because every call starts from `main.js`; only a statement that runs at load time needs its names from an earlier part.

After the extraction `validate.js` has about 55 lines and `design.js` about 85.

## Build, Drift and Overlap
**Order.** `syncCampaignChains()` runs in `main` of `scripts/build.ts` right after `syncStatusDashboardTemplate()`. Both compile steps that call `copyWorkflows` (`compileClaudeNativeTarget` in `targets.ts`, `compileClaudeMarketplaceTarget` through `claude-plugin-runtime.ts`) run later, so they copy the fresh file. `copyWorkflows` stays a plain copy: `workflows-ship.test.ts` holds that the shipped file equals the committed one.

| Place | Change | Reason |
|---|---|---|
| `BUILD_OUTPUT_PATTERNS` (`build.check.ts`) | yes: add the assembled file | V-BUILD-01 reports only paths on this list. The dashboard page is on it for the same reason. |
| `GENERATED_BUILD_PATHS` (`paths.ts`) | yes: add the assembled file next to the root `SKILL.md`, as a second file outside a tree | `pickStackParent` compares file lists and never asks git. Every change to any part also changes the assembled file, so without this entry two issues on different parts always overlap and are stacked, which is the cost the issue wants gone. The rule of ADR-055 holds: the file is rebuilt from source, and a blocking check fails when it is stale. |
| `.gitattributes` | yes: `workflows/campaign-chains.js linguist-generated=true` | `gitattributes-generated.test.ts` asks it of every entry of `GENERATED_BUILD_PATHS`. The diff of a pull request then shows the parts and collapses the copy. |
| `COMMITTED_TARGET_TREES` (`paths.ts`) | no | It lists harness targets. Each entry needs a smoke spec and a row in three documents, and a test pins six. |
| `clean.ts` | no | The file is overwritten, never deleted, like the dashboard page. |
| `stack-overlap.ts`, `stack-parent.ts` | no | Both read `isGeneratedBuildPath` through `withoutRegenerated`, so they follow the list. In a consumer repository `ownsBuildOutput` is false and nothing changes. |
| `plan-touch-paths.ts`, `plan-touch-path-ssot-pairs.ts` | no | They return the paths a plan declares. A plan that edits a part still lists the assembled file, because the pull request changes it; the overlap check drops it later. |

The dashboard page is not on `GENERATED_BUILD_PATHS` today. That stays as it is: out of scope.

**A hand edit** of the assembled file is caught in three places: the test that compares the assembly with the committed file; V-BUILD-01 in `bun run verify`; and the CI step "Verify build is in sync", which fails on any change after a build. Locally the next build overwrites the edit, as in every generated tree.

**What a reader is told.** One comment line, the first after the `meta` object: the file is assembled from `workflows/src/campaign-chains/` by `bun run build`, so edit a part and never the assembled file. It stands after `meta`, so `export const meta` stays the first statement and the first line. It comes with the extraction, because the split must not change a byte. It must pass the waiver lint.

`scripts/metrics/silent-catch.ts` scans every tracked `.js` file, so it will count a `catch` of the workflow in the part and in the assembled file. It is a report with no stored baseline for this repository; no change.

## Extraction
Counting rule: 1, plus 1 for each `if`, `?:`, `case`, `catch`, loop, `&&`, `||` and `??`. A nested function is counted on its own. On the base commit this rule gives the numbers of the issue: `validate` 18, `designOne` 19, `dispatchOne` 11.

**`validate.js`**

| Function | Takes | Returns | Count |
|---|---|---|---|
| `nonEmpty` | a value | whether it is a non-empty string (today a local of `validate`) | 2 |
| `argsProblem` | the whole input | the text of the first broken rule on the input, `mode`, `campaignDir`, `pluginRoot`, `issues`, `agentPrefix`, or null | 10 |
| `issuesProblem` | the entries | the same for the issue number, `brief` and `design_approved` | 4 |
| `wellFormedMilestone` | one entry | whether its milestone has the shape (today `wellFormed`, a local) | 6 |
| `milestonesProblem` | the entries | the same for the milestone shape, a milestone named twice and an issue named twice | 4 |
| `validate` | the whole input | `argsProblem(input) \|\| issuesProblem(input.issues) \|\| milestonesProblem(input.issues)` | 3 |

The rules run in today's order and the first broken one wins. `||` stops there, so the later groups read `input.issues` only after `argsProblem` has found an array. Every text is copied unchanged and none is empty, so null still means valid. `typeof x !== 'string' || x === ''` and `!nonEmpty(x)` are the same test.

**`design.js`**

| Function | Takes | Returns | Count |
|---|---|---|---|
| `hasStatus` | `result, statuses` | whether there is a result and its status is one of these | 2 |
| `scoresProblem` | `critics` | the text for the first critic without scores, or null (its nested test counts 4) | 2 |
| `aggregateProblem` | `verdict` | the text for a missing verdict or a refused input, or null | 5 |
| `blockedVerdict` | `verdict` | the starting `design_verdict`, with status `blocked` | 3 |
| `afterPromote` | `design_verdict, promoted` | the verdict as `ready`, or with the failing checks of the promote added to its reasons | 3 |
| `designOne` | as today | as today | 6 |

`designOne` keeps the sequence: draft, critics a and b, aggregate, and promote only on `ready`. It returns at the same points. The `agent` calls stay where they are, in `designOne`, with every literal and every `await`: moving them out would not lower the count. So a chain has as many awaits as today and the calls of issues that run side by side interleave as today. The resume cache is positional, so this matters. The new functions are all plain and synchronous. `afterPromote` returns a copy instead of writing to the object; nobody else holds that object, and the order of its keys stays.

`dispatchOne` keeps its count of 11. The acceptance criteria name two functions, and the scope is held to them.

**Proof of the count.** The counter is a function of the test file, so nothing outside `bun test` can call it. The read-only script of § Execution Strategy carries its own short copy of the rule, and both must give 18, 19 and 11 on the base file. The repository has no complexity check: the rule stands only as prose in `src/references/hunt/best-practices.md`. The proof is a test that parses the assembled file with the `typescript` package, as `scripts/lib/review-types.test.ts` does, and applies the rule above to the two functions, the helpers of both tables and the functions nested in them. A second test gives the counter a snippet with a known count, so a counter that finds nothing fails. It is not a repository-wide lint: that would need a list of exceptions on its first day.

## Acceptance Criteria
- [ ] AC1: `bun run build` assembles the file from separate parts, and it stays one file the `Workflow` tool can run - test: `scripts/lib/build/campaign-chains.test.ts::the assembled parts equal the committed workflow, one script that starts with export const meta`
- [ ] AC2: `validate` and `designOne` have a cyclomatic complexity of at most 10 - test: `scripts/lib/build/campaign-chains.test.ts::validate, designOne and their helpers have a cyclomatic complexity of at most 10`
- [ ] AC3: the workflow tests pass without a change to their assertions - test: `workflows/campaign-chains.test.ts::a ready verdict adds one promote planner after the aggregate`, with every other test of that file and of `scripts/verify.campaign-chains-load.test.ts`

## Execution Strategy & Stop Conditions
- One worktree, one implementer, one pull request, three commits in this order: the pins (tests only), the split with a byte-identical assembled file, the extraction. The review reads them one by one.
- If the split changes a byte of `workflows/campaign-chains.js` or of one of its two shipped copies, then stop and correct the ranges before the extraction.
- If an existing assertion of the workflow tests has to change, then stop and report: the behaviour moved.
- If a pull request that edits `workflows/campaign-chains.js` by hand is open when this one is ready to merge, then stop and have that edit moved to a part; otherwise the next build drops it. None was open on 2026-12-28.
- Two tests read the source text. The number of `agent(` in the file must equal the number of `agentType, model, label` literals, so no new comment contains `agent(`. The lines for `ROUTER_CONFIDENCE_THRESHOLD` and the `rationale` length are matched as text; both parts move unchanged.
- Tests run in CI, not on the workstation. Locally: the build, `git diff` and small read-only scripts. The proofs are therefore:
  - *Pins hold on the base code*: the pins commit is pushed alone and first, and the pull request is opened on it as a draft, because `verify.yml` runs on pull requests only. Its green CI run is the evidence, and also the baseline of the workflow tests. The next push waits until that run has ended: a push cancels a run in progress.
  - *Nothing moved*: the split and the extraction are pushed together after it; their CI run is green with the same pins.
  - *The new tests can fail*: a read-only script, without `bun test`. It counts `validate` and `designOne` on the file of the split commit (18 and 19, over the limit). It imports `detectBuildOutputDrift` and `isGeneratedBuildPath` from a checkout of the base commit, since neither takes its list as an argument, and gives them the assembled file: no drift reported, no generated path. The output goes into the Proof section.

## Task Breakdown
- [ ] **T1 Pins (commit 1)** - add three tests to `workflows/campaign-chains.test.ts`, only by adding lines: `each refused argument names the first rule it breaks` (one row for each of the twelve texts of `validate`, and rows that break two rules) and `each design step that fails names itself` (the critic side, no verdict, a refused input with and without a detail), and the whole design verdict with the order of its keys. Today most of these texts are not asserted. - **AC**: the CI run of this commit alone is green, and `git diff --numstat` shows 0 deleted lines for the file.
- [ ] **T2 Split (commit 2)** - the eleven parts by the table; `scripts/lib/build/campaign-chains.ts` with `CAMPAIGN_CHAINS_PARTS`, `assembleCampaignChains` and `syncCampaignChains`; the export of `readPart`; the call in `scripts/build.ts`; the three lists (`BUILD_OUTPUT_PATTERNS`, `GENERATED_BUILD_PATHS`, `.gitattributes`). - **AC**: after `bun run build`, `git diff <base commit> -- workflows/campaign-chains.js .claude/workflows plugins/blackhole-claude/workflows` is empty. When the base commit has a newer version of the file than this plan, derive the ranges again at the same functions.
- [ ] **T3 Build tests (commit 2)** - in `scripts/lib/build/campaign-chains.test.ts`: the test of AC1; a missing part is an error that names it; every file of the parts directory is on the list, so that a new part cannot be left out in silence; every part has at most 300 lines; `copyWorkflows` and `waiverLintTargets` see the assembled file and no part. In `verify.build.test.ts`: a changed assembled file is drift, a changed part is not. In `stack-overlap.test.ts`: the assembled file is a generated path, a part is not. - **AC**: the tests pass in CI, and the read-only script shows that the drift test and the generated-path test fail without the new list entries.
- [ ] **T4 Extraction (commit 3)** - the functions of the two tables, the comment line in `meta.js`, the two complexity tests, then the build. - **AC**: AC2 and AC3; the read-only script counts 18 and 19 on the file of commit 2.
- [ ] **T5 Pages (commit 3)** - the four sentences of § Documentation Impact. - **AC**: a second `bun run build` changes no file, and CI is green on the head.

## Sprint Contract
Done when the three commits are in one pull request, the split with an unchanged assembled file; the three acceptance criteria hold in CI; no existing assertion changed; and an independent review found no open blocker.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `plan_over_budget` | ADVISORY: plan exceeds max_files and max_domains |

## Plan Critic Results

- Audit 1: completed, 3 findings
- Audit 2: completed, 2 findings

| Audit | Lens | Severity | Section | Finding | Evidence | Disposition |
|---|---|---|---|---|---|---|
| 1 | implementation-readiness | major | Task Breakdown T1, T3, T4; Execution Strategy & Stop Conditions | The implementer cannot produce the baseline, the pass-on-base proof or the three red results under these instructions, and has to choose between running tests locally, pushing extra intermediate heads or skipping the proof. Say how each is shown, for example a named push sequence whose CI runs give the red and green results, or one named spec run locally. T1 also does not say which of the two commits its pins belong to. | T1: 'record the state of the workflow tests on the base commit' and 'both pass on the base code'; T3: 'the drift test and the generated-path test fail without the new list entries'; T4: 'the test of AC2 fails on the code of commit 1'. Execution Strategy: 'Tests run in CI, not on the workstation. Locally: the build and `git diff`.' The plan has two commits, and CI proves only the pushed head. | resolved: the plan was revised for it, and audit 2 read the new version |
| 1 | comprehension | nit | Source Parts | Earlier parts also use names of later ones. This works because the calls happen only from the main part, but `quarantined` is a shared helper that sits in the design part. Either move it to `helpers.js` in commit 2 or correct the sentence, so that an editor of `design.js` knows other parts depend on it. | 'later parts use names of earlier ones'. `quarantined` falls in the `design.js` range (lines 501-560 of workflows/campaign-chains.js), but `routeIssue` (`route.js`) and `revisionPrompt` (`plan.js`) call it. | not-worth: nit: never holds a plan |
| 1 | reuse | nit | Extraction, design.js | These four single-use spawn wrappers hold no decision, so extracting them does not lower the complexity of `designOne`. Extracting only `hasStatus`, `scoresProblem`, `aggregateProblem`, `blockedVerdict` and `afterPromote` meets AC2 with less change and leaves the four `agent` calls where they are. | The table extracts `draftDesign`, `scoreDesign`, `aggregateScores` and `promoteDesign`, each with a count of 1, and puts `designOne` at 6 against the limit of 10. | not-worth: nit: never holds a plan |
| 2 | implementation-readiness | nit | Documentation Impact; Build, Drift and Overlap (GENERATED_BUILD_PATHS row) | After the change, two pull requests on different parts no longer stack, so a conflict in the assembled file can surface at merge time. The generic sentence in item 1 covers a rebuilt file, but the enumeration does not name this one, and a resolver could read it as semantic and block. Add one clause to that page and add it to Touch-Paths: resolve the parts first, then rebuild the assembled file. | The plan says 'Three pages say something that stops being complete' and exempts workflows/campaign-chains.js from stacking. src/references/merge-conflict-protocol.md:43-45 names the rebuild class for this repo as COMMITTED_TARGET_TREES ('.cursor/, .claude/, skills/, .agents/build/, plugins/'), and :200-203 makes item 1 the only rule for generated trees. The assembled file is in neither list. | not-worth: nit: never holds a plan |
| 2 | implementation-readiness | nit | Execution Strategy & Stop Conditions, proofs; Extraction, Proof of the count | Three small points are left open. A counter local to a test file cannot be called by a script outside bun test, so say where it lives or let the script reimplement it. The drift filter cannot be given the old list, so the script must load the base module or compare the list itself. The pins run exists only once the pull request is open, and it must finish before the second push or it is cancelled. | 'a read-only script calls the functions the tests call, without `bun test`' and asks 'the drift filter and `isGeneratedBuildPath` with the lists of the base commit'. detectBuildOutputDrift (scripts/checks/build.check.ts:24) takes only the porcelain text and reads BUILD_OUTPUT_PATTERNS itself. The plan does not say where the complexity counter lives. 'the pins commit is pushed alone and first; its green CI run is the evidence', while .github/workflows/verify.yml runs only on pull_request and pushes to main/master, with cancel-in-progress: true. | not-worth: nit: never holds a plan |
