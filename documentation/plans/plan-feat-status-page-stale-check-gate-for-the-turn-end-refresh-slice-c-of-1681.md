---
type: plan
summary: "Plan for the --stale-check gate and last-refresh record on the status page turn-end refresh (slice C of #1681)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1929"
created: 2026-12-04
last_updated: 2026-12-04
---

# Plan - Issue #1929: `--stale-check` gate for the turn-end status refresh (slice C of #1681)

## Objective
Add `bun run scripts/campaign-status.ts --stale-check [--campaign-dir <dir>]`: a read-only gate that exits 1, printing the one refresh command, when `queue.json`, `findings-ledger.json` or `owner-decisions.json` has an mtime newer than the recorded last status-page refresh (or no refresh was ever recorded), else exits 0. The orchestrator turn-end step calls it so a turn cannot end with a silently stale page. The refresh time is recorded only after a successful refresh batch. CLI and protocol gate only: the Stop hook that enforces it is #1732 (parked until #1496); nothing under `templates/hooks/**`, `claude-plugin-runtime.ts` or `hooks.check.ts` changes.

Pareto: Gain 5, Effort 3, Priority 5 x 8 = 40 (>= 30, proceed).

### Decisions (open point resolved)
| Decision | Chosen | Strongest alternative and why not |
|---|---|---|
| How the record is written | Separate mode `--record-refresh <file>`, called by the orchestrator only after the `ArtifactData batch` (or the local `--html` write) succeeded. It records the **mtime of `<file>`** (the `writes.json` the batch was built from, or `status.html`) as `refreshed_at`, written `.tmp` + rename to `<campaignDir>/status-refresh.json` as `{refreshed_at: "<ISO>"}`. A missing `<file>` exits 2 and writes nothing | Record "now" inside `--stale-check`: breaks the read-only criterion. Record "now" in `--record-refresh`: a state write landing between batch build and apply would be stamped fresh. The build-time mtime keeps it newer-than-record, so the gate still fires |
| What is compared | mtime of the three state files vs `refreshed_at`; a state file that does not exist is ignored; no record file or unparseable record is "never refreshed" (exit 1) | Compare content hashes: more state for no gain at turn-end cadence |
| Record location | `<campaignDir>/status-refresh.json`, covered by the existing `.blackhole/*` ignore; per-machine, never committed | Put it in `status-artifact.json` (tracked): a per-turn write would dirty a tracked file |
| Printed command | One constant for the Claude Code refresh: `bun run scripts/campaign-status.ts --db-batch .blackhole/.tmp/status-batch --versions .blackhole/.tmp/status-versions` followed by `see status-page.md § Refresh procedure`; the offending file and both timestamps on the line before | Per-harness command switch: the gate is harness-agnostic and the procedure section already branches |
| Dispatch | `--stale-check` and `--record-refresh` are handled right after arg parsing, before `collectReport`, so no forge call and no report build happens | Run inside the report branch: would call the forge |

