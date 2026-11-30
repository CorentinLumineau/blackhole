---
issue: #738
plan_base_commit: 0a7ec157
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #738

## Objective

`orchestrator-runtime.md` § Triage step 1 tells the orchestrator to validate a worker's return
JSON by running `scripts/validate-worker-json.ts` without saying *which tree's copy*. In
practice the orchestrator has always run it from the main clone (pre-merge `HEAD`). A PR that
widens a `scripts/lib/worker-json/constants.ts` enum (e.g. `ESCALATION_TRIGGERS`, the case #763
will hit) therefore cannot validate a return that uses its own new enum value: module resolution
loads the main clone's stale `constants.ts`, not the branch's. This was worked around manually
at turn 13 ("running the branch's validator") for #728. This plan mechanizes that workaround
into the documented Triage protocol and adds a regression test that locks in the property the
fix depends on.

### Decision Record (Hard Choice Protocol)

- **Context**: `scripts/validate-worker-json.ts`, invoked by the orchestrator from the main
  clone, rejects a branch's own widened worker-json enum because module resolution loads the
  pre-merge tree's `constants.ts`.
- **Alternatives considered**:
  - **(a) Branch-aware invocation** — always run the validator via the issue's own
    worktree-qualified absolute script path, not the main-clone path. This is exactly the manual
    turn-13 workaround for #728, mechanized into protocol.
  - **(b) `--enum-source <path>` CLI flag** — add a flag to `validate-worker-json.ts` that
    dynamically imports an alternate `constants.ts` and threads it through all 6
    `validators/*.ts` files' enum checks (today each does `import { X } from '../constants.ts'`
    as a static, module-load-time import — turning that into an injectable parameter is a
    6-file signature change to every validator function).
- **Choice**: (a).
- **Verification (2026-09-02, empirical, not inferred)**: copied the whole `scripts/` tree to a
  temp dir, widened `ESCALATION_TRIGGERS` in the copy's `constants.ts` only, then ran
  `bun run <copy>/scripts/validate-worker-json.ts --role investigator --json '{...
  "escalation_trigger":"new_widened_trigger"}'` with `cwd` still at the **main clone**. Result:
  the main clone's own unmodified script rejects the payload
  (`escalation_trigger: invalid enum value "new_widened_trigger" ...`, exit 1); the same payload
  run through the temp copy's script (same `cwd`) exits 0. Confirms Bun resolves a script's
  relative imports (`./lib/worker-json/constants.ts`) against **the invoked file's own
  location**, never `cwd` — so pointing the invocation at the issue's worktree path is a
  complete fix requiring **zero change** to `scripts/validate-worker-json.ts` or
  `scripts/lib/worker-json/**` production code.
- **Rationale**: (b) pays a 6-file refactor (every validator's static import becomes an
  injected/threaded parameter) for a property (a) already gets for free — (b) would violate
  V-KISS-01 (over-abstraction) and V-YAGNI-01 (speculative flexibility nothing needs) once (a)'s
  zero-cost path is confirmed to work.
- **Confidence**: High — verified by direct reproduction this session, not read off the source.

**No hot-file touch**: this plan does not need `scripts/lib/build/facts.ts` or
`src/references/blackhole-vcodes.md` — no wave-sequencing concern.

## Touch-Paths

- `src/references/orchestrator-runtime.md` plus all generated dist trees per
  `scripts/lib/build/targets.ts`
- `scripts/validate-worker-json.test.ts`

## Documentation Impact

None — Touch-Paths modify blackhole's own build-source protocol reference
(`src/references/orchestrator-runtime.md`, which compiles into `.claude/`, `.cursor/`, `skills/`,
etc. per `scripts/lib/build/targets.ts`, not into the `documentation/` tree) and an existing test
file. No `documentation/` companion doc is affected; `docs_impact: false` per route is correct.

## Codebase Conventions

