---
type: plan
summary: "Plan for the canonical rolling-wave workflow workflows/campaign-chains.js: branching, waves by dependencies, memory floor, fail-closed gate, build ship step and Pattern C wiring (slice S4 of #1688)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1707"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1707

## Objective

Slice S4 of #1688 (design settled in `.blackhole/plans/issue-1688.md`, owner-approved 2026-11-30): ship the canonical rolling-wave workflow `workflows/campaign-chains.js` so that the path every campaign run takes is also the path that cannot dispatch past a refusal. It branches each issue as the issue text lists, cuts waves by dependencies only with no concurrency cap, honours the host memory floor, treats any gate result that is not an integer `0` as park or stage, and is wired into Pattern C and the orchestrator agent.

Dependencies verified on `origin/main` (`ccdc2015151f`): #1704 as `9efd7cce7` (dispatch verdict, `scripts/lib/concept-approval.ts`), #1705 as `6b1a00f84` (implementer refusal, `scripts/lib/worker-json/dispatch-reverify.test.ts`), #1706 as `479a92426`, PR #1894 (`scripts/record-route.ts`, claim fallback). S5.1 (`scripts/lib/dispatch-waiver-lint.ts`, `48e52277b`, PR #1893) is also already merged, so S4.4 consumes the real lint rather than a planned one.

Pareto: Gain 7, Effort 6, Priority 7 x (11 - 6) = 35, at or above the filing floor of 30.

One PR: S4.1 cannot be verified before the workflow file exists and S4.5 is pointer-sized, so there is no clean cut. No split (see Execution Strategy for the one condition that would split S4.1 out).

## Reformulation

