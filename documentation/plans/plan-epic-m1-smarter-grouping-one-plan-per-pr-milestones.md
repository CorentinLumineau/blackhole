---
type: plan
summary: "Plan for issue 1679 milestone M1: scenario harness over a PATH-shimmed fake forge with a golden of today's singleton dispatch, wave_scheduling.pr_sizing config with an inert effective-mode resolver and doctor check, queue field registration, docs-contract skeleton"
status: archived
outcome: implemented
review_trigger: "on issue-close #1679"
created: 2026-11-29
last_updated: 2026-11-29
---

# Plan - Issue #1679, milestone M1: regression net and config, no behaviour change

Design: `.blackhole/plans/issue-1679-design.md` (concept approved by the owner 2026-11-29, M1-M6).
This plan covers **M1 only**, one PR. Pareto for this milestone: Gain 7, Effort 6, Priority
7 x (11 - 6) = 35 (>= 30). Rollback for the whole epic stays `wave_scheduling.pr_sizing.mode: issue`;
M1 changes no dispatch behaviour, so there is nothing to roll back here.

## Objective

Land the safety net that every later milestone (M2 to M6) is judged against, plus the config and
state vocabulary they will use, without changing what the campaign does:

1. A deterministic scenario harness (ADR-053 slice S1 pulled forward): a PATH-shimmed `gh` over a
   stateful fake forge, a normalising golden runner, and two scenarios, one of which is a golden
   for **today's singleton dispatch** (two issues of one epic get two chains and two PRs).
2. `wave_scheduling.pr_sizing` config: a typed reader with defaults, an effective-mode resolver that
   returns `issue` in this release, the doctor check that prints why, and the config-template rows.
3. The four queue fields the later milestones write (`group_id`, `group_lead`, `group_members`,
   `milestone_plan_id`) registered in `queue-dag.md` and on `QueueIssue`, pinned as accepted by the
   state-write guard.
4. A docs-contract test skeleton and expected-fail placeholders for the scenarios that M3 to M5
   turn green.

**Exit criteria (from the design, section 4):** `bun run verify` and `bun run test` green on CI within
`verify.yml`'s current 20-minute budget; `bun run build` twice leaves no diff; with
`wave_scheduling.pr_sizing` absent or present, `scripts/pareto-order.ts` and the singleton scenario
produce byte-identical output.

## Touch-Paths

New (harness):
- `e2e/bin/gh` (executable PATH shim; `tea`/`glab` shims are not created, see Deviations)
- `e2e/scenarios/ingest-new-issue/**` (`scenario.json`, `seed/`, `golden/`)
- `e2e/scenarios/singleton-dispatch/**` (`scenario.json`, `seed/`, `golden/`)
- `e2e/forge-recordings/**` (scrubbed real `gh api` rows used by the contract test)
- `scripts/e2e.ts` (CLI: `bun run e2e [--update <id>] [<id>...]`)
- `scripts/e2e-forge.ts` (the Bun program the shim execs; one file, no dependencies)
- `scripts/lib/e2e/fake-forge.ts`, `scripts/lib/e2e/normalize.ts`, `scripts/lib/e2e/golden.ts`,
  `scripts/lib/e2e/runner.ts` and one co-located `*.test.ts` per file
- `scripts/e2e.test.ts` (runs every committed scenario against its goldens, plus the placeholders)
- `documentation/runbooks/e2e-suite.md` (new; search-before-write done: `documentation/runbooks/`
  holds only `cloud-agent-plugins.md`, `release-cadence.md`, `shadcn-skill.md`, none covers e2e)

New (config and state):
- `scripts/lib/pr-sizing.ts` and `scripts/lib/pr-sizing.test.ts`
- `scripts/pr-sizing-docs-contract.test.ts`

Edited:
- `scripts/doctor.ts`, `scripts/doctor.test.ts` (`D-PRSIZING-01`)
- `scripts/lib/campaign-status/types.ts` (`QueueIssue`: four optional fields only; `Route` is not touched)
- `scripts/lib/state-write-guard.test.ts` (one test pinning the four fields as accepted)
- `src/references/config-template.md` (JSON example block, field rows)
- `src/references/queue-dag.md` (Field rules rows; one sentence under Step 5)
- `scripts/lib/campaign-status/launch-config-rows.ts` and `scripts/lib/campaign-status/launch-config-rows.test.ts`
  only if `bun run verify` (status-coverage check) demands a `pr_sizing` claim; otherwise untouched