| Touchpoint | Existing convention | Citation |
|---|---|---|
| Subprocess CLI harness for `validate-worker-json.ts` tests | `runValidateWorkerCli(args, stdin?)` — a shared `Bun.spawn` wrapper already used by every CLI-mode test in this file | `scripts/validate-worker-json.test.ts:893-905` |
| Temp-dir lifecycle inside this test file | `fs.mkdtempSync(path.join(os.tmpdir(), '<prefix>-'))` in `beforeEach`, `fs.rmSync(dir, { recursive: true, force: true })` in `afterEach` — this file's own repeated idiom, distinct from `scripts/lib/fs.ts`'s `makeTempDir` used by other files (e.g. `scripts/carry-staged-artifacts.test.ts:19`) | `scripts/validate-worker-json.test.ts:723, 798, 1127` |
| Enum SSOT | `ESCALATION_TRIGGERS` and every other worker-json enum is defined exactly once | `scripts/lib/worker-json/constants.ts:19` |
| Inline payload construction (vs. a new fixture file) | Existing precedent already builds a synthetic payload inline for a role-specific edge case rather than adding to `fixtures/worker-json/` | `scripts/validate-worker-json.test.ts:1113-1120` (hunter invalid-payload test) |
| Issue-number-in-test-title precedent (V-DOC-06) | `describe(...)` block titles already carry the issue number as this file's established equivalent of "function name" | `scripts/validate-worker-json.test.ts:455` (`... (issue #420)`), `:498` (`... (issue #453)`) |
| Orchestrator return-validation invocation site | The single place the orchestrator's own Triage-time validator invocation is documented (not `hook-schemas.md`, which documents Cursor's separately-pinned SubagentStop hook, or `worker-schemas.md`, which documents payload shape, not invocation mechanics) | `src/references/orchestrator-runtime.md:80` (pre-edit) |
| Worktree absolute-path SSOT | `queue.json`'s per-issue `worktree` field already holds the absolute worktree path once one exists — reuse it, do not invent a second lookup | `src/references/queue-dag.md:23` (schema), cross-referenced already at `src/references/orchestrator-runtime.md` § Triage step 1b |

## Task Steps

- [ ] **TDD Baseline Verification**: Run `bun test scripts/validate-worker-json.test.ts` to
  confirm the existing suite is green before any change.
  — **AC**: exit 0; pass count quoted in completion evidence.

- [ ] **Write Failing Tests — branch-aware invocation regression** (new
  `describe('branch-aware validator invocation (issue #738)', () => { ... })` block in
  `scripts/validate-worker-json.test.ts`, placed alongside the existing
  `describe('validate-worker-json CLI mode', ...)` at line ~1049; follow the Codebase
  Conventions table above for every sub-choice):
  1. `beforeEach`: create a temp dir via this file's existing `mkdtempSync` idiom
     (`validate-worker-json-branch-` prefix), `fs.cpSync(path.join(root, 'scripts'),
     path.join(tmpDir, 'scripts'), { recursive: true })`, then patch the copy's
     `scripts/lib/worker-json/constants.ts` — read the file, replace the `ESCALATION_TRIGGERS`
     array literal to append one new member (e.g. `'new_widened_trigger'`), write it back. Do
     not shell out to `sed`; use plain `fs.readFileSync`/`String.prototype.replace`/
     `fs.writeFileSync`, matching this file's pure-Node fixture style throughout.
  2. `afterEach`: `fs.rmSync(tmpDir, { recursive: true, force: true })`.
  3. **Test 1 — `'main-clone copy rejects a payload using the branch's widened enum value'`**:
     build a minimal valid `investigator` `blocked`-status payload (`note_path`,
     `sub_mode: 'investigate'`, `confidence`, `computed_at_revision`,
     `escalation_trigger: 'new_widened_trigger'`) and run it through the existing
     `runValidateWorkerCli(['--role', 'investigator', '--json', payload])` against the file's
     existing `scriptPath` constant (main clone, unmodified). Assert `exitCode === 1` and
     `stderr` contains `'invalid enum value'`. This reproduces the reported defect against
     today's unmodified code.
  4. **Test 2 — `'worktree-qualified invocation validates against its own widened enum'`**:
     run the identical payload, but spawn with `cmd: ['bun', 'run',
     path.join(tmpDir, 'scripts', 'validate-worker-json.ts'), '--role', 'investigator', '--json',
     payload]` and `cwd: root` (deliberately the **main clone**, not `tmpDir` — this is what
     proves resolution follows the invoked file's own path, not `cwd`, matching exactly how the
     orchestrator's own Bash session would invoke it). Assert `exitCode === 0` and
     `stderr.trim() === ''`.
  — **AC**: both tests exist; `bun test scripts/validate-worker-json.test.ts -t
  "branch-aware validator invocation"` exits 0 with 2 tests reported passing, run **before**
  touching `orchestrator-runtime.md` — this step is a characterization/regression test (the
  underlying resolution property already holds in unmodified code; what's missing is the
  orchestrator *using* it), so both tests are expected green immediately, confirming the defect
  is a protocol gap and not a code defect before the next step edits any protocol text.

- [ ] **Implement Minimal Logic** — edit `src/references/orchestrator-runtime.md` § Triage,
  step 1 (today: "1. Parse and validate return JSON (`scripts/validate-worker-json.ts` or
  harness hook output) — ..."). Append a sentence: for an `implementer` or `reviewer` worker,
  invoke `scripts/validate-worker-json.ts` via the issue's own worktree-qualified absolute path
  (`<worktree>/scripts/validate-worker-json.ts`, read from `queue.json`'s per-issue `worktree`
  field per `queue-dag.md`'s schema) instead of the main-clone copy, whenever that worktree still
  exists — because a branch that widens a `scripts/lib/worker-json/constants.ts` enum must
  validate its own return against its own updated schema, not the pre-merge tree at `main`.
  State explicitly: (i) `planner`/`router`/`investigator` returns are unaffected — those roles
  run before any worktree exists for the issue (`blackhole-state.md` § Staging), so the
  main-clone copy stays correct and unambiguous for them; (ii) when the worktree has already
  been removed (post-merge release, or a return recovered from a stale checkpoint), fall back to
  the main-clone copy — this is the existing default behavior, not a new code path.
  — **AC**: the edited step names `queue.json`'s `worktree` field as the path source, states the
  implementer/reviewer-only scope, and states the removed-worktree fallback;
  `grep -c "worktree-qualified" src/references/orchestrator-runtime.md` returns `1` or more.

- [ ] **Regenerate dist trees**: run `bun run build` so the `orchestrator-runtime.md` edit
  propagates into every compiled target per `scripts/lib/build/targets.ts`.
  — **AC**: `git status --porcelain` after the build shows changes only under the declared
  Touch-Paths' generated dist trees plus the two source files edited above — no unrelated file
  is touched.

- [ ] **Verify Integrity**: `bun test scripts/validate-worker-json.test.ts` full-file green.
  — **AC**: exit 0, full pass count quoted (including the 2 new tests from step 2) in the
  completion evidence; no regression in the pre-existing suite.

## Comment Discipline (V-DOC-06)

The new `describe` block title carries `(issue #738)` — this file's own established convention
for citing an issue number is the `describe`/`test` title string itself (see Codebase
Conventions table: `:455`, `:498` already do this) — treat that title as this codebase's
equivalent of "function name" for V-DOC-06 purposes. Do **not** add prose comments inside the
test bodies restating the incident history, the turn-13 workaround, or this issue's number
beyond that one title — the Decision Record above is this plan's single canonical explanation;
the test body should read as a plain positive/negative assertion pair with no restated rationale.

## Execution Strategy & Stop Conditions

- If either new regression test (Task Step 2) fails against unmodified code — halt before
  touching `orchestrator-runtime.md` and escalate: it means the resolution property this plan's
  Decision Record verified does not hold the way this session reproduced it, and the doc-only
  fix (Task Step 3) would be built on a false premise.
- If `bun run build` (Task Step 4) produces a diff touching any file outside
  `orchestrator-runtime.md`'s known compiled targets (`scripts/lib/build/targets.ts`'s mapping)
  — abort before committing and diff-review; do not commit an unexplained build-output change.
- If `bun test scripts/validate-worker-json.test.ts` (Task Step 5) shows a regression in any
  pre-existing test — revert the new `describe` block's temp-tree patching logic and re-check
  for a leaked/misnamed temp dir colliding with a parallel test run, rather than loosening any
  existing assertion.
