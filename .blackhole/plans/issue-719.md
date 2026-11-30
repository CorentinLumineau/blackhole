---
issue: #719
plan_base_commit: 6945d0aa
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #719

## Objective

Land the `{{INCLUDE:<dir>/*}}` generic build primitive (ADR-034, Option A, owner-approved at the
design gate — see `.blackhole/plans/issue-719-design.md` § 8 and the staged
`.blackhole/staged/719/ADR-034-audit-module-seam.md`) plus its tests, so a compiled agent's
`src/agents/<name>.md` shell can pull in module bodies from a declared build-input-only
directory at build time and land as exactly one file on every agent output tree. **No production
agent adopts the marker in this issue** — `src/agents/reviewer.md` is explicitly untouched; that
migration is R-13b (#720), gated on this issue landing.

## Touch-Paths

- `scripts/lib/build/content.ts` — new `expandIncludes`, extended `processFile` (one new call,
  first statement), extended `compileFolder` (skip `BUILD_INPUT_ONLY_DIRS`), extended
  `generatedMarkerLine` (optional `extraSources`)
- `scripts/lib/build/facts.ts` — new `BUILD_INPUT_ONLY_DIRS` export (hot file, see § Execution
  Strategy)
- `scripts/checks/build-input-dirs.check.ts` — new file, `V-INCLUDE-01` two-sided absence check
- `scripts/verify.build-input-dirs.test.ts` — new file
- `scripts/build.test.ts` — new expansion tests (T1), exclusion test (T2), marker-footer test
  (T3), fixture end-to-end test (T6)
- `src/references/blackhole-vcodes.md` — new `V-INCLUDE-01` row (hot file, see § Execution
  Strategy), plus all generated dist trees per `scripts/lib/build/targets.ts`
- `documentation/architecture.md` — narrative paragraph describing the seam (authored directly by
  the implementer; not staged — see § Documentation Impact)
- `documentation/decisions/ADR-034-audit-module-seam.md` — **new file, carried automatically** by
  `implementer.md` § Carry Staged Artifacts from `.blackhole/staged/719/ADR-034-audit-module-seam.md`.
  Do not hand-author; verify the carry-step ran.
- `documentation/decisions/INDEX.md` — **row appended automatically** by the same carry-step from
  `.blackhole/staged/719/decisions-index-row.md`. Do not hand-author.
- `ARCHITECTURE.md` — **`## Active Constraints` bullet appended automatically** by the same
  carry-step from `.blackhole/staged/719/architecture-active-constraint.md`. Do not hand-author.

**Explicitly out of scope**: `src/agents/reviewer.md`, `src/agents/implementer.md`,
`src/references/audits/**`, and any change to `CONTENT_GATE_BUDGETS` values. Migrating an agent
onto the primitive is R-13b (#720) / R-14 (#721); raising a content-gate budget to avoid
extraction is forbidden by the v0.21.0 remediation plan's ground rule 4.

## Documentation Impact

`ARCHITECTURE.md`, `documentation/decisions/INDEX.md`, and the new
`documentation/decisions/ADR-034-audit-module-seam.md` are companion-file consumers of this
Touch-Path set and are delivered via the ADR-021 D2 staged-artifact carry-step (manifest at
`.blackhole/staged/719/manifest.json`), not hand-authored by the implementer.
`documentation/architecture.md` gets one new narrative paragraph, hand-authored directly (it was
not staged by the design-track planner — only the ADR/INDEX/ARCHITECTURE.md triple was). No new
`documentation/` file is being created outside the staged ADR, so no additional search-before-write
check applies beyond the one the staged ADR's own `detect-doc-schema.sh` run already performed
(§ 8 of the design note: `schema=blackhole` on both artifact layers).

## Critical Files

- `scripts/lib/build/content.ts` — the single compile pipeline every one of the 5 platform
  targets and the codex-YAML branch shares; a regression here corrupts every compiled agent.
- `scripts/lib/build/facts.ts` — the declared-fact SSOT for content-gate budgets and (after this
  issue) `BUILD_INPUT_ONLY_DIRS`; also a wave-scheduling hot file (§ Execution Strategy).

## Codebase Conventions

| Convention | Where established | How this plan follows it |
|---|---|---|
| One expansion/substitution site per concern in `processFile`, never per-target | `content.ts:132` — existing `{{AGENT_DIR}}`/`{{VCODES_PATH}}` substitution and `applyPlatformConditionals` both run once, before target-specific branching | `expandIncludes` runs once, first, before those existing steps |
| Facts declared once in `facts.ts`, never restated at a consumption site | `facts.ts` header discipline; `CONTENT_GATE_BUDGETS` is the existing precedent | `BUILD_INPUT_ONLY_DIRS` is a new named export in `facts.ts`; `compileFolder` and the new check both read it, neither hardcodes a directory list |
| Checks are auto-discovered by `verify.ts`, no manual registry, no count constant to bump | `scripts/verify.ts` (`runChecks()` dynamic import per file); `EXPECTED_CHECK_COUNT` was retired by #704 | `build-input-dirs.check.ts` exports `runChecks()` and needs no registration step; T4 below does **not** touch or reintroduce any check-count constant |
| Two-sided verification: a declared side and an independently-derived actual side, never one computed from the other | ADR-007's rejected "single-source derivation for both sides of a drift check" | `V-INCLUDE-01`'s declared side is `BUILD_INPUT_ONLY_DIRS`; its actual side is an independent filesystem walk of the 9 reference trees |
| V-code table row format: `\| CODE \| rule \| SEVERITY \| enforcement site \|`, count verified from a live table scan | `src/references/blackhole-vcodes.md` header + `VCODE_TABLE_ROW_COUNT` in `facts.ts` | New `V-INCLUDE-01` row in the same format; row-count bump is a live re-derivation via `parseVcodeTableRows` at implement time, never a frozen literal (§ T5; issue #769) |

## Database/API Schema Changes

None. This issue adds an internal build-pipeline primitive (a markdown-source marker and two new
build-side functions); it touches no database schema and no externally-consumed API contract.

## Execution Strategy & Stop Conditions

- **Hot-file wave lock.** `scripts/lib/build/facts.ts` and `src/references/blackhole-vcodes.md`
  are both listed in `.blackhole/config.json` `wave_scheduling.hot_files_max_one_per_wave`. If the
  orchestrator schedules any other in-flight issue touching either file in the same wave as #719,
  **halt dispatch of this issue's worker and re-schedule to the next wave** rather than proceeding
  — a concurrent edit to either file is exactly the collision class that config block exists to
  prevent (its own `rationale` field cites two real merge collisions on this class of file).
- **Regeneration must be clean.** After `bun run build`, run `git status --porcelain`. If it is
  non-empty for any file outside the Touch-Paths above, **abort before committing** and diagnose —
  a dirty diff outside the declared paths is `V-BUILD-01` evidence that `expandIncludes` or the
  `compileFolder` exclusion touched more than intended.
- **Byte-identical regression guard.** Run `bun test scripts/build.test.ts` including the
  "no marker present → byte-identical output" case (T1) before touching any other test. If it
  fails on any existing (non-fixture) source file, **stop and do not proceed to T2** — that is a
  regression against every currently-compiled agent, not a fixture-scoped failure.
- **Fixture isolation.** T6's fixture agent must live under a temp/fixture path excluded from
  `AGENT_NAMES` and the tree-shape agent-count assertions. If any real `scripts/checks/*.check.ts`
  run during T6 reports a changed agent count, **stop and fix the fixture's isolation** before
  continuing — a fixture that leaks into the real agent roster is a silent scope violation, not a
  passing test.
- **No silent-empty expansion.** `expandIncludes` must fail loudly (thrown error, not an empty
  string) when the named directory does not exist or contains zero `.md` files. If the Red-phase
  test for this case (T1, bullet 3) cannot be made to fail the build, **treat that as a design
  defect and stop implementation** — a silently-empty expansion would delete an agent's compiled
  content behind a green build, which is materially worse than the problem this primitive solves.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test scripts/build.test.ts` before any change. — **AC**: baseline pass/fail counts quoted in the completion evidence; must be all-green before proceeding (facts.ts and content.ts are otherwise untouched at `plan_base_commit`).
- [ ] **T1 — `expandIncludes` (Red)**: Add 5 failing tests to `scripts/build.test.ts`: (a) two-file fixture directory expands in lexical order with marker consumed; (b) source with no marker returns byte-identically; (c) marker naming a non-existent/empty directory throws rather than expanding to empty; (d) module starting with `---` does not corrupt `parseMdFrontmatter` on the shell file; (e) a module's `{{#cursor}}…{{/cursor}}` block is stripped on non-cursor targets and kept on cursor, proving expansion precedes `applyPlatformConditionals`. — **AC**: all 5 new tests exist and fail for the expected reason (no `expandIncludes` implementation yet).
- [ ] **T1 — `expandIncludes` (Green)**: Implement `expandIncludes(content, srcPath)` in `content.ts`, called as the first statement in `processFile` after `fs.readFileSync`, using the existing shared walker in `scripts/lib/fs.ts` (never a new recursive directory-read — `V-INT-02`). — **AC**: all 5 T1 tests pass; `content.ts` stays under `CONTENT_GATE_BUDGETS['scripts/lib/build/*.ts'].maxFileLoc = 287` (currently 202 LOC, ~85 lines headroom) — if it does not fit, extract a helper module rather than raising the budget.
- [ ] **T2 — `BUILD_INPUT_ONLY_DIRS` + `compileFolder` exclusion (Red then Green)**: Add a failing fixture test asserting `compileFolder` on a tree containing a declared build-input-only subdirectory emits every other file and none from that subdirectory; then add the `BUILD_INPUT_ONLY_DIRS: string[]` export to `facts.ts` and filter it in `compileFolder`. — **AC**: fixture test passes; a real `bun run build` still produces the existing 140 tracked `hunt/` paths unchanged (`hunt/` is deliberately **not** added to `BUILD_INPUT_ONLY_DIRS` — it is a runtime-fetched module set and must keep shipping).
- [ ] **T3 — `generatedMarkerLine` extra sources (Red then Green)**: Add a failing test that a no-extra-sources call returns today's exact string byte-identically, and a call with two extra sources names both; then add the optional `extraSources: string[] = []` parameter, populated by `processFile` from T1's expansion. — **AC**: both tests pass; a full `bun run build` regeneration leaves every existing compiled file's footer line byte-identical (verified by the `git status --porcelain` empty check in § Execution Strategy).
- [ ] **T4 — `V-INCLUDE-01` two-sided absence check (Red then Green)**: Add `scripts/verify.build-input-dirs.test.ts` using the fixture helpers in `scripts/lib/test-fixtures.ts`: a declared directory present in one of the nine reference trees fails and names the offending tree+directory; absent from all nine passes; an empty `BUILD_INPUT_ONLY_DIRS` is a no-op pass. Then add `scripts/checks/build-input-dirs.check.ts` exporting `runChecks()` (auto-discovered by `verify.ts`, no registry — ADR-007 R2′), with a declared side reading `BUILD_INPUT_ONLY_DIRS` and an actual side from an independent filesystem scan of the nine reference-tree roots. — **AC**: all 3 fixture cases pass; `bun run verify` reports the new check's result. **Note (stale-arithmetic correction)**: the design note's "`EXPECTED_CHECK_COUNT` 73 → 74" instruction is **void** — that constant was retired by #704 and must not be reintroduced; `verify.ts` auto-discovers checks by file presence, so no count bump is needed or permitted here.
- [ ] **T5 — V-code registration**: Add the `V-INCLUDE-01` row to `src/references/blackhole-vcodes.md`: `| V-INCLUDE-01 | A directory declared in \`BUILD_INPUT_ONLY_DIRS\` appears in any compiled tree, or a \`{{INCLUDE:<dir>/*}}\` target directory is undeclared | BLOCK | scripts/checks/build-input-dirs.check.ts |`. — **AC**: never state a frozen number for this bump (issue #769 — this plan's own earlier "89 → 90"/"90 → 91" arithmetic had already drifted stale twice by dispatch time, which is itself the proof this class of bug reproduces every time). At implement time: read the live row count N via `parseVcodeTableRows` (`scripts/lib/check-common.ts`) against the file's state immediately before this edit; after the edit, the same live re-derivation must report N + 1; bump `VCODE_TABLE_ROW_COUNT` in `facts.ts` to N + 1 to match. The new row must follow the exact
  `| CODE | rule | SEVERITY | enforcement site |` format and cite a real, existing file
  (`scripts/checks/build-input-dirs.check.ts`, added by T4) as its enforcement site — no
  placeholder or forward-reference to a not-yet-existing path.
- [ ] **T6 — Fixture agent, end-to-end across every target**: A throwaway two-module fixture agent compiled through the real pipeline in a temp tree. — **AC**: exactly one output file per agent on each of the 6 agent output trees; both module bodies present in each; the fixture module directory absent from each of the 9 reference trees. Must use a fixture agent name, never a real one (see § Execution Strategy — Fixture isolation).
- [ ] **T7 — Direct-authored docs (narrative only)**: Add one paragraph to `documentation/architecture.md` describing the `{{INCLUDE:<dir>/*}}` seam, its 6-agent-tree / 9-reference-tree split, and a link to ADR-034. — **AC**: paragraph present; `documentation/architecture.md` still under its own content-gate budget if one applies (check `CONTENT_GATE_BUDGETS` for a matching entry; if none exists, no ceiling applies). Do **not** hand-author the ADR, INDEX row, or `ARCHITECTURE.md` bullet — confirm `implementer.md` § Carry Staged Artifacts placed all three from `.blackhole/staged/719/manifest.json` before marking this task done.
- [ ] **T8 — Rebuild and commit regenerated trees**: Run `bun run build`, then commit every regenerated tree in the same PR (`V-BUILD-01`, ground rule 3). — **AC**: `git status --porcelain` empty after build (per § Execution Strategy); expect roughly 8–9 mirrored files from `src/references/blackhole-vcodes.md` (the only `src/references/**` file touched) plus its Cursor `.mdc` variant, none from `content.ts`/`facts.ts` (those are `scripts/`, not mirrored).
- [ ] **Verify Integrity**: `bun test scripts/build.test.ts`, `bun test scripts/verify.build-input-dirs.test.ts`, `bun run verify` — all under `with-test-lock`, one at a time, never in parallel (`resource-frugal-testing.md`). — **AC**: all three commands report success; full output quoted in the completion evidence, including the live V-code row count and check-pass list.

## Sprint Contract

Definition of done for a task with no narrower AC than "all tests and linters pass": none — every
task above carries its own machine-verifiable AC. The Baseline Verification and Verify Integrity
tasks are the floor beneath all of them: nothing in this plan is complete while
`bun test scripts/build.test.ts`, `bun test scripts/verify.build-input-dirs.test.ts`, or
`bun run verify` reports a failure.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS — no DB/API schema change; § Database/API Schema Changes states this explicitly |
| `ac_mapping` | PASS — every `## Task Breakdown` item carries a machine-verifiable `— **AC**:` clause |
| `critical_files_exist` | PASS — `scripts/lib/build/content.ts` and `scripts/lib/build/facts.ts` both resolved on disk at `plan_base_commit` `6945d0aa` (verified via `wc -l`, 202 and 245 lines respectively; `content.ts` has ~85 lines of `maxFileLoc: 287` headroom per `CONTENT_GATE_BUDGETS['scripts/lib/build/*.ts']`) |
| `mitigation_concrete` | PASS — every § Execution Strategy bullet pairs a named check to a concrete "stop/abort/halt" action; none uses bare "monitor"/"watch"/"be careful" language |
| `ac_sweep_conflict` | PASS — no sweep-to-zero AC in this plan overlaps a same-plan retain instruction |
| `ac_sweep_scope` | PASS — no `## Task Breakdown` item is a grep/search sweep-to-zero AC; T4/T5's checks are fixture- and file-scoped, not codebase sweeps |
| `touch_paths_ssot_gap` | PASS — `findTouchPathSsotGaps` inputs (Touch-Paths + task text) are consistent: every path named in a task's AC appears in § Touch-Paths, and vice versa |