- `package.json` (`"e2e": "bun run scripts/e2e.ts"` script only; no dependency added)
- `ARCHITECTURE.md` only if it already lists test tiers (grep showed no `e2e`/`tier` match, so expected untouched)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerate with `bun run build`; never hand-edited)

Not touched, on purpose: `.github/workflows/**` (`verify.yml` already runs `bun run test`, which
discovers the new `scripts/**/*.test.ts` files, so no workflow edit is needed),
`scripts/lib/forge-adapter/**` (the shim intercepts by PATH; zero production change),
`scripts/lib/worker-json/validators/router.ts`, `src/agents/router.md`, `src/references/issue-splitting.md`.
No `contributor-contract.json` exists in this repo, so no owner-gated path is touched.

## Documentation Impact

- `src/references/config-template.md`: the one place config keys are registered (`V-CONFIG-02`).
- `src/references/queue-dag.md`: Field rules table (four rows) and a one-sentence Step 5 note.
- New runbook `documentation/runbooks/e2e-suite.md`: how to run `bun run e2e`, add a scenario, read
  a golden diff and update goldens with `--update <id>`. The runbook is required because the new
  e2e runner scripts are an ops surface (`artifact-contract.md`, `scripts/lib/ops-touch-paths.ts`).
  Its `documentation/INDEX.md` row is regenerated at carry time from its own `summary:` frontmatter.
- `documentation/decisions/ADR-053-behaviour-e2e-suite.md` is not edited. The runbook states the two
  M1 narrowings of ADR-053 S1 (gh-only shim, two scenarios) so the ADR's later slices still apply.
- Staged durable plan body: `.blackhole/staged/1679/` (see the plan route artifact; carried by the implementer).

## Critical Files

Pre-existing files whose change would alter campaign behaviour; read before editing, and a diff on
any of them beyond what is stated is a stop condition:
- `scripts/pareto-order.ts`
- `scripts/lib/pareto-order.ts`
- `scripts/forge-sync.ts`
- `scripts/lib/forge-adapter/cli.ts`
- `scripts/lib/state-write-guard.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/checks/route-shape.check.ts`

## Codebase Conventions

- Bun + TypeScript, ES modules with `.ts` import suffixes, co-located `*.test.ts` (`bun:test`); new
  script files need a paired test (`scripts/checks/new-file-test-pairing.check.ts`).
- Flags are parsed with `scripts/lib/argv-flags.ts` (`parseFlags`, `unknownFlagKeys`), JSON is read
  with `readJsonFile` (`scripts/lib/fs.ts`), temp dirs come from `withTempDir` / `makeTempDir`, temp
  git repos from `withTempGitRepo` (`scripts/lib/test-fixtures.ts`). Do not hand-roll any of them (`V-INT-02`).
- The fake forge is a **stateful** sibling of the read-only `scripts/lib/campaign-status/forge-fake.ts`
  (in-process, status page). It reuses its `prRow` helper shape and does not replace it (ADR-053
  Refactoring Impact: `forge-fake.ts` stays for unit tests).
- The GitHub adapter makes only REST calls through `gh api -X <METHOD> <endpoint> [--input -]`
  (`scripts/lib/forge-adapter/cli.ts` `runGhApi`, ADR-048). The shim therefore answers REST argv, not
  `gh issue list`. Response rows must carry the fields `mapRestIssue` / `mapRestPr` read
  (`scripts/lib/forge-adapter/github-rest.ts:9-31`, `92-125`). `listPaged` stops on a short page
  (`PAGE_SIZE`), so the shim must honour `per_page` and `page`.
- Orchestrator-written state is `.blackhole/queue.json`, installed only through
  `scripts/lib/state-write-guard.ts` (`installStateFile`). `forge-sync.ts` already does this; the
  runner never writes `queue.json` itself, it runs the script.
- A config key is registered only by a row in `src/references/config-template.md` (per-leaf rows, or
  a parent row ending `(sub-keys: a, b, c)`), checked by `scripts/checks/config-registration.check.ts`.
  `flattenConfigKeys` flattens every nested object, so `weights` and `size_loc` leaves each need
  registration.
- Route object keys are frozen by `scripts/checks/route-shape.check.ts` (`V-SHAPE-01`): a key on the
  `Route` type that `validateRoute` does not `requireField` is drift. Hence no route fields in M1.
