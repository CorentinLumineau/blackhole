---
type: plan
summary: "[Kaizen] e2e-live: refuse an unknown flag before a paid run"
status: archived
outcome: implemented
review_trigger: "on issue-close #2802"
created: 2026-12-22
last_updated: 2026-12-22
issue: "#2802"
track: quick
supersedes_adr: null
adopted_pr: 2806
---

# Plan - Issue #2802

## Objective
This plan is retroactive: it was written on 2026-12-23, after PR #2806 was implemented, and it describes the diff of that pull request rather than a plan that preceded it.

`scripts/e2e-live.ts` looked each flag up by name, so a mistyped or unsupported flag was ignored and a default was used, on commands that spend subscription usage. The pull request parses the arguments of `spike`, `run` and `mini` once, against the flag list of each command, and exits 2 before anything is spawned when an argument is not accepted. `--check <baseline> <plugin>` and `spike --print` keep working.

Beyond the issue's acceptance criteria, the diff also refuses a flag without its value, a stray word and a flag given twice.

## Touch-Paths
- `scripts/e2e-live.ts`
- `scripts/e2e-live.test.ts`

## Documentation Impact
None — the change refuses arguments that were already not part of the usage text; the accepted commands and flags are unchanged.

## Issue acceptance criteria
- An unknown flag or `--flag=value` exits 2 before anything is spawned, on each command: the `the CLI arguments` block in `scripts/e2e-live.test.ts`. It has unknown-flag cases for `spike`, `run` and `mini`; its `--flag=value` case is on `spike` only.
- `--check <baseline> <plugin>` and `spike --print` still work: the `--check` case in the same block, and the existing `spikePrintCommand` CLI test for `--print`.

## Task Steps
1. In `scripts/e2e-live.ts`, replace the private `flag` helper with `readFlags`, built on `parseFlags` and `unknownFlagKeys` from `lib/argv-flags.ts`, with one `VALUE_FLAGS` list per command. It throws on an unknown flag (also one of another command, or `--flag=value`), a flag without a value, a repeated flag and a stray word. **AC**: each of these calls exits 2, names the argument on the first stderr line and spawns nothing.
2. In `main`, refuse an unknown command first, then take `--print` and the two values of `--check` out of the argument list before `readFlags`. **AC**: `spike --print` still prints the command without spawning, and `spike --check <baseline> <plugin>` passes with another flag after the two captures.
3. In `scripts/e2e-live.test.ts`, add the `the CLI arguments` block, which runs the CLI with a stand-in `claude` that only leaves a mark. **AC**: `bun test scripts/e2e-live.test.ts` passes, with eight refusal cases, one `--check` case and one known-flags case.

The pull request body reports the spec and `bun run verify` passing and five mutations each failing a case; the live tier was not run because it spends usage. Those runs were not repeated while writing this plan.

## Quality Gate Results
Checked on 2026-12-23, after implementation.

- touch_paths_declared: PASS (path comparison: all 2 paths of the pull request diff match an entry above)
- schema_baseline: PASS (judged by hand: no database or API schema change)
- ac_mapping: PASS (`plan-quality-gate.ts`; it reads `## Task Breakdown`, which a quick plan does not have, so the check had nothing to test)
- critical_files_exist: PASS (`plan-quality-gate.ts`; no `## Critical Files` section, nothing to test)
- mitigation_concrete: PASS (`plan-quality-gate.ts`; no stop-conditions section, nothing to test)