## Touch-Paths
- `scripts/lib/campaign-status/stale-check.ts` (new: `STATE_FILES`, `readLastRefresh`, `checkStale(campaignDir)` returning `{stale, reason, newer[]}`, `recordRefresh(campaignDir, file)`; atomic write as `writeStatusData` does)
- `scripts/lib/campaign-status/stale-check.test.ts` (new: fixture tests)
- `scripts/lib/campaign-status/cli.ts` (`--stale-check`, `--record-refresh <file>`; USAGE string at `:17`; extend the one-mode guard at `:129` and the `--summary` conflict at `:114`)
- `scripts/lib/campaign-status/types.ts` (`StatusMode` gains `'stale-check' | 'record-refresh'`; `StatusArgs` gains `recordRefreshFile`; both `parseStatusArgs` return literals updated)
- `scripts/campaign-status.ts` (dispatch both modes after `parseStatusArgs`, before the `mode === 'summary'` line; exit codes below)
- `scripts/campaign-status.test.ts` (parse cases and a subprocess case)
- `src/references/checkpoint-protocol.md` (step 5: record after success, gate before ending the turn)
- `src/references/status-page.md` (Refresh procedure: new final step naming the gate and `status-refresh.json`)
- `src/references/coordinator-dashboard.md` (mode list and the mutual-exclusion sentence)
- Generated, never hand-edited: plus all generated dist trees per `scripts/lib/build/targets.ts`.
- Not touched: `templates/hooks/**`, `scripts/lib/build/claude-plugin-runtime.ts`, `scripts/checks/hooks.check.ts`, `data.ts`, the dashboard template (#1928), the batch writer (#1927).

## Documentation Impact
`checkpoint-protocol.md` § step 5, `status-page.md` § Refresh procedure, `coordinator-dashboard.md` mode list. No new `documentation/` file beyond the carried plan (search-before-write: no existing doc covers the gate). `ARCHITECTURE.md` and ADRs unchanged.

## Codebase Conventions
- CLI parsing is the hand loop in `cli.ts:42-136`; add flags in the same style and keep the `--data requires a directory` error form (`--record-refresh requires a file`). Mode exclusion reuses the existing array filter at `cli.ts:129` (`[json, html, dataDir !== null, dbBatchDir !== null].filter(Boolean).length > 1`): add the two new booleans to it and widen its message, never a second guard (V-INT-02, V-PAT-05).
- Atomic `.tmp` + rename as `writeStatusData` (`data.ts:99-100`); reuse `readJsonFile` (`scripts/lib/fs.ts`) for the record read. No new fs helper.
- The one stale constant home is `scripts/lib/campaign-status/staleness.ts` (`STALE_AFTER_HOURS`); the new module is about "state newer than last refresh", a different question, so it is a sibling file and does not duplicate `isStateStale`.
- Exit codes: 0 fresh, 1 stale or never refreshed (the gate), 2 usage error (existing `parseStatusArgs` catch).
- V-INVOKE-01: docs cite `bun run scripts/campaign-status.ts --stale-check`, never a package alias. Comment discipline: rationale once at the definition; no issue numbers in source comments.

## Task Steps
1. **Baseline**: through `with-test-lock`, one focused run of `bun test scripts/lib/campaign-status/staleness.test.ts scripts/campaign-status.test.ts`; quote counts. CI is the full verification.
2. **Failing tests first** (`stale-check.test.ts`, temp campaign dir, `fs.utimesSync` to set mtimes):
   - **AC**: never refreshed (no `status-refresh.json`) -> `stale: true`, reason names "never refreshed".
   - **AC**: record `T`, `queue.json` mtime `T+1s` -> stale and `newer` lists `queue.json`; the ledger and `owner-decisions.json` variants each flip it too.
   - **AC**: all three state files at or before `T` -> `stale: false`; a missing `owner-decisions.json` is ignored.
   - **AC**: `recordRefresh(dir, file)` stores `file`'s mtime as ISO `refreshed_at`; the write is atomic (no `status-refresh.json.tmp` left) and a missing `file` throws leaving a previous record byte-identical (failed batch leaves it untouched: the orchestrator never calls it, and the call itself refuses without its input).
   - **AC**: `checkStale` writes nothing (directory listing before and after is identical).
3. **Implement** `stale-check.ts`, then `cli.ts`, `types.ts`, `campaign-status.ts`.
   - **AC**: `parseStatusArgs(['--stale-check'])` selects `stale-check`; `--stale-check` combined with each of `--json`, `--html`, `--data x`, `--db-batch x`, `--record-refresh f` throws `/only one of/`; `--record-refresh` without a file throws `/requires a file/`.
   - **AC**: subprocess `bun run scripts/campaign-status.ts --stale-check --campaign-dir <fixture>` exits 1 and stdout contains the exact string `bun run scripts/campaign-status.ts --db-batch .blackhole/.tmp/status-batch --versions .blackhole/.tmp/status-versions` when never refreshed or a state file is newer; after `--record-refresh <fixture>/batch/writes.json` (created after the state files) it exits 0 with no stdout; the fixture campaign dir has no forge remote and the run passes no `--no-gh`, proving no forge call is made.
4. **Protocol docs**: `checkpoint-protocol.md` step 5 gains: after the batch (or `--html` write) succeeds run `bun run scripts/campaign-status.ts --record-refresh .blackhole/.tmp/status-batch/writes.json`; before ending the turn run `bun run scripts/campaign-status.ts --stale-check` and, on exit 1, run the printed refresh and retry once. `status-page.md` § Refresh procedure gains the record step after the batch and a sentence naming `status-refresh.json` (the recorded timestamp) and the gate. `coordinator-dashboard.md` lists both modes and adds them to the mutual-exclusion sentence.
   - **AC**: `grep -c 'stale-check' src/references/checkpoint-protocol.md src/references/status-page.md src/references/coordinator-dashboard.md` is at least 1 in each; `grep -c 'status-refresh.json' src/references/status-page.md` is at least 1; `git grep -n 'bun run status --stale-check' src` returns nothing.
5. **Regenerate** `bun run build` twice. **AC**: second run leaves `git status --short` unchanged.
6. **Verify**: scoped tests as in step 1, then `bun run verify` (CI-first: push and quote the CI run for the full suite). **AC**: exit 0 / green CI quoted; `git diff --name-only origin/main` lists no path under `templates/hooks/**`, `claude-plugin-runtime.ts` or `hooks.check.ts`.

## Execution Strategy & Stop Conditions
- If the change needs a file under `templates/hooks/**` or a `Stop` hook, stop: that is #1732.
- If `--stale-check` would need a forge call or a file write to answer, stop and return the issue blocked: it must stay read-only.
- If a compiled doc passes a content-gate budget, move prose out of `status-page.md` instead of raising a budget.
- If two `bun run build` runs differ, stop and report; never hand-edit generated trees.

## Sprint Contract
Per-step ACs are the contract. Out of scope: the hook and fail-the-turn enforcement (#1732), page freshness display (#1928), batch refresh (#1927), tracking any other state file (YAGNI).