- Prose is edited in `src/`, never in the generated trees; run `bun run build` and commit its output.
  A plan citing generated trees names them by the single phrase above, not by hand enumeration.
- Comments carry invariants only, no issue numbers in source (`V-DOC-06`); a regression test may
  carry its issue number in the test name.
- Never bump a `facts.ts` literal as a number pair frozen at plan time (issue #769). M1 adds no
  V-code row and no check module, so no fact is expected to change; if `bun run verify` says one did,
  re-derive it at implement time.

## Database/API Schema Changes

No database. File and interface baselines (`V-API-01`), all additive and optional:

**Config** (`.blackhole/config.json`, `wave_scheduling.pr_sizing`, absent block means `issue`):

```json
"wave_scheduling": {
  "pr_sizing": {
    "mode": "milestone",
    "consumer_gate_ready": false,
    "max_loc": 600, "max_files": 12, "max_issues": 5, "max_criteria": 12, "max_domains": 3,
    "join_threshold": 40, "mean_threshold": 25,
    "weights": { "milestone_plan": 60, "root_cause": 50, "epic": 40, "touch_paths": 30,
                 "forge_milestone": 25, "depends_on": 20, "area_label": 10, "task_type": 5 },
    "size_loc": { "xs": 30, "s": 80, "m": 200, "l": 400, "xl": 800 },
    "ac_tag_pattern": null,
    "gate_tiers": null
  }
}
```

Resolution rules the reader implements (and the template row text states):
- Block absent: declared mode `issue`. Block present, `mode` omitted: declared mode `milestone`.
- Effective mode is `milestone` only when **all** hold: the declared mode is `milestone`,
  `PR_SIZING_ENGINE_ACTIVE` is `true` (a constant in `pr-sizing.ts`, `false` in M1, flipped in M4),
  `consumer_gate_ready` is `true`, and `ac_tag_pattern` is a string that compiles as a `RegExp`.
  Otherwise effective mode is `issue` and `reasons[]` names each unmet condition.
- Wrong types throw an `Error` naming the full key path (for example
  `wave_scheduling.pr_sizing.max_loc: expected a positive integer, got "600"`); an unknown key under
  `pr_sizing`, `weights` or `size_loc` throws too. `gate_tiers` and `ac_tag_pattern` accept `null`.

**Queue** (`queue-dag.md` Field rules, per-issue, all optional, absent by default, never written in M1):
`group_id` (string), `group_lead` (number), `group_members` (number[]), `milestone_plan_id` (string).
`QueueIssue` gains the four optional properties. `state-write-guard.ts` validates only entity key,
`status`, `phase` and issue-number keys (`queueKeyError`, `queueEnumError`); it does not reject unknown
fields. The design's claim that the guard "refuses unregistered fields" is therefore inaccurate. M1
registers the fields in the doc and the type, and pins by test that an entry carrying them installs.

**Route** (`revert_units`, `shared_root_cause`): **not registered in M1.** [NEEDS CLARIFICATION: the
design lists route fields under M1, but `route-shape.check.ts` leg 1 reports any `Route` key that
`validateRoute` does not require as drift, and requiring them would make every stored `route` fail
validation. Proposed choice: register `shared_root_cause` with the router change in M2 and
`revert_units` with the router change in M5, each together with the `validateRoute`, `Route` type,
exhaustive-example and `router.md` edits. Owner veto: say so here and M1 adds an `optional:` header
convention to the route-shape check instead (extra, separate revert unit).]

**New file schemas** (test infrastructure only): `scenario.json`
(`{ id, forge: "github", repo, steps[], assert? }`, steps `{run, args?}` or `{forge_event, ...}`),
`seed/forge.json` (fake forge state), `golden/{queue.json, forge-writes.jsonl, trace.json}` (normalised).

## Dependency Blast-Radius

| Consumer | Classification | Verification |
|---|---|---|
| `scripts/checks/config-registration.check.ts` (reads config-template rows) | TRANSPARENT | reasoned: additive rows; the new `pr-sizing.test.ts` registration test and `bun run verify` cover it |
| `scripts/lib/campaign-status/launch-config-rows.ts` / `status-coverage.check.ts` (config block claims) | TRANSPARENT unless the check demands a claim | reasoned: nested `wave_scheduling` sub-block, "a sub-block may use no row"; confirmed by `bun run verify` at implement time |
| `scripts/lib/state-write-guard.ts` (reads queue entries) | TRANSPARENT | reasoned: validates status/phase/keys only; Task 6 test pins it |
| `scripts/lib/campaign-status/types.ts` `QueueIssue` importers (`pareto-order.ts`, `forge-sync.ts`, status page) | TRANSPARENT | reasoned: four optional properties, no reader yet |
| `scripts/doctor.ts` callers (`bun run doctor`, install-verify) | TRANSPARENT | reasoned: one more `WARN`-severity check, `exitCodeFromChecks` counts BLOCK only |

## Execution Strategy & Stop Conditions

- If any file under `scripts/lib/forge-adapter/` appears in `git diff --name-only origin/main`, then
  abort and revert that edit: the shim works by PATH only (ADR-053 D1).
- If a scenario run spawns a `gh` that is not `e2e/bin/gh` (PATH prefix lost), then abort the run and
  fix the runner: a leak would call the real forge. The runner asserts `which gh` resolves under `e2e/bin`
  before the first step.
- If `bun run e2e` run twice in a row produces a `git status --short` difference, then stop and fix
  the normaliser before committing any golden: an unstable golden would make every later milestone's PR red.
- If a golden contains an ISO timestamp, a 40-hex SHA, or a `/tmp/` or `/home/` path, then stop and
  extend `normalize.ts`; never hand-edit a golden.
- If `scripts/pareto-order.ts` output for the same queue differs between a config with and without the
  `pr_sizing` block, then abort: M1 must not change dispatch.
- If `bun run verify` reports a `V-SHAPE-01` or route drift, then revert the route edit: M1 touches no route field.
- If hand-written changed lines (excluding goldens, recordings and generated trees) exceed about 1500,
  then stop and split into two stacked PRs along the revert unit: PR A harness (Tasks 3 to 5),
  PR B sizing config, queue fields, doctor and docs contract (Tasks 1, 2, 6, 7, 8).
- If a recorded real `gh api` response cannot be fetched read-only (auth or network), then retry at most
  twice, then write the recording from the `RestIssueRow` / `RestPrRow` types with a `source: synthetic`
  field and open a follow-up issue to record it; do not block the PR.
- If the second `bun run build` leaves a diff, then abort and fix the nondeterminism before pushing.

## Task Breakdown

- [ ] **Task 0, TDD baseline**: run only the scoped baseline, never the full suite (CI is the authority):
  `bun test scripts/doctor.test.ts scripts/verify.config-registration.test.ts scripts/lib/pareto-order.test.ts scripts/lib/state-write-guard.test.ts`
  before editing. — **AC**: the four files pass with their pass counts quoted in the completion
  evidence; any pre-existing failure is reported, not fixed here.

- [ ] **Task 1, `pr_sizing` reader and effective-mode resolver** (`scripts/lib/pr-sizing.ts` + test, test first).
  Exports `PR_SIZING_DEFAULTS` (the JSON above, as data), `readPrSizing(config)`, `PR_SIZING_ENGINE_ACTIVE = false`,
  `resolveEffectiveMode(sizing)`, returning `{ declared, effective, reasons }`. — **AC**:
  `bun test scripts/lib/pr-sizing.test.ts` passes with cases: (a) no block gives declared `issue`,
  effective `issue`, no reasons; (b) empty block `{}` gives declared `milestone`, effective `issue`,
  reasons contain `grouping engine not active`, `consumer_gate_ready is not true`, `ac_tag_pattern is not set`;
  (c) with `consumer_gate_ready: true` and `ac_tag_pattern: "\\[US-[A-Z]+-\\d+#\\d+\\]"` effective is still `issue`
  solely because the engine constant is `false` (the test imports the constant, so M4's flip
  fails exactly this test and nothing else); (d) `max_loc: "600"`, `weights.epic: -1`, `size_loc.q: 1`,
  `ac_tag_pattern: "("` and `mode: "both"` each throw an error whose message starts with the full key path
  `wave_scheduling.pr_sizing.`; (e) `readPrSizing` of `PR_SIZING_DEFAULTS` returns it unchanged
  (round trip); (f) the failing tests were observed failing before the module existed.

- [ ] **Task 2, register the config** (`src/references/config-template.md`). Add the `pr_sizing` block to
  the JSON example and rows to the Field table: `wave_scheduling.pr_sizing` parent row and one row per
  scalar leaf, `wave_scheduling.pr_sizing.weights` and `.size_loc` as parent rows ending
  `(sub-keys: ...)`. The `mode` row states the resolution rules from the Schema section verbatim. Add the
  one-line coverage-table row for the `pr_sizing` sub-block if the table lists sub-blocks. — **AC**: a
  new test in `scripts/pr-sizing-docs-contract.test.ts` flattens `{ wave_scheduling: { pr_sizing: PR_SIZING_DEFAULTS } }`
  with `flattenConfigKeys` and `findUnregisteredConfigKeys(..., parseConfigTemplateKeys(<template>))`
  returns `[]` (so code defaults and docs cannot drift); `bun run verify` reports `V-CONFIG-02` ok; the
  `mode` row contains the strings `effective` and `consumer_gate_ready`.

- [ ] **Task 3, fake forge, shim and normaliser** (`scripts/lib/e2e/fake-forge.ts`, `scripts/e2e-forge.ts`,
  `e2e/bin/gh`, `scripts/lib/e2e/normalize.ts`, `e2e/forge-recordings/**`, tests first). `fake-forge.ts` is
  a pure `handle(state, argv, stdin) -> { state, status, stdout, stderr, write? }` over a JSON state;
  `e2e-forge.ts` loads `E2E_FORGE_STATE`, calls `handle`, saves state, appends every mutating call (and
  every unscripted argv) to `E2E_FORGE_LOG` as one JSON line, and exits with `status`. Supported
  `gh api` REST subset: `GET user`, `GET repos/<repo>`, `GET repos/<repo>/issues[?state,labels,per_page,page]`,
  `GET repos/<repo>/issues/<n>`, `GET repos/<repo>/pulls[?state,per_page,page]`, `GET repos/<repo>/pulls/<n>`,
  `POST repos/<repo>/issues/<n>/comments`, `POST repos/<repo>/issues/<n>/labels`,
  `DELETE repos/<repo>/issues/<n>/labels/<name>`, `POST repos/<repo>/pulls`, `PATCH repos/<repo>/issues/<n>`.
  Anything else exits **97**, prints `e2e fake forge: unscripted argv: <argv>` and logs it. — **AC**:
  `bun test scripts/lib/e2e` passes with: (a) the real `GitHubForgeAdapter` (spawning the real `gh` name with the shim first
  on PATH) returns from `issueList({state:'open'})` exactly the seeded open issues, and a page of
  `PAGE_SIZE` rows followed by a second page is read in full; (b) `prCreate` through the adapter appears in
  the log as one `pr-create` line carrying `head`, `base`, `body`; (c) an unsupported argv
  (`gh api repos/acme/widgets/actions/runs`) exits 97, is logged, and the calling test sees a thrown adapter error;
  (d) contract test: the key set of the shim's issue and PR rows equals the key set of the committed recorded rows in
  `e2e/forge-recordings/{issue,pull}.json` restricted to the keys `mapRestIssue`/`mapRestPr` read, and the test fails
  when one recorded key is renamed (mutation shown in the test); (e) `normalize` maps ISO timestamps to `<ts>`,
  40-hex SHAs to `<sha:N>` (stable index by first appearance) and the temp repo path to `<repo>`, is idempotent
  (`normalize(normalize(x)) === normalize(x)`) and leaves ordinary text untouched;
  (f) `git diff --name-only origin/main -- scripts/lib/forge-adapter/` is empty.

- [ ] **Task 4, golden compare and update** (`scripts/lib/e2e/golden.ts` + test). `compareGolden(dir, actual)` returns
  a diff naming file and field; `updateGolden(dir, actual)` rewrites only that scenario's `golden/`. — **AC**:
  tests show: a matching golden returns no diff; a changed `queue.json` field returns a diff naming
  `queue.json` and the JSON path; `updateGolden` for scenario A leaves scenario B's bytes unchanged (hash compared);
  a golden file containing an ISO timestamp, a 40-hex SHA, `/tmp/` or `/home/` makes `compareGolden` throw before
  comparing (hygiene, scope `e2e/scenarios/**/golden`, no exemptions).

- [ ] **Task 5, scenario runner, CLI and the two scenarios** (`scripts/lib/e2e/runner.ts`, `scripts/e2e.ts`,
  `scripts/e2e.test.ts`, `e2e/scenarios/ingest-new-issue/**`, `e2e/scenarios/singleton-dispatch/**`, `package.json` script).
  The runner: makes a throwaway git repo, copies `seed/` into it (`.blackhole/config.json`, `forge.json`), runs each step in
  order with `PATH=<checkout>/e2e/bin:$PATH`, `E2E_FORGE_STATE`, `E2E_FORGE_LOG` and `cwd` set to the throwaway repo,
  then normalises and compares `queue.json`, `forge-writes.jsonl` and `trace.json` (one entry per step: step, exit code,
  normalised stdout). Step kinds in M1: `run` (a `scripts/<name>.ts` entry of this checkout, run with `bun run`) and
  `forge_event` (`{op: "open-pr", issue, branch, body}`, a scripted implementer opening a PR as a human would).
  Scenario `ingest-new-issue`: one open issue with a `Pareto:` line, steps `forge-sync`; the golden queue holds the entry
  at `status: ready`. Scenario `singleton-dispatch`: config `parallel_max: 2`; issues #11 and #12 both `Part of #10` with
  overlapping touch hints, #13 unrelated, all scored (priorities 11 > 12 > 13); steps `forge-sync`, `pareto-order --limit 2`,
  `forge_event open-pr` for #11 and #12 (bodies `Closes #11`, `Closes #12`), `forge-sync`. The golden pins today's behaviour:
  dispatch `[11,12]`, two chains, two PRs each closing exactly one issue, both linked in the queue (`pr` set), #13 still `ready`.
  `package.json` gains `"e2e": "bun run scripts/e2e.ts"`. — **AC**: `bun test scripts/e2e.test.ts` passes both scenarios;
  `bun run e2e` exits 0 and prints one line per scenario; an unscripted argv exits the scenario with the argv named;
  editing one value in `golden/queue.json` makes the matching scenario fail with a diff naming the field (mutation shown in
  the test); running `bun run e2e` twice leaves `git status --short` unchanged; `bun run e2e --update singleton-dispatch`
  rewrites only that scenario's golden; the runner fails before step 1 when `which gh` does not resolve under `e2e/bin`.

- [ ] **Task 6, queue fields registered and pinned** (`src/references/queue-dag.md`, `scripts/lib/campaign-status/types.ts`,
  `scripts/lib/state-write-guard.test.ts`). Add the four Field rules rows (optional, default absent, "written by the
  grouping engine; not written in this release") and the optional properties on `QueueIssue`. — **AC**:
  a state-write-guard test installs a queue whose entry carries `group_id`, `group_lead`, `group_members`,
  `milestone_plan_id` and `installStateFile` returns `{ ok: true }`; a docs-contract test asserts each of the four names
  appears as a Field rules table row in `queue-dag.md` and as a property in `types.ts`'s `QueueIssue`;
  `git diff origin/main -- scripts/lib/worker-json scripts/checks/route-shape.check.ts` is empty and `Route` in
  `types.ts` is byte-identical.

- [ ] **Task 7, docs-contract skeleton and placeholders** (`scripts/pr-sizing-docs-contract.test.ts`, `scripts/e2e.test.ts`,
  one sentence in `src/references/queue-dag.md` Step 5). The sentence: Step 5 describes `pr_sizing.mode: issue`
  behaviour, and the grouping engine, when active, replaces "take up to `parallel_max` issues" with groups (effective
  mode in `bun run doctor`). The contract test (modelled on `scripts/stack-docs-contract.test.ts`, same `section` helper)
  asserts Step 5 names `pr_sizing` and `parallel_max`, and carries `test.todo` entries for the M2 to M5 assertions
  (Step 5 group-order wiring, `issue-splitting.md` revert-unit rule, router `needs_split`). In `e2e.test.ts`,
  one `test.failing('group dispatch: two issues of one epic open one PR closing both')` runs `singleton-dispatch`
  and expects one PR whose body closes #11 and #12, and `test.todo` entries for `group-demotion-after-plan-rescore`,
  `epic-to-stacked-milestone-prs`, `review-missing-criterion-detaches-member`, `mixed-concern-refusal` and
  `stacked-child-replay-after-parent-merges`. — **AC**: `bun test scripts/pr-sizing-docs-contract.test.ts scripts/e2e.test.ts`
  exits 0 and its output lists the `test.todo` names; the `test.failing` case is the only expected failure and fails
  because the run opens two PRs (not because a file is missing), verified by temporarily asserting the singleton shape
  and seeing it pass; the file header comment states that the milestone which makes a placeholder true must flip it
  to a plain `test` (bun reports an unexpectedly passing `test.failing` as a failure, which forces that).

- [ ] **Task 8, doctor check `D-PRSIZING-01`** (`scripts/doctor.ts`, `scripts/doctor.test.ts`, test first). Add
  `checkPrSizing(config): DoctorCheck` (severity `WARN`) built on `readPrSizing` and `resolveEffectiveMode`, appended in
  `runDoctorChecks` after the config validates. `ok: true` with detail
  `pr_sizing declared=<m> effective=<m> (<reasons joined by "; ">)`, `ok: false` with the thrown key-path message
  when the block is invalid. — **AC**: `bun test scripts/doctor.test.ts` passes with cases: absent block, ok, detail contains
  `effective=issue`; `{}` block, ok, detail contains `declared=milestone` and `grouping engine not active`;
  `max_loc: "x"`, `ok: false`, detail contains `wave_scheduling.pr_sizing.max_loc`; and
  `exitCodeFromChecks` stays 0 for a failing `D-PRSIZING-01` (WARN never blocks).

- [ ] **Task 9, runbook** (`documentation/runbooks/e2e-suite.md`). Lifecycle frontmatter (`type: runbook`, `summary`,
  `status: current`, `review_trigger`, `created`, `last_updated`), sections: run, add a scenario, scenario.json shape,
  golden update workflow (`bun run e2e --update <id>`, reviewing the diff, never hand-editing), the exit-97 rule,
  the two M1 narrowings of ADR-053 S1, and the placeholder convention from Task 7. — **AC**: the file exists with
  all lifecycle keys; every command it names (`bun run e2e`, `bun run e2e --update <id>`) runs successfully against
  the committed scenarios; `bun run verify` doc-health and links checks pass.

- [ ] **Task 10, build and verify** (`bun run build` twice, `bun run verify`). — **AC**: the second `bun run build`
  leaves no diff (`git status --short` identical before and after it); `bun run verify` exits 0 (quote the final
  summary lines); `git diff --name-only origin/main` shows only Touch-Paths plus generated trees; the singleton
  scenario golden is unchanged by adding the `pr_sizing` block to its seed config in a scratch run
  (record the result in the PR body as `executed: ... -> PASS`).

- [ ] **Task 11, review hand-off notes** (PR body, not a file). — **AC**: the PR body uses `Part of #1679` and never `Closes #1679`
  (M1 is one milestone of the epic), lists the two deviations below, states `Story: none` (Blackhole has no
  story catalog), and carries the hand-written LOC figure measured with generated trees, goldens and recordings excluded.

## Deviations from the approved design (for the reviewer)

1. **Route fields deferred** (`revert_units`, `shared_root_cause`): see the marker under Schema. M1 registers queue and
   config fields only.
2. **The state-write guard does not enforce field registration**: the design says it would. M1 pins acceptance instead.
3. **Shim covers `gh` only**, ADR-053 S1 lists `gh`, `tea`, `glab`. No M1 scenario uses gitea or gitlab; the slice that adds
   one adds its shim (the dispatcher already exits 97 on an unknown tool, so a missing shim fails loudly).
4. **Effective mode is forced to `issue` by a constant**, not by a missing engine detector, so the template default can
   be `milestone` as the issue asks while M1 stays inert. M4 flips `PR_SIZING_ENGINE_ACTIVE`; the Task 1(c) test is
   written to fail then, which is the intended tripwire.
5. **Doctor "detects" the tag convention and affected-test lane by declared config only** (`ac_tag_pattern` compiles,
   `consumer_gate_ready: true`): a consumer's CI cannot be inspected from the plugin. The consumer attests the lane.

## Sprint Contract

Per-task acceptance criteria are the `**AC**` lines in `## Task Breakdown`; no narrower definition of done applies.
CI is the verification authority: locally run only the scoped test files named per task, `bun run build` (twice) and
`bun run verify`; never the whole `bun test` suite. Sweep scope for the "no production change" claims: `scripts/lib/forge-adapter/`
and `scripts/lib/worker-json/`, exemptions: none.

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
