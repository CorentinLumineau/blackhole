---
type: plan
summary: "Add a verify check that quoted scripts/<name>.ts calls in src/**/*.md match each script usage"
status: archived
outcome: implemented
review_trigger: "on issue-close #2638"
created: 2026-12-20
last_updated: 2026-12-20
---
# Plan - Issue #2638

## Objective
Add a `verify` check (`V-DOC-*`-style domain entrypoint, glob-discovered by `scripts/verify.ts`) that extracts every `bun run scripts/<name>.ts ...` call quoted in `src/**/*.md` and fails when the call names a subcommand or flag absent from that script's usage text, or omits a flag the usage marks required (the `pace-gate.ts --catchup` without `--current`/`--max` case).

Design (KISS): a pure content-first module parses a script's usage line(s) (the `Usage:`/`usage:` text in its header comment or `USAGE` const) into `{subcommands, flags, requiredFlags}`: flags are `--x` tokens; requiredFlags are those outside `[...]` and not in a `( | )` alternation; subcommands are leading bare words after the script name (e.g. `run`, `plan`, `check-batch`) across multi-line usages. A script with no parseable usage line is skipped (never a false positive). Quoted calls are taken from backtick/fenced lines; `...`, `<placeholder>` and trailing prose end the call. Placeholder-bearing calls still check subcommand and flag names.

## Touch-Paths
- `scripts/checks/script-call-usage.check.ts` (new)
- `scripts/checks/script-call-usage.check.test.ts` (new)
- `scripts/lib/script-usage-parse.ts` (new, pure parser shared by the check and its test)
- `src/**/*.md` (only to fix drifts the new check finds, same PR)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None — internal verify check; no public doc surface changes. `[NEEDS CLARIFICATION: if the check count is mirrored in a doc, update it by re-deriving the live count at implement time, never a frozen number]`

## Task Steps
1. Baseline: run the focused existing check test for a sibling check (`scripts/checks/doc-related.check.test.ts`) through `with-test-lock`.
2. Write failing tests first (offline, fixture strings, no filesystem): a passing call (`backlog-hygiene.ts run --dry-run` against a usage string) and a drifted call (missing subcommand; unknown flag; missing required flag).
3. Implement `parseScriptUsage(content)` and `findScriptCallDrifts(mdContent, usageByScript)` in `scripts/lib/script-usage-parse.ts`; the check reads `src/**/*.md` and each referenced `scripts/<name>.ts` and returns `CheckResult[]` following `scripts/checks/argv-flags-adoption.check.ts` shape.
4. Run the check on the live tree; fix every real drift in `src/**/*.md` (or tighten the parser when the finding is a parser false positive), then `bun run build` to regenerate dist trees.
5. Run `bun run verify` scoped to the new check, typecheck, push and let CI run the full suite.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run the sibling check test before changes. — **AC**: pass count quoted in completion evidence.
- [ ] **Write Failing Tests**: tests for passing call and drifted call in `scripts/checks/script-call-usage.check.test.ts`. — **AC**: tests exist and fail before the parser lands (module not found / assertion).
- [ ] **Implement parser and check**: `scripts/lib/script-usage-parse.ts` and `scripts/checks/script-call-usage.check.ts`. — **AC**: the new tests pass; `findScriptCallDrifts` returns `[]` for `bun run scripts/backlog-hygiene.ts run --dry-run` and a non-empty list for `bun run scripts/backlog-hygiene.ts` (no subcommand) and `bun run scripts/pace-gate.ts --catchup` (missing `--current`/`--max`).
- [ ] **Fix live drifts**: run the check against live `src/**/*.md`. — **AC**: `bun run verify` reports the new check ok; the check detail is empty on the live tree.
- [ ] **Verify Integrity**: typecheck and lint of changed files clean; CI green on pushed head. — **AC**: CI job names and statuses quoted.

## Sprint Contract
Delivers issue #2638 acceptance criteria 1-3: verify check extracts and validates quoted calls (AC1), live playbooks pass or are fixed in the same PR (AC2), offline unit test covers one passing and one drifted call (AC3). Out of scope: changing any script's usage text or CLI behaviour.
