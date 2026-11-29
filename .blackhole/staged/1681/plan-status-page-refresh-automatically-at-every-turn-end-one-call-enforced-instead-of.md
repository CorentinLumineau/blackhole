---
type: plan
summary: "Plan for issue 1681: status page datasets become store documents so a refresh is one version read plus one ArtifactData batch, a Claude-bundle Stop hook blocks a turn end once when campaign state moved since the last confirmed refresh, and the page shows state age and refresh age"
status: current
review_trigger: "on issue-close #1681"
created: 2026-11-29
last_updated: 2026-11-29
---

# Plan - Issue #1681: status page refreshes at every turn end, one write, enforced

## Objective
Owner 2026-11-29: the dashboards went 1 h 20 without a refresh because the turn-end refresh
(`status-page.md` § Refresh procedure) is a ~20-call manual step. Make a refresh cheap and make a
skipped one impossible to miss:

1. **Cheap**: the datasets become `store`-kind sources (documents in the dashboard's own database) instead of uploaded `/_blob` files. A refresh is `ArtifactData list` (versions, saved with `out_dir`) then **one** `ArtifactData batch` fed by files (`file_path` per write, no inline JSON), with zero asset uploads and zero blob deletes. A refresh needs the list because `ArtifactData` refuses a write to an existing document without `if_version`; the issue's literal "one call" is not reachable, "one write batch plus one version read" is.
2. **Enforced**: a Claude-bundle `Stop` hook runs `status-refresh.ts stale-check --hook`. When the campaign's local state changed since the last confirmed refresh it blocks the stop once and prints the exact two commands to run. It is inert outside a published campaign and fails open on its own errors.
3. **Visible**: the page shows "state changed N min ago, page refreshed M min ago" and tints the refresh age when it lags. A page cannot know about changes after its last refresh, so this shows the lag at the time of the last refresh and the refresh age; the hook closes the gap, not the page.

### Chosen design (design route inputs resolved here; no `track: design` directive was given)
| Decision | Chosen | Strongest alternative and why not |
|---|---|---|
| Where dataset rows live | One document per dataset, `data/status/<id>/all`, source `{kind:"store", path:"data/status/<id>/all"}`, rows serialised in a `rows` text field, a `dash.loader` per id turns it back into rows (12 writes, one batch, no deletes, atomic per dataset) | One document per row (`data/status/<id>/r0001...`): native rows, but `batch` caps at 50 writes and needs a delete per shrunk row, so a 150-card board is 3+ batches and orphan-row bookkeeping. Used only if Task 1's spike shows the loader does not run on store sources |
| Staleness signal | Content fingerprint (sha256 of the local state files) stored at confirm time, not mtimes | mtime compare (the issue's wording): a `git checkout` or a state-branch restore touches every file and trips it. Fingerprint is deterministic and testable |
| Enforcement | `Stop` hook blocks once (`stop_hook_active` guard), then lets the stop through with a one-line warning | Non-blocking notice: ignorable, which is the failure being fixed. No hook, only prose: the status quo |
| Where refresh bookkeeping lives | `.blackhole/.tmp/status-refresh.json` (gitignored scratch; missing means stale, the safe direction) | New keys in the committed `status-artifact.json`: one committed churn per turn |
| Script home | New `scripts/status-refresh.ts` + `scripts/lib/campaign-status/refresh.ts` (the `status-probe.ts` pattern) | Flags on `campaign-status.ts`: that file is 504 lines and already a mode switch. Owner's flag names (`--db-batch`, `--stale-check`) map to the `batch` and `stale-check` subcommands |
| Template migration | Template version bump; the first refresh after it rewrites `files/index.html` and every `datasets/<id>` document (`set`, pinned) to store sources | Leave old dashboards on file sources: two code paths forever |

ADR-065 forbids deny-capable `PreToolUse` hooks and says the SessionStart export is the only hook the bundle registers. A turn-end `Stop` block is not a tool-call denial, but the "only hook" sentence becomes false, so an amendment to ADR-065 (its `## Post-acceptance amendments` section) ships in the same PR. `hooks.check.ts` (V-NOGUARD-01) keeps forbidding `PreToolUse` unchanged.

## Touch-Paths
- `scripts/status-refresh.ts` (new: `batch`, `confirm`, `stale-check [--hook]`)
- `scripts/status-refresh.test.ts` (new)
- `scripts/lib/campaign-status/refresh.ts` (new: `stateFingerprint`, `buildRefreshBatch`, `evaluateStale`, `hookDecision`)
- `scripts/lib/campaign-status/refresh.test.ts` (new)
- `scripts/lib/campaign-status/data.ts` (add `datasetDocId`/store-path constants beside `STATUS_DATASET_IDS`; row JSON helper; overview gains `state_changed_at` and `refreshed_at` only if `last_activity_at`/`generated_at` do not already cover them)
- `scripts/lib/campaign-status/data.test.ts` (new columns, if any)
- `scripts/lib/build/claude-plugin-runtime.ts` (register the `Stop` hook beside SessionStart; update the "only hook" comments and `claudePluginRuntimeErrors`)
- `scripts/lib/build/claude-plugin-runtime.test.ts` (Stop entry present, command names the script, SessionStart unchanged)
- `scripts/checks/hooks.check.ts` (comment text only: still rejects `PreToolUse`; add a fixture case that a `Stop` entry passes)
- `scripts/verify.hooks.test.ts` (Stop accepted, PreToolUse still rejected)
- `templates/status-dashboard/index.html` (loaders for store sources, freshness line, `bh-template-version` +1 over the value on `main` at implement time)
- `scripts/lib/campaign-status/dashboard-template.test.ts` (version pin, loader and freshness-line tests)
- `src/references/status-page.md` (rewrite the Claude Code refresh procedure; coverage rows)
- `src/references/checkpoint-protocol.md` (Write order step 5 names the hook and the two commands)
- `src/references/blackhole-state.md` (row for `.blackhole/.tmp/status-refresh.json`; `status-artifact.json` unchanged)
- `documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md` (amendment entry; no new ADR number claimed, so no number collision)
- `documentation/decisions/ADR-052-campaign-dashboard-state.md` (one Consequences line: datasets are store documents, refresh is hook-enforced)
- Generated, never hand-edited: all generated dist trees per `scripts/lib/build/targets.ts` (includes `plugins/blackhole-claude/hooks/hooks.json`, `plugins/*/templates/status-dashboard/index.html`, compiled `references/status-page.md`).
- Not touched: `scripts/campaign-status.ts` (keeps `--data`, `--json`, `--html`; `--data` keeps writing row files for the fixture and `--html` paths), `status-probe.ts`, `status-artifact.json` shape, `contributor-contract.json` (absent in this repo, so no owner-gated path exists; the PR is not `needs-owner`).

## Documentation Impact
- `src/references/status-page.md`, `checkpoint-protocol.md`, `blackhole-state.md`: the refresh procedure and the scratch file (companion docs of the Touch-Paths).
- `documentation/decisions/ADR-065` amendment and `ADR-052` consequence line; neither changes its `documentation/decisions/INDEX.md` row (summary text stays true: ADR-065's "no blocking PreToolUse guard" holds). If the implementer finds the INDEX summary now misleading, update that row in sorted position.
- `documentation/INDEX.md` row for this plan is regenerated at carry time from the staged plan's `summary` frontmatter (ADR-031); no manual row.
- Search-before-write: no new `documentation/` file beyond the carried plan.

## Critical Files
- `scripts/lib/build/claude-plugin-runtime.ts`
- `scripts/checks/hooks.check.ts`
- `templates/status-dashboard/index.html`
- `src/references/status-page.md`
- `documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md`

## Codebase Conventions
- Hooks: ADR-065. Only `SessionStart` (plugin-root export) is registered today by `withSessionStartExport`/`finalizeClaudePluginBundle` (`claude-plugin-runtime.ts:118,134`); `hooks.check.ts` rejects a registered `PreToolUse` (any case) and the two retired validators. The hook command must resolve the script through `${CLAUDE_PLUGIN_ROOT}` (the SessionStart export is not guaranteed to have run), be strict POSIX like `SESSION_START_EXPORT_COMMAND`, and always `exit 0` itself; blocking is expressed only as the JSON `{"decision":"block","reason":...}` on stdout.
- Runtime scripts ship in the Claude bundle only if some compiled markdown invokes them as `bun run scripts/<x>.ts` (`listRuntimeScriptEntrypoints`, `claude-plugin-runtime.ts:56`); `status-page.md` must therefore cite `bun run scripts/status-refresh.ts ...`, or the hook points at a script the bundle lacks.
- A script's own command string: follow `STATUS_COMMAND` in `scripts/lib/campaign-status/cli.ts:12` (absolute path from `import.meta.dir`), so the block reason prints a runnable command from any cwd.
- Small CLI + pure lib + test: `scripts/status-probe.ts` and its test; flags via `scripts/lib/argv-flags.ts` (`parseFlags`, `unknownFlagKeys`); JSON reads via `readJsonFile` (`scripts/lib/fs.ts`); atomic write `.tmp` + rename (`status-probe.ts` end of `main`). Do not write a second argv parser or atomic-write helper (V-INT-02).
- Datasets: `STATUS_DATASET_IDS`, `buildStatusData`, `writeStatusData` (`data.ts`); `batch` reuses `buildStatusData`, never recomputes counts. One `StatusReport` feeds every renderer (ADR-052).
- Dataset documents (`datasets/<id>`) shape and `updated`/`edit` stamps: `status-page.md` first-publish step 3; `files/index.html` text and `dash/meta` shapes likewise. Preserve the hand-edit merge rule (template sha256) for `files/index.html`.
- `ArtifactData` facts the code encodes (read from the live tool schema): `batch` takes at most 50 writes and 1 MiB; each write takes `file_path` (local JSON) or inline `data`; every write to an existing document needs `if_version`, creation omits it; a document holds at most 256 KB; `list`/`get` accept `out_dir` and save one JSON file per document at `<out_dir>/<collection>/<doc_id>.json` carrying `version`.
- Data type page rules that bind the template: scripts run once, `dash.loader(id, {description, fn})` is declared at top level, text goes in with `textContent` only (existing test "writes values with textContent only"), drawings show `—` when status is not `ok`.
- Template version: `<meta name="bh-template-version">` is 10 on `main` at the plan base; issue #1680's plan bumps it to 11. Bump by one over whatever `main` holds when the implementer rebases; never hard-code the number in an AC (read it live, assert `previous + 1`).
- Tests: `bun test <file>` per scoped file; `bun run build` twice (second run no diff); `bun run verify`. Never the full `bun test` suite.
- Comment discipline: rationale once at the definition (the fingerprint inputs list, the fail-open rule), no issue numbers in source comments.

## Database/API Schema Changes
Dashboard store (the Data artifact's database), baselines the code must emit exactly:

| Document | Shape | Writer |
|---|---|---|
| `data/status/<id>/all`, one per `STATUS_DATASET_IDS` id | `{rows: "<JSON array text of the dataset rows>", n: <row count>, at: "<ISO UTC>"}` (size guard: refuse above 240 KB) | `status-refresh.ts batch` output only |
| `datasets/<id>` | `{title, description, source: {kind: "store", path: "data/status/<id>/all"}, updated: {at, by: "claude"}, edit: {via: "claude", at}}` | same batch; `set` (replaces the old `kind: "file"` source) |
| `files/index.html` | `{text}` | only when `template_version` differs, merge rule unchanged |
| `dash/meta` | `{title}` | unchanged |

Local file `.blackhole/.tmp/status-refresh.json`: `{state_fingerprint, refreshed_at, template_version, pending: null | {emitted_at, state_fingerprint, batch_sha256}}`. `batch` writes `pending`; `confirm` promotes it to the top-level fields and clears `pending`; a `pending` that is never confirmed keeps the hook firing. No `if_version` is ever invented: versions come from the `list` output files, a document absent from the listing is created without one.

Hook contract: stdin is the Stop payload `{stop_hook_active?: boolean, ...}`; stdout either empty (allow) or `{"decision":"block","reason":"<text naming the two commands>"}`; exit 0 in every case. Skipped (allow, silent): no `.blackhole/status-artifact.json`, `kind` not `data`, `status_page.enabled` false, fingerprint equal. Allow with one stderr warning: `stop_hook_active` true while still stale, or any internal error (fail open).

Fingerprint inputs (one list, defined once in `refresh.ts`): `queue.json`, `findings-ledger.json`, `owner-decisions.json`, `pending-decisions.json`, `campaign-checkpoint.md`, `config.json`, `run-context.json`. Excluded by design: `status-artifact.json`, `.tmp/`, `pace-log.jsonl`, `usage-history.jsonl`, `worker-context.json` (budget and worker panels may lag until the next state change; stated in `status-page.md`).

## UI Interpretation Gate

### Owner said
"3. **Freshness visible on the page.** Show \"state changed N min ago, page refreshed M min ago\" so a stale page is obvious to the reader." (issue #1681, the only UI-facing requirement; no comments)

### I interpreted
Mockup of the header meta line (today: `<campaign> · <state> · updated <age>`):

```
today:  blackhole · running · updated 4 min ago
after:  blackhole · running · state changed 4 min ago · page refreshed 1 min ago
lagging (refresh older than 30 min while running, text tinted warn):
        blackhole · running · state changed 4 min ago · page refreshed 52 min ago
```
Both ages are computed in the reader's browser from `overview.last_activity_at` and `overview.generated_at` (no new column unless a test shows one is missing). The existing STALE banner (2 h without a state write) is unchanged. The page cannot see state changes after its last refresh; the Stop hook is what prevents that gap.

### Open ambiguities
[NEEDS CLARIFICATION: the issue asks the page to show "state changed N min ago" but a refreshed page can only know the state time as of its last refresh. Proposed technical choice: show state-time-at-refresh next to refresh age and tint the refresh age after 30 minutes while the run is `running`; do not add a polling/heartbeat dataset (YAGNI). Confirm 30 minutes, or name another threshold.]

## Execution Strategy & Stop Conditions
- Task 1 is a live spike on a scratch document in the stored dashboard (`data/_bh_spike/probe/all`, deleted afterwards): if a `dash.loader` does not receive the store document's fields, switch to the one-document-per-row design in the chosen-design table (chunked batches of at most 50, deletes recorded in `status-refresh.json`) and amend this plan's Scope Amendments before coding; if neither store layout renders on the Data page, stop and return the issue blocked naming the failed probe. Do not fall back to uploads.
- If `ArtifactData` accepts a `set` on an existing document without `if_version`, still send `if_version` when the listing has it (concurrent-edit protection), and drop the `list` step only in a follow-up issue.
- If a stored dataset exceeds 240 KB, abort `batch` with a clear error, never truncate rows silently.
- If the Stop hook's blocking JSON is not honoured by Claude Code (verify against the harness docs or a live session in Task 1), stop and fall back to `exit 2` + stderr in the same script, recorded in the ADR amendment.
- If any compiled doc grows past a content-gate budget (`scripts/checks/content-gates.check.ts`), move prose out of `status-page.md` rather than raising a budget.
- If the two `bun run build` runs differ, stop and report; never hand-edit generated trees.
- If the hook fires on a non-campaign session in the same repo during testing, tighten the inert conditions before shipping; a hook that blocks unrelated sessions aborts the change.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run the scoped baseline `bun test scripts/lib/campaign-status/data.test.ts scripts/lib/campaign-status/dashboard-template.test.ts scripts/verify.hooks.test.ts scripts/lib/build/claude-plugin-runtime.test.ts` on the plan base. — **AC**: pass/fail counts quoted in the completion evidence; failures present before any edit are reported, not fixed.
- [ ] **Spike (Task 1)**: with `ArtifactData`, write `data/_bh_spike/probe/all` `{rows:"[{\"a\":1}]"}` into the stored dashboard, add a throwaway `datasets/bh_spike` store source with a `dash.loader`, read `data/users/me/check` and `runs`; also check the Claude Code Stop-hook block contract. — **AC**: `.blackhole/.tmp/spike-1681.md` records for each of {loader runs on a store document, rows reach `dash.data`, Stop JSON block honoured} yes or no with the quoted tool output; the probe documents are deleted and `datasets/bh_spike` is gone (`ArtifactData list datasets` shows no `bh_spike`).
- [ ] **Write failing tests for the lib**: `refresh.test.ts` covering (a) `stateFingerprint` equal on identical files, different after a `queue.json` byte change, equal after writes to every excluded file; (b) `buildRefreshBatch` with a version map: existing docs carry `if_version`, absent docs carry none, `datasets/<id>` documents are `store` sources, `files/index.html` write appears only when the template version differs, more than 50 writes or a row document above 240 KB throws; (c) `evaluateStale`/`hookDecision` table: no artifact file, `status_page.enabled` false, fingerprint equal, fingerprint differs (block with both commands in `reason`), `stop_hook_active` true and stale (allow plus warning), `pending` unconfirmed (block), malformed JSON (allow plus warning). — **AC**: `bun test scripts/lib/campaign-status/refresh.test.ts` fails before implementation for the expected reason (module missing), then passes; the block case asserts the exact `reason` text contains both command strings.
- [ ] **Implement `refresh.ts` and `status-refresh.ts`**: `batch --versions <out_dir> --out <path>` writes one batch file per 50 writes (normally one) plus per-write document files under `.blackhole/.tmp/status-batch/` and sets `pending`; `confirm` promotes it; `stale-check [--hook]` exits 0 clean, 1 stale on the terminal form, JSON block on the hook form. Reuse `buildStatusData`, `parseFlags`, `readJsonFile`, atomic write. — **AC**: `bun test scripts/status-refresh.test.ts scripts/lib/campaign-status/refresh.test.ts` passes; a subprocess test pipes `{"stop_hook_active":false}` on stdin against a fixture campaign dir whose fingerprint differs and asserts stdout parses to `{decision:"block"}` and exit code 0, then runs `batch` then `confirm` and re-runs the hook form and asserts empty stdout (the fixture test the issue requires, red-before-green recorded).
- [ ] **Register the Stop hook**: extend `claude-plugin-runtime.ts` (`withSessionStartExport` neighbour `withStopRefresh`; `finalizeClaudePluginBundle` writes both; `claudePluginRuntimeErrors` requires both). — **AC**: `bun test scripts/lib/build/claude-plugin-runtime.test.ts scripts/verify.hooks.test.ts` passes with new cases (hooks.json has `Stop` whose command contains `status-refresh.ts` and `stale-check --hook`, still has SessionStart, still has no `PreToolUse`); a fixture hooks.json with `PreToolUse` still fails V-NOGUARD-01.
- [ ] **Template**: store-source loaders for every dataset id (a top-level loop, one shared parse function), freshness meta line, version +1. — **AC**: `dashboard-template.test.ts` new tests pass: the loader chunk run with a stub document `{rows:"[{\"a\":1}]"}` returns `[{a:1}]` and with a malformed `rows` throws; the freshness chunk renders "state changed" and "page refreshed" text via `textContent` and adds the warn class at 31 minutes but not at 29; `grep -c 'name="bh-template-version"' templates/status-dashboard/index.html` is 1 and its content equals the `main` value plus one (computed at implement time via `git show origin/main:templates/status-dashboard/index.html`).
- [ ] **Docs**: rewrite the Claude Code branch of `status-page.md` § Refresh procedure to: (1) `bun run scripts/status-refresh.ts batch ...` after one `ArtifactData list` with `out_dir`, (2) one `ArtifactData batch` with `file_path` writes, (3) `bun run scripts/status-refresh.ts confirm`; delete the upload and blob-delete steps; document the one-time migration (legacy blob ids are printed by `batch`, left in place unless the owner asks); amend `checkpoint-protocol.md` step 5; add the scratch file row to `blackhole-state.md`; add the ADR-065 amendment and the ADR-052 consequence line. — **AC**: `grep -c '"kind": "file"\|asset: true\|action: "delete"' src/references/status-page.md` is 0 inside the Claude Code block; `grep -n 'status-refresh.ts' src/references/status-page.md src/references/checkpoint-protocol.md` has at least one hit each; `grep -n 'Stop' documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md` hits inside `## Post-acceptance amendments`; `bun run verify` exits 0.
- [ ] **Regenerate dist trees and prove migration**: `bun run build` twice; run `status-refresh.ts batch` against a fixture list output whose `datasets/*` documents are `kind: "file"` and whose stored `files/index.html` hash matches. — **AC**: second build leaves `git status --short` unchanged; every emitted `datasets/<id>` write is `kind: "store"`, carries `if_version`, and the printed legacy blob ids equal the fixture's `/_blob/<id>` ids.
- [ ] **Live proof on the real dashboard (implementer, owner dashboard)**: run the two-call refresh end to end once, then the hook form. — **AC**: the `ArtifactData batch` result reports applied, `data/users/me/check` reads `passed`, `bun run scripts/status-refresh.ts stale-check` exits 0 after `confirm` and exits 1 after touching `.blackhole/campaign-checkpoint.md`; tool outputs quoted in the PR body.
- [ ] **Verify Integrity**: scoped tests above plus `bun run verify`. — **AC**: all exit 0, output quoted; no file outside Touch-Paths and the generated trees modified.

## Sprint Contract
Per-task ACs above are the contract; the blanket "scoped tests and `bun run verify` pass" is the definition of done only for the Docs and Verify tasks. Out of scope (YAGNI): Cursor and local-file harnesses (their `--html` refresh is already one local call; a Cursor `stop` hook is a follow-up issue if wanted), forge-derived staleness (PR CI changes are not local state, so a PR-only change waits for the next state write), a heartbeat dataset, deleting legacy blobs automatically.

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
