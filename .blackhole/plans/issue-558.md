---
issue: #558
plan_base_commit: ac80755
track: standard
task_type: bugfix
threat_screen_passed: null
ui_gate: null
rulings_checked_at: 4
ruling_conflicts: []
---

# Plan - Issue #558

## Objective

Two coupled fixes, one PR (see § Execution Strategy for why they cannot split):

1. **Pin the class, not just the instance.** `jq empty` has been hand-fixed three times
   (#536, #546, #553) with nothing stopping a fourth reintroduction. Add
   `scripts/checks/jq-empty-guard.check.ts` (`V-JQEMPTY-01`) that fails when a file under
   `src/` prescribes bare `jq empty` as a sufficient guard, without flagging the 13 existing
   mentions that correctly *warn against* it.
2. **Fix `implementer.md`'s own instance.** The "Defensive shape guard" bullet (currently at
   `src/agents/implementer.md:315-320` on `ac80755` — verified against this exact base commit,
   confirmed unchanged since `ac80755` is itself the last commit to touch this file) prescribes
   bare `jq empty` for `.blackhole/staged/<issue>/manifest.json`. `jq empty` exits 0 on both an
   absent file and a zero-byte one, so a failed staging write is silently treated as "nothing was
   staged" — exactly the declared-but-never-carried failure ADR-021 D4 / `V-AUTO-02` exists to
   catch. Distinguish absent (no-op, unchanged) from zero-byte/unparseable (report as a finding).
   Also resolve the stale "see plan Design Decisions" citation, which points at
   `.blackhole/plans/issue-467.md`'s Design Decision for "#482 coupling" — an unrelated decision.

**Why this is not "leg 1 first, leg 2 deferred again"**: fixing leg 1 without leg 2 ships a check
that fails immediately against the very file it's meant to protect (`bun run verify` goes red the
moment `jq-empty-guard.check.ts` scans `implementer.md:316`'s current text). The two legs are
technically coupled, not just topically related — see § Execution Strategy.

## Touch-Paths
- `scripts/checks/jq-empty-guard.check.ts` (new)
- `scripts/verify.jq-empty-guard.test.ts` (new — the delegation contract said `tests/`, but this
  repo has no `tests/` directory; the live convention, confirmed against every existing
  `*.check.ts`/test pair, is a colocated `scripts/verify.<domain>.test.ts` sibling to
  `scripts/checks/<domain>.check.ts`, e.g. `single-writer.check.ts` /
  `verify.single-writer.test.ts`. Using that convention here, not `tests/`.)
- `scripts/lib/build/facts.ts` (bump `EXPECTED_CHECK_COUNT`, one-line value change only)
- `src/agents/implementer.md` (lines 315-320, "Defensive shape guard" bullet only)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None — this issue adds an internal build-verification check (`scripts/checks/`) and fixes an
agent-instruction guard (`src/agents/implementer.md`). Grep confirms no doc under `documentation/`
references `implementer.md:315`, the "Defensive shape guard" bullet, or the `jq-empty` check by
name; the three `documentation/` hits for the string "jq empty" are unrelated campaign
plan/decision documents (`ADR-006-kaizen-hunt.md` and two `plans/` docs) that predate and do not
describe this mechanism.

## Critical Files
- `scripts/lib/build/facts.ts` — this wave's exclusive hot-file claim (config.json
  `wave_scheduling.hot_files_max_one_per_wave`); `EXPECTED_CHECK_COUNT` collided across two
  concurrent PRs on 2026-08-10, which is why it is locked to one worker per wave.
- `src/agents/implementer.md` — core agent-persona file consumed by every implementation worker
  this campaign spawns; three other checks (`agents.check.ts`, `coverage-regression.check.ts`,
  `worker-git-safety.check.ts`) already assert required-marker text elsewhere in this file, so an
  edit here risks collateral breakage if not scoped tightly (confirmed by grep: none of those
  three checks' marker arrays touch lines 302-341, the "Carry Staged Artifacts" section this plan
  edits — safe, but stated here because the file is otherwise easy to break blind).

## Codebase Conventions