- **Understood**: the workflow is a dispatch driver whose deterministic branching is the first of three independent refusals (S2's implementer refusal and triage re-verify are the other two). It is not, by itself, a mechanical guarantee: the gate exit code reaches it through an agent's structured report, so S4.4 proves deterministic fail-closed branching, not that an agent reported honestly.
- **Assumed 1 (state writes)**: `queue.json` and `findings-ledger.json` have one writer, the orchestrator (`blackhole-state.md` § Single-writer invariant), and `installStateFile` has no lock, so parallel chains must not each run `record-route.ts`. The workflow therefore has two modes and hands back between them. `decide` (route, investigate, plan) returns each issue's route JSON. The orchestrator then records routes itself, serially, with `record-route.ts`. `dispatch` (gate, claim, implement, review) runs per issue on recorded routes. The gate and the claim are read-only on campaign state (the claim writes a forge label only).
- **Assumed 2 (no cap)**: the owner's constraint (no concurrency cap, memory floor only) wins over `claude-code-native.md`'s "at most the smallest of their counts" sentence for workflow fan-out. The workflow honours only the `defer` verdict of `resource-gate.ts` (memory below the defer floor, load, D-state); `degrade` batch sizes and `pace-gate.ts` counts are not applied to it. The usage stop (`phase-stop.md` § Usage stop) stays with the orchestrator. S4.5 edits that sentence.
- **If wrong**: a different Assumed 1 changes only the mode split in S4.2 and the S4.5 wording; a different Assumed 2 adds one agent step that runs `pace-gate.ts` and caps the pipeline input. Neither changes the refusal rules.
- **[RESOLVED 2026-12-03 (autonomy full): copy step, BUILD_INPUT_ONLY_DIRS unchanged. Original question: the brief says S4.1 adds `workflows/` to `BUILD_INPUT_ONLY_DIRS`. That registry holds `src/`-relative `.md` directories consumed only through a `{{INCLUDE:<dir>/*}}` marker and never mirrored into a compiled tree; `scripts/verify.build-input-dirs.test.ts:147` pins it to its two current entries, and `buildInputModuleDirs()` (`scripts/lib/check-common.ts:55`) would turn a new entry into `src/workflows` and feed it to three `.md` sweeps. This plan instead adds a copy step (the pattern `finalizeClaudePluginBundle` uses for runtime scripts) and leaves V-INCLUDE-01/02 untouched; their AC stays satisfied by non-change. Say so if the registry entry is wanted anyway.]**
- **[RESOLVED 2026-12-03 (autonomy full): ship to .claude/ and plugins/blackhole-claude/ only, since the Workflow tool is Claude-only; serial record-route between decide and dispatch confirmed. Original question: ship scope. The issue AC says "each tree `targets.ts` lists". The `Workflow` tool is the C1 mapping on Claude Code only (`claude-code-native.md` per-harness appendix); every other harness documents a different C1. Proposed: ship `workflows/*.js` to the two Claude trees (`.claude/` native and `plugins/blackhole-claude/` marketplace bundle), declared once; the other trees get nothing.]**

## Touch-Paths

Slice S4 as declared in #1688, plus the paths this plan widens because the build mechanism needs them (reason on each):

- `workflows/campaign-chains.js` (new)
- `workflows/campaign-chains.test.ts` (new)
- `scripts/lib/build/targets.ts` (call the copy helper from the claude-native compile)
- `scripts/lib/build/trees.ts` (widened: home of the one copy helper, beside `copySensitiveFilePatterns`)
- `scripts/lib/build/paths.ts` (widened: add `.claude/workflows` to `CLAUDE_NATIVE_GENERATED_DIRS` so clean and `isGeneratedBuildPath` cover it)
- `scripts/lib/build/claude-plugin-runtime.ts` (widened: ship into the marketplace bundle; `claudePluginRuntimeErrors` reports a missing workflow)
- `scripts/lib/build/claude-plugin-runtime.test.ts` (widened: the error case)
- `scripts/lib/build/workflows-ship.test.ts` (new, widened: helper behaviour and the fact that no `.test.ts` ships)
- `documentation/architecture.md` (widened: § Committed target trees gains one sentence on the ship step; `docs_impact` is true)
- `src/references/multitask-mode.md`
- `src/references/claude-code-native.md`
- `src/agents/orchestrator.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts` for every `src/**` source above. Not touched: `scripts/lib/build/facts.ts` (`BUILD_INPUT_ONLY_DIRS` stays as is), `scripts/checks/build-input-dirs.check.ts`, `scripts/verify.build-input-dirs.test.ts`, `scripts/lib/campaign-status/queue.ts` and `scripts/lib/resource-gate.ts` (reused, not edited).

## Documentation Impact

- `src/references/multitask-mode.md` and `src/references/claude-code-native.md`: Pattern C points at the shipped workflow (`campaign-chains`), states the two modes and the orchestrator's serial record step between them, and replaces the "at most the smallest of their counts" fan-out sentence for the workflow path.
- `src/agents/orchestrator.md`: one pointer to the shipped workflow, no restated procedure.
- `documentation/architecture.md`: § Committed target trees, one sentence (search-before-write considered: the section exists, so it is updated in place, no new doc).
- No ADR: S1 carries the one ADR for #1688; this slice records no new decision beyond Assumed 1 and 2, which live in the S4.5 prose.

## Critical Files

- `scripts/lib/build/targets.ts`
- `scripts/lib/build/paths.ts`
- `scripts/lib/build/claude-plugin-runtime.ts`
- `scripts/lib/build/trees.ts`
- `src/agents/orchestrator.md`

## Codebase Conventions

- **Workflow runtime** (Claude Code `Workflow` tool): plain JavaScript, no imports, no filesystem or Node API, a literal `export const meta = {...}` first, hooks `agent()`, `pipeline()`, `parallel()`, `log()`, `phase()`, `args`. `Date.now()` and `Math.random()` throw. Every `agent()` call pins `agentType` and `model` (`claude-code-native.md` C1 row, `model-routing.md` § Workflow-tool enforcement). Anything that needs the filesystem is an `agent()` that runs a script and returns schema-checked JSON.
- **Testing a script that cannot export**: `workflows/campaign-chains.test.ts` reads the file text, strips `export` from `meta`, builds an `AsyncFunction` with the hooks as parameters and calls it with stubbed `agent`, `pipeline`, `parallel`, `log`, `phase` and `args`, then asserts the stubbed calls and the returned JSON. No extra export and no import guard, so the shipped file is exactly the tested file. Pure helpers inside the script are tested through that observable behaviour.
- **Reuse, never reimplement (V-INT-02)**: waves come from `computeWaves` (`scripts/lib/campaign-status/queue.ts:126`) and the memory floor from `resource-gate.ts` (`DEFAULT_RESOURCE_GATE.deferBelowMemMb`, `evaluateResourceGate`). The sandboxed script cannot import them, so it consumes their output through `args` and a resource agent, and the test file imports both real functions to build its fixtures and to prove the stubbed verdict matches the real gate.
- **Waiver lint**: `lintWaiverText` (`scripts/lib/dispatch-waiver-lint.ts`, merged on `origin/main`; the on-disk checkout predates it) flags a sentence that names `route-artifacts`, `V-AUTO-03`, `dispatch gate` or `concept approval refusal` together with continue, proceed, ignore, skip, override, bypass or waive and contains no negation word. Sentences end at a period, question mark or exclamation mark followed by whitespace, or at a blank line, so comment lines and code lines in one blank-line-delimited block are one sentence, and a JS `continue;` statement counts as the verb. `non-zero` is not a negation (`\bno\b` does not match inside it). Keep refusal wording in separate blocks, use `park`, `stage` and `stop`, and let the lint test, not a guess, say it is clean.
- **Gate shape**: `bun run scripts/route-artifacts.ts --issue <N> --campaign-dir <abs repo-root>/.blackhole --phase dispatch`, exit 0 pass, 1 refusal, 2 usage (`orchestrator-dispatch.md` § Dispatch route-artifact gate, merged on `origin/main`). The four-step order is record, gate, claim, spawn; claim only after the gate exits 0.
- **Invocation**: `bun run scripts/<name>.ts`, never a package alias (V-INVOKE-01); a consumer caller pins `--cwd <plugin root>` (V-CWDPIN-01); prompts that tell an agent to run a script cite it by source path.
- **Build**: `src/**` edits need `bun run build`, then a second run with no diff; never hand-edit generated trees. Compiled tree validators are independent of the code they check (`claudePluginRuntimeErrors` lists the source directory, not the copy step's own list).
- **Tests**: scoped `bun test <file>` through `with-test-lock`, one at a time, after the memory and load gates; never the full suite; CI on the pushed head is the verification of record. A bare `bun test` picks up `workflows/*.test.ts`.
- **Facts counters**: never set to a literal from this plan; this slice edits none.
- **Comments**: one canonical rationale per concept, no issue numbers in source comments (V-DOC-05/06).

## Database/API Schema Changes

No database. Contract baselines for `workflows/campaign-chains.js` (V-API-01), all new:

1. `args`: `{mode: "decide" | "dispatch", campaignDir: <abs .blackhole>, pluginRoot: <abs>, issues: [{issue: <N>, route: <route object> | null, depends_on?: [<N>]}]}`. `issues` is one wave as `computeWaves` cut it; the workflow never re-sorts it and never slices it. An unknown `mode` or a missing field returns `{error: <reason>}` and spawns nothing.
2. Return: `{mode, outcomes: [{issue, outcome, route?, gate_exit?, pr_number?}], waiting?: {reason}}`. `outcome` is one of `park | investigate | design-concept | implement`.
3. Agent steps and their schema-checked returns: `decide` runs the router for an issue with `route: null`, then investigator, then planner; `dispatch` runs one resource agent (runs `scripts/resource-gate.ts`, returns `{verdict, reasons}`), then per issue a gate agent (returns `{exit}`), a claim agent, implementer, reviewer. Each `agent()` call carries `agentType` and `model`.
4. Branching rule, in order: no route, `needs_clarification` or `needs_split` is `park`; any of `needs_research`, `needs_investigation`, `needs_analysis` is `investigate` (investigator, then planner, then the same chain again); `needs_design` or `needs_brainstorm` is `design-concept` (write a design artifact, park a concept decision) unless the gate exits `0`; otherwise `implement`.
5. Gate rule: `implement` is reachable only when the gate agent's return is an object whose `exit` is an integer equal to `0`. A `null` return, a missing or non-integer `exit`, or any other value is a refusal.
6. Memory rule: a `defer` verdict, or a `null` resource return, ends the invocation with `waiting` set and no spawn; `go`, `degrade` and `unavailable` do not wait (`unavailable` mirrors the gate's documented fail-open).
7. The workflow writes no campaign state and no file; the only forge write is the claim label.

## Dependency Blast-Radius

Interface changed: `CLAUDE_NATIVE_GENERATED_DIRS` (`scripts/lib/build/paths.ts:77`, one entry added). `claudePluginRuntimeErrors` gains one error kind.

| Consumer | Classification | Note | verification |
|---|---|---|---|
| `scripts/checks/hooks.check.ts:4,24` | TRANSPARENT | maps the list to tree paths | executed at implement: `bun test scripts/verify.hooks.test.ts`, result quoted |
| `scripts/lib/build/clean.ts:14,94` | DEPRECATION | now also cleans `.claude/workflows` before each build | executed at implement: `bun run build` twice, second run no diff |
| `scripts/lib/build/paths.ts:87-91` (`GENERATED_BUILD_PATHS`) | TRANSPARENT | derived from the same list | reasoned: the one derivation, covered by `scripts/lib/stack-overlap.test.ts:628` |
| `scripts/lib/stack-overlap.test.ts:5,628` | TRANSPARENT | loops the list | executed at implement: `bun test scripts/lib/stack-overlap.test.ts` |
| `scripts/checks/claude-dist.check.ts:8,26` (`claudePluginRuntimeErrors`) | TRANSPARENT | one new error line only when a workflow is missing | executed at implement: `bun test scripts/lib/build/claude-plugin-runtime.test.ts` |

The plan-time baseline run is deferred to implement: no test was run while planning.

## Execution Strategy & Stop Conditions

- If `bun test scripts/lib/dispatch-waiver-lint.test.ts` does not pass on the base before S4.0 closes, then stop and return blocked naming it: S4.4 depends on that lint and the checkout under the implementer must be at or past `ccdc2015151f`.
- If the S4.1 red tests do not fail on the base for their stated reason, then stop and re-read `trees.ts` and `claude-plugin-runtime.ts` before writing production code.
- If the owner answers the first marker with "add it to `BUILD_INPUT_ONLY_DIRS`", then stop S4.1, revert any copy-step edit, and amend S4.1 only: the entry needs `buildInputModuleDirs()` to ignore a non-`src` directory and `scripts/verify.build-input-dirs.test.ts:147` updated, which is a new Touch-Path.
- If S4.1 turns out to need a new registry or a new check module (more than the helper, one path entry and one validator line), then stop and split S4.1 into its own child before S4.2 starts.
- If S4.4's gate-exit-1 test still passes after the non-zero branch is removed from the workflow, then revert the test and rewrite it (V-UNFALSIFIABLE-01); the same applies to the null-return and the memory-defer tests.
- If `lintWaiverText` over the workflow source returns a finding that rewording cannot remove without dropping the refusal branch, then stop and file a lint-false-positive issue instead of editing `scripts/lib/dispatch-waiver-lint.ts` (it is another slice's path).
- If S4.5 cannot state the serial record step without making a V-WRITE-01 marker in `scripts/checks/single-writer.check.ts` stop matching, then stop and file a follow-up child for that check; do not widen this slice into the check.
- If `bun run build` leaves a diff on its second run, then halt and fix the source, never a generated tree.
- Host protection: if `MemAvailable` is below 2500 MB or the 1-minute load per core is above 2.0 before a test or build run, then wait 60 s and re-check; if it is still below the floor after 30 minutes, return blocked naming the floor.

## Task Breakdown

- [ ] **S4.0 Baseline**: scoped baseline for the files this slice touches. — **AC**: `bun test scripts/lib/build/claude-plugin-runtime.test.ts scripts/lib/dispatch-waiver-lint.test.ts` pass and fail counts quoted before any edit, run through `with-test-lock` after the memory and load gates.
- [ ] **S4.1 Ship `workflows/` to the Claude trees** (not as a `BUILD_INPUT_ONLY_DIRS` entry, see the first marker): red tests in `scripts/lib/build/workflows-ship.test.ts` and `claude-plugin-runtime.test.ts` first, then one copy helper in `trees.ts` called from the claude-native compile in `targets.ts` and from `finalizeClaudePluginBundle`, `.claude/workflows` added to `CLAUDE_NATIVE_GENERATED_DIRS`, and `claudePluginRuntimeErrors` listing the source `workflows/*.js` against the bundle. — **AC**: after `bun run build`, `workflows/campaign-chains.js` exists in `.claude/workflows/` and `plugins/blackhole-claude/workflows/` and no `.test.ts` ships; a second build leaves no diff; `bun run verify` output shows V-INCLUDE-01, V-INCLUDE-02 and V-TREE-01 ok with `BUILD_INPUT_ONLY_DIRS` byte-identical to base; deleting the helper call turns the missing-workflow test red.
- [ ] **S4.2 Per-issue branching as the issue lists it**: the branching rule of the contract above, in the two modes, with `agentType` and `model` on every call. — **AC**: `workflows/campaign-chains.test.ts` drives the script with stubs over nine route fixtures (no route, `needs_clarification`, `needs_split`, `needs_research`, `needs_investigation`, `needs_analysis`, `needs_design`, `needs_brainstorm`, plain) and asserts the exact outcome enum for each, plus a combination fixture (`needs_research` with `needs_design` yields `investigate` first); no fixture with a design flag and a gate exit other than `0` reaches an implementer call; every stubbed `agent()` call carries a non-empty `agentType` and `model`; the `decide` mode makes no gate, claim or implementer call and the returned `route` is present for the orchestrator to record.
- [ ] **S4.3 Waves cut by dependencies only, no cap, memory floor honoured**: the wave is `computeWaves` output passed in `args`, never re-sorted; the resource agent gates spawning. — **AC**: tests: `computeWaves` over a 30-independent-issue fixture returns one wave of 30, and over a DAG fixture returns waves by `depends_on`; the script handed that 30-issue wave makes one `pipeline` call with 30 items and slices nothing (this is wave cutting, not the runtime's own agent concurrency cap, which is outside the script); a resource stub returning `defer` yields `waiting` set and zero implementer, claim or gate calls; the stubbed `defer` input equals `evaluateResourceGate` run on a real `HostSample` with `memAvailableMb: 2499` and `DEFAULT_RESOURCE_GATE`, and a `memAvailableMb` at the floor does not defer; a `null` resource return waits.
- [ ] **S4.4 The workflow cannot waive**: any gate result other than an integer `0` is park or stage, and the workflow text passes the S5 lint. — **AC**: a test feeds gate `{exit: 1}` and asserts no implementer call and outcome `park` (or `design-concept` for a design flag); further tests feed `null`, `{}`, `{exit: "0"}`, `{exit: 0.5}` and `{exit: 2}` and assert the same; removing the non-zero branch turns the `{exit: 1}` test red (shown once in the PR body); `lintWaiverText` over the workflow source returns `[]`, asserted in the test file, with `scripts/lib/dispatch-waiver-lint.test.ts`'s "repo workflows yield zero findings" case also green.
- [ ] **S4.5 Wire it in**: Pattern C and the orchestrator agent point at the shipped workflow instead of describing a hand-written one, and the serial record step and the no-cap sentence are stated. — **AC**: `grep -n "campaign-chains" src/references/multitask-mode.md src/references/claude-code-native.md src/agents/orchestrator.md` hits in each file; `grep -n "record-route.ts" src/references/claude-code-native.md` shows the orchestrator-run serial step between the two modes; the "smallest of their counts" sentence in `src/references/claude-code-native.md` (scope: that file only, § Two-tier gate topology item 3) is rewritten to exempt the workflow path, no other exemption; `documentation/architecture.md` § Committed target trees names the ship step; `bun run build` second run leaves no diff.
- [ ] **S4.6 Verify**: scoped tests, the build twice, and CI on the pushed head. — **AC**: scoped test output and the two build runs quoted in the PR body `## Proof`; the CI job names and statuses on the pushed head quoted; no fact counter edited.

## Sprint Contract

The per-task AC above is the contract. The slice is done when its AC rows are met, its scoped tests are green through `with-test-lock`, the second build leaves no diff, and CI on the pushed head is green and quoted. S4.4's red-without-the-branch demonstration is the acceptance test that the workflow cannot waive a gate.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |
