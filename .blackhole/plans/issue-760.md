---
issue: #760
plan_base_commit: 1d2aeb69130d675d3ed254afbba1c944cb549ecc
track: standard
task_type: bugfix
threat_screen_passed: false
ui_gate: null
supersedes_adr: null
---

# Plan — issue #760: two-root resolution for `carry-staged-artifacts`

## Objective

`carryManifest(manifest, repoRoot)` (`scripts/lib/carry-staged-artifacts.ts:208-209`) joins
**both** `entry.staged_path` and `entry.target_path` against the same `repoRoot`. The two live
under different trees that never coincide in an implementer's actual working environment:
`staged_path` is under `.blackhole/` (gitignored, main-clone-only); `target_path` is under
`documentation/`/`ARCHITECTURE.md` (must land in the worktree, since that's the PR branch). The
failure is **silent**: `implementer.md:385` passes a relative `--manifest`, which resolves
against the worktree CWD where `.blackhole/` cannot exist — `loadManifest` returns `null`, and
the CLI prints `[]` and exits 0, indistinguishable from "nothing was staged for this issue".
This is the exact `V-AUTO-02` (BLOCK) condition ADR-021 D2 exists to prevent, reached through
the mechanism built to prevent it. Empirically: 4/4 artifact promotions this turn (#716, #708,
#736, #712) needed a human to manually copy `.blackhole/staged/<issue>/` into the worktree
first.

Design ruling (`.blackhole/plans/issue-760-design.md`, approved under `autonomy.mode: full`):
**Option A** — `carryManifest` gains an optional `opts.stagingRoot`, defaulting to `repoRoot`;
only `stagedAbs` uses it, `targetAbs` keeps `repoRoot`. The CLI gains an optional
`--staging-root`, defaulting to `--repo-root`. This plan implements that decision; no
re-litigation performed (Option B — absolute `staged_path` in the manifest — stays rejected per
the design doc; the manifest schema is untouched by this plan).

**Verification of the design's "zero call-site edits" claim** (performed directly, not taken on
faith): `grep -rn "carryManifest" scripts/ src/` finds exactly 3 call sites — the CLI
(`scripts/carry-staged-artifacts.ts:41`) and two lib tests
(`scripts/lib/carry-staged-artifacts.test.ts:252,263`) — all three pass a single `repoRoot` and
stage their fixture files under that same root (confirmed by reading each site). A default of
`opts.stagingRoot ?? repoRoot` keeps all three exercising the same-root path unchanged.

**Open question the design left to this plan — CLI exit code on zero-carried** (resolved below):
`scripts/carry-staged-artifacts.test.ts:99-132` already has an intentional, passing test
asserting `exitCode === 0` for a manifest with one malformed entry (skipped) and one valid entry
(carried) — a **partial** skip. That precedent must not be broken. The genuinely dangerous state
the open question is about — a manifest that resolves, has entries, and ends up carrying
**nothing at all** — is distinct from that precedent and currently produces the same `exit 0`
as "nothing staged". Decision: the CLI exits **1** iff `skippedEntries.length > 0 AND
carriedPaths.length === 0` (validation-level skips only — the new missing-staged-file case below
is a separate, always-fatal path, never folded into `skippedEntries`). This condition is false
for the existing partial-skip test (`carriedPaths.length === 1`), false for an idempotent
all-already-carried re-run (`skippedEntries.length === 0`), and true only when literally every
declared entry failed and zero work happened — exactly the case indistinguishable from "nothing
staged" today. Rationale, not just the rule: a partial skip alongside a partial carry is a
degraded-but-progressing run (the existing precedent's own judgment, made in issue #715 and kept
here); an all-skip, zero-carry run is not progress at all and must not read as success.

## Touch-Paths

- `scripts/lib/carry-staged-artifacts.ts` — `carryManifest`'s `opts.stagingRoot`, the
  missing-staged-file hard-fail
- `scripts/lib/carry-staged-artifacts.test.ts` — new unit tests
- `scripts/carry-staged-artifacts.ts` — `--staging-root` flag, try/catch around `carryManifest`,
  the new exit-1 rule
- `scripts/carry-staged-artifacts.test.ts` — new CLI-level tests (top-level `scripts/`, distinct
  file from the `scripts/lib/` test above — matches `queue.json`'s declared
  `scripts/*carry-staged*.test.ts` glob)
- `src/agents/implementer.md` (§ Carry Staged Artifacts — Invoke bullet)
- `src/references/blackhole-state.md` (§ Staging — one clarifying bullet, no schema change)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (the two `src/**` edits above
  propagate through the normal build)

No other file changes. `scripts/checks/staging-schema.check.ts` (manifest schema contract) is a
read-only input — the manifest's `staged_path`/`target_path` fields and their repo-relative
shape are unchanged by this plan.

## Documentation Impact

`docs_governance.enabled: true`. No `documentation/` file is created or restructured —
`implementer.md` and `blackhole-state.md` are `src/` agent/reference prose (build sources), not
`documentation/` tree content. `blackhole-state.md` § Staging is the manifest-schema SSOT and
currently documents the write-time (planner/investigator) absolute-path convention but not the
carry-step's own two-root read; the one clarifying bullet added here keeps that doc accurate
(`V-DOCSYNC-01`) without touching the schema itself.

## Critical Files

- `scripts/lib/carry-staged-artifacts.ts` — writes files to disk from manifest-declared paths;
  the function whose two-root confusion is this issue's root cause.
- `scripts/carry-staged-artifacts.ts` — the CLI entrypoint every implementer spawn invokes
  unconditionally at merge-readiness (implementer.md § Carry Staged Artifacts, gated only by the
  docs-governance config block).

## Codebase Conventions

| Concern | Convention | Citation |
|---|---|---|
| Optional-parameter backward compatibility | `opts: { key?: T } = {}` with `??` defaulting inside the function body, not at the call sites | `carryManifest`'s existing `opts.today` (`scripts/lib/carry-staged-artifacts.ts:201,203`) — `stagingRoot` follows the identical shape |
| Named, non-bare error messages | `${label}: ${message}` — never let a raw `ENOENT`/stack trace surface uninterpreted | `readJsonFile` (`scripts/lib/fs.ts:53-60`), already reused by `loadManifest` |
| CLI shape | Thin `scripts/<name>.ts` entrypoint (`parseArgs` → `usage()`/exit 2 on missing required flag) delegating all logic to `scripts/lib/<name>.ts` | `scripts/carry-staged-artifacts.ts` itself (pre-existing, issue #715) |
| Lib test fixtures | `withTempDir` (`scripts/lib/test-fixtures.ts`) for synchronous in-process tests | `scripts/lib/carry-staged-artifacts.test.ts`'s existing suites |
| CLI test fixtures | `makeTempDir` + `beforeEach`/`afterEach` + `Bun.spawn` (async subprocess — `withTempDir`'s synchronous `finally` would race a pending spawn) | `scripts/carry-staged-artifacts.test.ts:1-24` (existing header comment states this explicitly) |
| Main-clone absolute-path passing at spawn time | Orchestrator passes a main-clone artifact path as an **absolute repo-root path**, never a path relative to the worktree CWD | `phase-implement.md` § "Plan artifact paths (worktree rule)" (plan file, `{repo_root}/.blackhole/plans/issue-N.md`); `blackhole-state.md` § Staging (staged artifacts, same convention) — this plan's `implementer.md` edit reuses this exact `{repo_root}` value for the manifest path and `--staging-root`, introducing no new orchestrator-injected field |

## Execution Strategy & Stop Conditions

- **Task 1-2 (lib, TDD)**: write `scripts/lib/carry-staged-artifacts.test.ts` cases first against
  the not-yet-changed `carryManifest` signature (they must fail red — either a type error on the
  unrecognized `stagingRoot` option, or a wrong-directory `ENOENT` where the design instead
  expects a clean, named error). If a test asserts behavior beyond "an optional third
  `stagingRoot`, defaulting to `repoRoot`, feeds only `stagedAbs`" plus "a missing `stagedAbs`
  throws a named error" — stop; that is scope creep beyond the design ruling.
- **Task 3-4 (CLI, TDD)**: write `scripts/carry-staged-artifacts.test.ts` cases first (must fail
  red against the current CLI, which has no `--staging-root` flag and always exits 0 after a
  successful `carryManifest` call). **Stop condition**: the existing test at line 99
  (`'reports a malformed entry on stderr and still carries the well-formed remainder'`,
  asserting `code === 0`) must be run unmodified and must still pass after Task 5 — if making the
  new all-skip-exit-1 test pass requires touching that existing assertion, the exit-code rule was
  implemented too broadly; narrow it back to exactly `skippedEntries.length > 0 AND
  carriedPaths.length === 0`.
- **Task 5 (implement lib)**: make Tasks 1-2's tests pass. Only `stagedAbs`'s root changes; a
  missing-file check precedes both the `new_file` and `append_row` `fs.readFileSync(stagedAbs, ...)`
  calls (currently unguarded — the ENOENT the design ruling calls out).
- **Task 6 (implement CLI)**: make Tasks 3-4's tests pass. Wrap the `carryManifest(...)` call in
  the same try/catch shape already used around `loadManifest` (lines 27-34) — do not invent a
  second error-handling idiom in the same file (`V-INT-03`).
- **Task 7 (implementer.md)**: shrink-safe edit — only the Invoke bullet's command line and one
  added sentence on the new failure mode change; no restructuring of the surrounding prose.
  **Stop condition**: measure the edited `## Carry Staged Artifacts` section's LOC and the whole
  file's LOC against `CONTENT_GATE_BUDGETS['src/agents/implementer.md']` (`maxSectionLoc: 371`,
  `maxFileLoc: 755`; current baseline 61/624 — ample headroom for the ~6-8 added lines) — if
  either ceiling is exceeded, halt and extract rather than raise the budget
  (`V-CONTENTGATE-01`, budget raises are forbidden campaign-wide).
- **Task 8 (blackhole-state.md)**: one bullet only, under the existing "Consumers of this
  section's manifest schema" list — do not restate the manifest schema itself, and do not touch
  `staged_path`'s documented repo-relative contract (Option B stays rejected).
- **Coordination constraint (cross-issue, not a task)**: `#752` touches the same module
  (`scripts/lib/carry-staged-artifacts.ts`, its containment check) — carried forward from the
  design doc and the issue's own filing note, still binding. **Do not dispatch #760 and #752 in
  the same wave.** Concrete consequence if violated: both issues edit
  `carry-staged-artifacts.ts` inside or adjacent to the `carryManifest` function body (this
  plan's `stagedAbs`/`targetAbs` computation at lines 208-209 is literally the line range #752's
  containment check would also touch) — a same-wave dispatch produces a rebase conflict in that
  function, and whichever PR lands second must manually re-merge both changes by hand. The
  orchestrator schedules these sequentially.
- **Out of scope, explicitly**: this plan does not touch `scripts/checks/staging-schema.check.ts`
  (manifest schema contract, untouched — reused as a read-only fixture source in Task 1/2 tests
  via `extractManifestExampleJson`, exactly as the existing e2e test already does) and does not
  change the `append_row`/`new_file` dispatch logic, the frontmatter rewrite mapping, or either
  dedup discriminator — those are #715's finished, unrelated concern.

## Task Breakdown

- [ ] **TDD Baseline Verification**: `bun test scripts/lib/carry-staged-artifacts.test.ts
  scripts/carry-staged-artifacts.test.ts` (scoped — repo-wide `bun test` is out per the
  resource-frugal policy in effect this turn) to confirm both suites are green before any edit.
  — **AC**: pass/fail counts for both files quoted in the completion evidence; both 100% green.
- [ ] **Write Failing Tests — lib** (`scripts/lib/carry-staged-artifacts.test.ts`): (a) a
  `stagingRoot`-explicit case — staged file under `<stagingDir>/.blackhole/staged/1/x.md`,
  `carryManifest(manifest, repoRootDir, { stagingRoot: stagingDir })` succeeds and the target
  lands under `repoRootDir`; (b) a missing-staged-file case with distinct `repoRoot`/`stagingRoot`
  — `carryManifest(...)` throws, and the thrown message contains the literal `repoRoot` value,
  the literal `stagingRoot` value, `entry.staged_path`, and the 0-based index of that entry
  within `manifest.entries`. — **AC**: `bun test scripts/lib/carry-staged-artifacts.test.ts`
  shows both new tests failing red (quoted), for the reason stated above (not an unrelated
  failure), before touching `carryManifest`.
- [ ] **Write Failing Tests — CLI** (`scripts/carry-staged-artifacts.test.ts`): (a) `--staging-root`
  end-to-end — three distinct temp dirs (manifest+staged files under one, `--repo-root` a second)
  → exit 0, target file exists under the repo-root dir; (b) a declared entry whose staged file is
  absent under `--staging-root` → exit 1, stderr contains both root values and an entry-index
  marker (e.g. `entries[0]`), never a bare `ENOENT`/stack trace; (c) a manifest whose every entry
  is malformed (missing required fields) → `carriedPaths` is `[]`, exit **1** — distinguishable
  from the absent-manifest case's exit 0 + `[]`. — **AC**: `bun test
  scripts/carry-staged-artifacts.test.ts` shows all three new tests failing red (quoted) before
  the CLI is touched, and the pre-existing test at line 99 (`'reports a malformed entry ... still
  carries'`, asserting `code === 0`) still passes unmodified in the same run.
- [ ] **Implement `carryManifest`'s `stagingRoot` + missing-file hard-fail**
  (`scripts/lib/carry-staged-artifacts.ts`): add `opts.stagingRoot?: string` to the `opts`
  parameter (default `repoRoot`, `??` inside the body, matching the existing `opts.today`
  pattern); `stagedAbs = path.join(stagingRoot, entry.staged_path)` — `targetAbs` unchanged; add
  an existence check before each `fs.readFileSync(stagedAbs, ...)` call (both the `new_file` and
  `append_row` branches) that throws a named error (`${label}: ${message}` convention) citing
  `repoRoot`, `stagingRoot`, `entry.staged_path`, and the entry's manifest index. — **AC**:
  `bun test scripts/lib/carry-staged-artifacts.test.ts` — 100% green, including the two new
  tests and every pre-existing test (notably the existing same-root e2e test at line 225,
  unmodified) in the same run's quoted output.
- [ ] **Implement CLI `--staging-root` + exit-code rule** (`scripts/carry-staged-artifacts.ts`):
  `parseArgs` accepts an optional `--staging-root <path>` (pass through as-is, `undefined` when
  absent — do not re-implement the `?? repoRoot` default here, `carryManifest` already owns it,
  `V-DRY-01`); update the `usage()` string; wrap the `carryManifest(...)` call in a try/catch
  mirroring the existing `loadManifest` try/catch (print `carry-staged-artifacts: ${message}` to
  stderr, exit 1, on a thrown Error); after a successful call, if `outcome.skippedEntries.length >
  0 && outcome.carriedPaths.length === 0`, exit 1 after printing the skipped-entry stderr lines
  and the `carriedPaths` JSON to stdout exactly as today (both still printed — only the exit code
  changes). — **AC**: `bun test scripts/carry-staged-artifacts.test.ts` — 100% green, including
  all three new tests and the unmodified pre-existing suite (11 pre-existing test cases per the
  current file), in the same run's quoted output.
- [ ] **Update `implementer.md` § Carry Staged Artifacts — Invoke bullet**: replace the relative
  `--manifest .blackhole/staged/<issue>/manifest.json` with an absolute path under the same
  `{repo_root}` already established for the plan file (§ "Plan artifact paths (worktree rule)");
  add an explicit `--staging-root {repo_root}`; keep `--repo-root <this worktree's absolute
  path>` unchanged (targets are written into the worktree, unaffected by this fix); add one
  sentence documenting the new "declared `staged_path` missing under `--staging-root`" failure
  mode (fails loudly — exit 1, message names both roots + entry index — rather than the pre-#760
  silent-`[]` bug when the relative-path resolution happened to miss); log it as a
  `new_findings[]` row (`kind: bug`), same treatment already specified for the zero-byte case.
  — **AC**: `grep -c '^' src/agents/implementer.md` ≤ 755; the `## Carry Staged Artifacts`
  section body ≤ 371 LOC; both counts quoted. `grep -n -- '--staging-root'
  src/agents/implementer.md` returns at least one match.
- [ ] **Update `blackhole-state.md` § Staging**: append one bullet under "### Consumers of this
  section's manifest schema" documenting the two-root resolution — `staged_path` resolves
  against `--staging-root` (default `--repo-root`), `target_path` always resolves against
  `--repo-root` — no manifest JSON field added, removed, or renamed. — **AC**: `grep -n
  "staging-root\|stagingRoot" src/references/blackhole-state.md` returns at least one match under
  that heading; `scripts/checks/staging-schema.check.ts`'s existing assertions still pass
  unmodified (verified in the final Verify Integrity task below).
- [ ] **Rebuild** (`V-BUILD-01`): `bun run build` — regenerates every dist tree per
  `scripts/lib/build/targets.ts` from the two edited `src/**` sources; commit source and
  regenerated output together. — **AC**: `bun run build` exits 0; `git status --porcelain` after
  the build shows regenerated files under every target tree for both edited source files, none
  left unstaged.
- [ ] **Verify Integrity**: `bun test scripts/lib/carry-staged-artifacts.test.ts
  scripts/carry-staged-artifacts.test.ts` (scoped, resource-frugal — same two files as the
  baseline task, now covering the fix) plus `bun run verify` (repo-wide static checks, including
  `content-gates.check.ts` and `staging-schema.check.ts`). — **AC**: both scoped suites 100%
  green; `bun run verify` exits 0; both outputs quoted in the completion evidence.

## Sprint Contract

- Baseline — **AC**: both target suites green before any edit (evidence quoted).
- Failing tests (lib + CLI) — **AC**: all 5 new tests observed red for the stated reason, before
  implementation; the pre-existing line-99 CLI test's `code === 0` assertion is not touched.
- Lib implementation — **AC**: `scripts/lib/carry-staged-artifacts.test.ts` 100% green.
- CLI implementation — **AC**: `scripts/carry-staged-artifacts.test.ts` 100% green, all 11
  pre-existing cases plus the 3 new ones.
- `implementer.md` — **AC**: within its `CONTENT_GATE_BUDGETS` ceilings (755/371); invocation
  line carries `--staging-root`.
- `blackhole-state.md` — **AC**: one new bullet citing the two-root resolution; manifest schema
  fields unchanged.
- Rebuild — **AC**: `bun run build` clean; dist trees regenerated and staged alongside source.
- Verify Integrity — **AC**: scoped tests green, `bun run verify` clean, both quoted.
- No task lacks a narrower AC than "all tests and linters pass" above.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS — § Touch-Paths lists all 5 issue-declared paths plus the generated-dist-tree phrase |
| `schema_baseline` | PASS — no manifest/config/V-code schema change; § Objective and § Touch-Paths both state the manifest schema is untouched |
| `ac_mapping` | PASS — every Task Breakdown item carries a `— **AC**:` line with an exact, quotable verification |
| `critical_files_exist` | PASS — Globbed both: `scripts/lib/carry-staged-artifacts.ts` and `scripts/carry-staged-artifacts.ts` resolve on disk |
| `mitigation_concrete` | PASS — Execution Strategy stop conditions pair each risk to a concrete abort action (LOC-ceiling breach → halt+extract; broadened exit-1 rule breaking the line-99 test → narrow the rule back; #752 same-wave dispatch → orchestrator schedules sequentially) |
| `ac_sweep_conflict` (advisory) | n/a — no sweep-to-zero AC in this plan |
| `ac_sweep_scope` (advisory) | n/a — no sweep-to-zero AC in this plan |
| `touch_paths_ssot_gap` (advisory) | none found — Task Breakdown text names exactly the 6 declared Touch-Paths (5 edited files + the dist-tree phrase), no companion path referenced outside the list |

## References

- Design ruling (binding, Option A): `.blackhole/plans/issue-760-design.md`
- ADR-021 D2 (carry-step exists to prevent silent artifact loss):
  `documentation/decisions/ADR-021-durable-artifact-staging.md`
- Manifest schema SSOT (untouched by this plan): `src/references/blackhole-state.md` § Staging
- Carry-step invocation contract (edited by this plan): `src/agents/implementer.md` § Carry
  Staged Artifacts
- Mechanization precedent (same script, prior issue): `.blackhole/plans/issue-715.md`
- Downstream audit, unaffected: `src/agents/reviewer.md` §25 (Staged Artifact Carry Audit,
  `V-AUTO-02`) — manifest contract unchanged, semantics preserved, only the carry-step's own
  path resolution changes
- Coordination constraint: issue #752 (same module, containment check) — do not dispatch in the
  same wave