| Concern | Convention | Citation |
|---|---|---|
| Internal check file naming | `scripts/checks/<domain>.check.ts` exporting `runChecks(): CheckResult[]`, paired with `scripts/verify.<domain>.test.ts` | `scripts/checks/single-writer.check.ts`, `scripts/checks/worker-git-safety.check.ts` |
| Internal check V-code namespace | `V-<DOMAIN>-01` style ids (`V-WRITE-01`, `V-GITSAFE-01`, `V-VOCAB-01`, `V-CONTENTGATE-01`) — a **separate namespace** from the campaign-review V-codes in `blackhole-vcodes.md`; none of the existing internal ids appear in that table, and this plan's new `V-JQEMPTY-01` does not need an entry added there either | `scripts/checks/*.check.ts` (surveyed: none of V-WRITE-01/V-GITSAFE-01/V-VOCAB-01/V-CONTENTGATE-01 appear in `src/references/blackhole-vcodes.md`) |
| Shared tree-walk helper | `walkMdFilesAbs(dir)` from `scripts/lib/check-common.ts` — never a local `fs.readdirSync` recursion (`V-INT-02`) | `scripts/checks/doc-health.check.ts`, `scripts/checks/links.check.ts`, `scripts/checks/playbook.check.ts` |
| `CheckResult` shape + `root`/`read` | Import from `scripts/checks/check-utils.ts`; direct `fs.readFileSync(abs, 'utf-8')` when the walker already yields absolute paths (doc-health.check.ts's pattern) rather than round-tripping through `read()`'s repo-relative signature | `scripts/checks/check-utils.ts`, `scripts/checks/doc-health.check.ts` |
| `EXPECTED_CHECK_COUNT` | Sole numeric SSOT in `scripts/lib/build/facts.ts`; bump only after a **live** `bun run verify` run reports the new total — never hand-incremented from reading the diff | `scripts/lib/build/facts.ts:122` (doc comment: "never restate it as a literal at any consumption site") |
| Content-gate budget on new check file | `scripts/checks/*.check.ts` pattern budget: `maxSectionLoc: 68`, `maxFileLoc: 218` (enforced by `content-gates.check.ts`'s own `V-CONTENTGATE-01`) — the new file's single `checkJqEmptyGuard` function must stay under 68 LOC | `scripts/lib/build/facts.ts:109` |
| Comment discipline in `.md` agent files | Issue/PR numbers ARE cited inline throughout `src/agents/*.md` and `src/references/*.md` (e.g. `blackhole-state.md`'s "Issue #489 traced a real incident...", `implementer.md:333`'s "issue #557") — this is the established convention for these instruction files, distinct from the mercure rule against issue numbers in *source code* comments | `src/references/blackhole-state.md:49`, `src/agents/implementer.md:333` |

## Database/API Schema Changes
N/A — no persisted schema, public interface, or wire-format change. `manifest.json`'s existing
field shape is unchanged; only the *handling* of an absent-vs-zero-byte manifest changes.

## Task Breakdown

- [ ] **TDD Baseline Verification**: On `ac80755`, run `with-test-lock bun run scripts/verify.ts` and `with-test-lock bun test`. — **AC**: verify reports `52 checks` with none failing; `bun test` reports `1107 pass, 0 fail`; both counts quoted verbatim in the completion evidence.

- [ ] **Write failing tests for the new check**: Create `scripts/verify.jq-empty-guard.test.ts` exporting fixture tests against `findBareJqEmptyPrescriptions` (see § Codebase Conventions for the module this imports, which does not exist yet) — a known-bad fixture (`Validate the \`.tmp\` file with \`jq empty\` before installing it.`) expected to yield exactly 1 violation; a known-good fixture matching the real qualifying language (`\`jq empty\` ... is never sufficient ...`) expected to yield 0 violations; a spaced-out fixture reproducing `blackhole-state.md`'s actual line-51 case (negation word 4 lines above the `jq empty` mention) expected to yield 0 violations; plus a `runChecks()` real-tree test expecting exactly one `V-JQEMPTY-01` result. — **AC**: running `bun test scripts/verify.jq-empty-guard.test.ts` fails with a module-not-found error (red, as expected — the check module doesn't exist yet).

- [ ] **Implement `scripts/checks/jq-empty-guard.check.ts`**: Export `findBareJqEmptyPrescriptions(content, label): string[]` and `runChecks(): CheckResult[]`. Detection: for every line matching `/jq\s+empty/i` under a `walkMdFilesAbs(path.join(root, 'src'))` scan, take a `±5`-line window around that line and require `/\b(never|cannot|can't|insufficient|not\s+sufficient)\b/i` to appear somewhere in the window; a line with no such window-match is a violation, reported as `file:line`. The `±5` radius is not arbitrary — it is the smallest radius that passes every one of the 13 currently-correct mentions across `src/` (12 of which carry their negation word on the same line; the sole exception, `blackhole-state.md`'s "`jq empty` on that 0-byte file exited 0..." sentence, sits 4 lines from its "never sufficient" anchor — see § Codebase Conventions row and the fixture test above). Return `{ id: 'V-JQEMPTY-01', ok: false, detail: <violations joined> }` on any violation, else `ok: true`. — **AC**: `bun test scripts/verify.jq-empty-guard.test.ts` passes its three fixture tests; the real-tree `runChecks()` test still fails at this point (expected — `implementer.md:316` has not been fixed yet), and this expected-red state is called out explicitly in the task's completion note rather than silently left failing.

- [ ] **Fix `src/agents/implementer.md:315-320`**: Replace the "Defensive shape guard" bullet's bare `jq empty for JSON validity` step with: (a) an explicit statement that the **Read** step immediately above already treats an absent manifest as a no-op; (b) a manifest that **exists but is zero-byte or fails to parse as JSON** is a distinct case — issue #558 — meaning a staging write was attempted and failed, so treating it identically to "nothing staged" silently drops staged artifacts; (c) the remedy: on zero-byte/unparseable, log a `new_findings[]` row (`kind: bug`) citing the manifest path, skip the carry for this issue this run, and stop (no per-entry validation to run against unparsed JSON); otherwise proceed to the existing per-entry field validation unchanged. Replace the stale "see plan Design Decisions" citation with an inline one-sentence rationale plus a pointer to `blackhole-state.md` § Write protocol for the general absent-vs-zero-byte class (do not repoint at another plan file — `.blackhole/plans/*.md` is gitignored campaign state, not a durable citation target). The replacement text must not itself introduce a bare `jq empty` mention (state the rule as "never `jq empty` to tell the two apart" or equivalent, with the negation on the same line). — **AC**: `bun test scripts/verify.jq-empty-guard.test.ts` passes all tests including the real-tree `runChecks()` test (now green — `ok: true`, zero violations across `src/`).

- [ ] **Bump `EXPECTED_CHECK_COUNT`**: Run `with-test-lock bun run scripts/verify.ts` and read the printed check total from `warnOnCheckCountMismatch`'s output (a mismatch warning naming the actual count, since the constant is still `52` at this point). Set `scripts/lib/build/facts.ts`'s `EXPECTED_CHECK_COUNT` to that live-observed number — do not hand-set `53` from arithmetic alone. — **AC**: re-running `with-test-lock bun run scripts/verify.ts` prints no "Warning: expected N checks, ran M" line.

- [ ] **Rebuild generated dist trees**: Run `with-test-lock bun run build`. — **AC**: `git status --porcelain` shows only the expected dist-tree deltas from the two `src/` edits above (no unrelated drift); if `bun run build` itself reports errors, stop per § Execution Strategy.

- [ ] **Full verification pass**: Run `with-test-lock bun run scripts/verify.ts` and `with-test-lock bun test`. — **AC**: verify reports the new total (53, pending live confirmation from the task above) with zero `ok: false` results; `bun test` reports `1112 pass, 0 fail` (1107 baseline + 5 new tests in `verify.jq-empty-guard.test.ts` — confirm this arithmetic live rather than assuming it, since a concurrent wave PR could have changed the baseline count by merge time); both counts quoted verbatim in the completion evidence.

## Sprint Contract

Every task above carries its own machine-verifiable AC; there is no task relying on the blanket
"all tests and linters pass" fallback. Definition of done for this plan as a whole: `bun run
verify` green at the live-confirmed count (expected 53/53), `bun test` green at the live-confirmed
count (expected 1112/1112), `git status --porcelain` clean after `bun run build`, and
`findBareJqEmptyPrescriptions` returns zero violations against the real `src/` tree.

## Execution Strategy & Stop Conditions

- **One PR, not two, and in this order**: land the new check (task 3) in a state where its
  real-tree test is *expected* to fail, then land the `implementer.md` fix (task 4) in the same
  PR before opening it for review. If the check and the fix are split into separate PRs, the
  first PR alone leaves `bun run verify` red on `main` — **do not open or merge the check-only PR
  independently; if asked to split, stop and report the forced coupling instead of complying.**
- **If `findBareJqEmptyPrescriptions` flags any of the 13 known-good existing mentions** (surfaced
  by the real-tree test in task 3, before the `implementer.md` fix): **halt and do not widen
  `WINDOW_RADIUS` past what's needed** — re-verify the exact line distance for the specific
  flagged mention against the source file first (the radius was derived from a full audit, not a
  guess; a false positive there means the audit missed a mention, not that 5 is too small).
- **If EXPECTED_CHECK_COUNT's live-observed total is not exactly 53**: stop before writing the
  bump — a total other than 53 means either the new check contributed more than one `CheckResult`
  (it should contribute exactly one) or a concurrent wave PR already changed the baseline; do not
  paper over the discrepancy by hand-setting the number anyway.
- **If `bun run build` reports any error**: stop, do not commit a partially-rebuilt dist tree;
  report the build error verbatim rather than retrying with `--force`-style flags (none exist for
  this build).
- **If `git status --porcelain` after `bun run build` shows changes outside the generated dist
  trees and the two edited `src/`/`scripts/` files**: stop — this indicates a stale local branch
  or an unrelated concurrent change; rebase against latest `main` before proceeding, do not
  force-commit over it.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS — every file this plan touches is listed explicitly under Touch-Paths, including the `tests/` → `scripts/verify.*.test.ts` correction with its rationale |
| `schema_baseline` | PASS — N/A, no schema/API changes (§ Database/API Schema Changes) |
| `ac_mapping` | PASS — every Task Breakdown item carries a machine-verifiable `— **AC**:` clause |
| `critical_files_exist` | PASS — both `scripts/lib/build/facts.ts` and `src/agents/implementer.md` confirmed present on `ac80755` via direct read during planning |
| `mitigation_concrete` | PASS — every Execution Strategy bullet pairs its condition to a concrete stop/halt/report action; no bare "monitor"/"watch for"/"be careful" language |
