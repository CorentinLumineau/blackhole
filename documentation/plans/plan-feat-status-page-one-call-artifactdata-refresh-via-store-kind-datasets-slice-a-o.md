---
type: plan
summary: "Plan for issue 1927 (slice A of 1681): status page datasets become store documents so a Claude Code refresh is one ArtifactData batch with no asset uploads or deletes"
status: archived
outcome: implemented
review_trigger: "on issue-close #1927"
created: 2026-12-03
last_updated: 2026-12-03
related: [documentation/decisions/ADR-052-campaign-dashboard-state.md]
---

# Plan - Issue #1927: one-call ArtifactData status refresh via store-kind datasets (slice A of #1681)

## Objective
Make the Claude Code status-page refresh one `ArtifactData` batch with no asset uploads and no blob deletes. This is slice A of the approved split of #1681 (autonomy.mode full, recorded in owner-decisions.json; chain A #1927 -> B #1928 freshness display -> C #1929 stale-check gate). Not in this slice: the freshness line (#1928), `--stale-check` (#1929), and the turn-end hook (#1732, parked until #1496): nothing under `templates/hooks/**`, `claude-plugin-runtime.ts` or `hooks.check.ts` changes here. Design derives from the parent plan `.blackhole/plans/issue-1681.md` (r2, critic 9/9 resolved) with its freshness task removed and line references re-pinned to the new base.

Pareto: Gain 5, Effort 4, Priority 5 x 7 = 35 (>= 30, proceed).

Acceptance (child issue):
1. A refresh is one `ArtifactData` batch write; no `Artifact` asset uploads or deletes (two read-only `list` calls beforehand pin versions).
2. Existing dashboards migrate on their next refresh (template version bump; legacy blobs left inert).
3. `--db-batch` limits fail loud: a doc over 240 KB, more than 50 writes, or summed doc bytes over ~1,000,000 exit 1.

### Design (no design route; choices carried from the parent plan)
| Decision | Chosen | Strongest alternative and why not |
|---|---|---|
| Row storage | One store document per dataset, `data/team/status-rows/<id>` with `{rows: "<JSON array text>", n, at}`; `datasets/<id>.source = {kind:"store", path:"data/team/status-rows/<id>"}` (even path = one row); a `dash.loader` per id parses `rows`. 12 data writes, atomic, no deletes ever | One document per row (`.../<id>/r0001`): native rows, but a shrinking board needs a delete per leftover row and a 150-card board overruns the 50-write batch cap |
| Where the batch comes from | New mode `campaign-status.ts --db-batch <dir> [--versions <dir>]` beside `--data`, from the same `buildStatusData` | A new script: `campaign-status.ts` already owns the report; the mode only adds a writer next to `writeStatusData` |
| Versions | The orchestrator runs `ArtifactData list` with `out_dir` for `datasets` and `data/team/status-rows`; `--versions` reads those files; a doc absent there is created with no `if_version` | Persist versions locally: stale after a human edit, silent overwrite risk |
| Changed datasets only | `datasets/<id>` is written when absent or its stored source differs from the store path (steady state: 12 row writes). If the Task 2 spike shows the Sources panel reads `datasets/<id>.updated`, `datasets/<id>` is instead written every refresh with a fresh `updated.at` (24 writes, still <= 50 with the `files/index.html` write). Row docs are always written | Diff row hashes per dataset: more state for no saving at 12 small writes |
| `--data` path | Kept: `buildDbBatch` reuses `writeStatusData` to emit the per-dataset row files into `<dir>/rows/`, and wraps each into its store doc, so `--data` keeps a live consumer and no parallel path is added (V-PAT-05, V-INT-02) | Remove `--data`: larger diff touching every doc that cites it, no gain |
| Stale dataset ids | Docs `datasets/<id>` for ids not in `STATUS_DATASET_IDS` are left inert: the batch never deletes, consistent with the no-delete acceptance | A doc delete step per stale id: needs a listing diff and breaks the one-shape batch |

## Touch-Paths
Line numbers are at `plan_base_commit`; re-read at implement time.
- `scripts/lib/campaign-status/data.ts:75,93` (`buildStatusData` reused unchanged; `writeStatusData` reused as the row-file writer, unchanged; add `STATUS_ROWS_COLLECTION`, `statusRowPath(id)`, `buildDbBatch(report, versions)`, `writeDbBatch(dir, report, versions)`)
- `scripts/lib/campaign-status/data.test.ts` (batch shape tests)
- `scripts/lib/campaign-status/data-fixture.ts` (only if the batch tests need more fixture rows)
- `scripts/lib/campaign-status/cli.ts:16,45-124` (`--db-batch <dir>`, `--versions <dir>`; USAGE string at `:16`; mutual exclusion beside `:118`; keep the `--data requires a directory` error form at `:66`)
- `scripts/lib/campaign-status/types.ts:210,219` (`StatusMode` gains `'db-batch'`; `StatusArgs` gains `dbBatchDir`, `versionsDir`)
- `scripts/campaign-status.ts:517,551-559` (destructure the new args; the guard at `:551` gains `|| mode === 'db-batch'`; dispatch next to the `data` branch at `:558`)
- `scripts/campaign-status.test.ts` (parse + subprocess fixture)
- `templates/status-dashboard/index.html:2,196` (12 literal top-level `dash.loader` calls sharing one parse function; `bh-template-version` +1 over the value on `main` when implemented, 11 at the plan base)
- `scripts/lib/campaign-status/dashboard-template.test.ts:27,78-82` (version pin, loader tests, `used` datasets still equal `STATUS_DATASET_IDS`)
- `src/references/status-page.md:6,97,127,146` (intro line 6 and Refresh procedure Claude Code branch, lines ~90-175)
- `src/references/checkpoint-protocol.md:33` (step 5 command text)
- `src/references/claude-code-native.md:189` (Turn-end step command text)
- `src/references/coordinator-dashboard.md:62,88-94,181-182` (line 62 mutual-exclusion list gains `--db-batch`; mode list; refresh table rows)
- `src/references/config-template.md:96-97` (`campaign_scope.entries` and `status_page.enabled` rows name the command)
- Generated, never hand-edited: all generated dist trees per `scripts/lib/build/targets.ts`.
- Not touched: `templates/hooks/**`, `scripts/lib/build/claude-plugin-runtime.ts`, `scripts/checks/hooks.check.ts`, `status-probe.ts`, `status-artifact.json` shape, `STATUS_DATASET_IDS` membership, the `.cd-meta` header line (slice B).

## Documentation Impact
`status-page.md` (lines 6, 97, 127, 146), `checkpoint-protocol.md`, `claude-code-native.md`, `coordinator-dashboard.md`, `config-template.md` (command text). `ARCHITECTURE.md`/ADR unchanged: ADR-052's one-`StatusReport` rule holds. No new `documentation/` file beyond the carried plan (search-before-write: considered, none exists for this concern). The root INDEX row is regenerated at carry time from the staged plan's `summary`.

## Critical Files
- `scripts/lib/campaign-status/data.ts`
- `templates/status-dashboard/index.html`
- `src/references/status-page.md`
- `scripts/lib/campaign-status/cli.ts`

## Codebase Conventions
- One `StatusReport` feeds every renderer (`buildStatusData`, `data.ts:75`); the batch mode never recomputes counts.
- CLI parsing is the hand loop in `cli.ts:45-124` plus `parseFlags` elsewhere; add flags in the same loop style. Atomic writes: `.tmp` + rename as `writeStatusData` (`data.ts:93`). No second helper (V-INT-02).
- `ArtifactData batch` (live tool schema): at most 50 writes and 1 MiB per batch (each doc addressed once); entries `{op, collection, doc_id, data | file_path, if_version}`; an existing doc needs `if_version`, a new one omits it; `list` with `out_dir` saves `<out_dir>/<collection>/<doc_id>.json` carrying `version`. The emitted `writes.json` therefore uses `file_path` entries pointing at per-doc JSON files in `<dir>/docs/`; the orchestrator passes the array as `writes` unchanged.
- Data-page rules binding the template: `dash.loader(id, {description, fn})` declared as 12 literal top-level calls sharing one parse function (a loop-declared loader may not register and is invisible to the literal-id scan in `dashboard-template.test.ts`; the Task 2 spike declares loaders exactly this way), `textContent` only (existing test "writes values with textContent only"), `—` shown when status is not `ok`.
- Template version: never hard-code in an AC; assert the `main` value + 1 read at implement time (`git show origin/main:templates/status-dashboard/index.html`). Slice B (#1928) bumps it again after this lands.
- Playbook invocation rule (V-INVOKE-01): docs cite `bun run scripts/campaign-status.ts --db-batch ...`, never a package alias. Comment discipline: rationale once at the definition, no issue numbers in source comments.
- Ruling R-006 (`product-principles.md`, active): no visual change in this slice, so no conflict. rulings_revision 8.

## Database/API Schema Changes
Dashboard store (baseline the code emits exactly):

| Document | Shape | Written when |
|---|---|---|
| `data/team/status-rows/<id>` for each `STATUS_DATASET_IDS` id | `{rows: "<JSON array text>", n: <count>, at: "<generated_at>"}`; batch build throws above 240 KB per doc and when the summed `file_path` bytes exceed ~1 MiB (1,000,000 bytes) | every refresh |
| `datasets/<id>` | `{title, description, source: {kind: "store", path: "data/team/status-rows/<id>"}, updated: {at, by: "claude"}, edit: {via: "claude", at}}`, `set` (replaces a legacy `kind: "file"` source) | absent, stored source differs, or (if the spike finds Sources reads `updated`) every refresh |
| `files/index.html` | `{text}` | only on template version change; existing sha256 hand-edit merge rule unchanged |

CLI: `bun run scripts/campaign-status.ts --db-batch <dir> [--versions <dir>] [--no-gh]` writes `<dir>/writes.json` (array of `{op:"set", collection, doc_id, file_path, if_version?}`, at most 50) and `<dir>/docs/<collection-id>.json`, prints `<dir>/writes.json`. Exits 1 with a message when over 50 writes, a doc is over 240 KB, or the summed doc bytes exceed ~1 MiB. `--versions <dir>` is the `ArtifactData list` `out_dir` root; the parsed map shape is `{docs: {"<collection>/<doc_id>": {version: <n>, sourcePath: "<out_dir>/<collection>/<doc_id>.json"}}}`, with `datasets/<id>` also exposing the stored `source` read from that file. Mutually exclusive with `--json`, `--html`, `--data`; `--versions` requires `--db-batch`. `--data` and `--html` unchanged; `--db-batch` reuses `writeStatusData` for its row files.

Migration: on a dashboard whose stored datasets are `kind: "file"`, the same batch `set`s them to store sources (versions from the listing). Old `/_blob/<id>` assets are left in place and inert; the procedure prints no delete step. `status-artifact.json` unchanged.

## Dependency Blast-Radius
| Consumer | Classification | Note | verification |
|---|---|---|---|
| `scripts/lib/campaign-status/cli.ts:45` `parseStatusArgs` / `types.ts:219` `StatusArgs` | TRANSPARENT | new optional fields, new mode | reasoned: additive; tests in `data.test.ts` and `campaign-status.test.ts` parse every existing flag set |
| `scripts/campaign-status.ts:551` mode dispatch | TRANSPARENT | one more branch | reasoned: `mode === 'data'` branch untouched |
| `scripts/checks/status-coverage.check.ts:6` (`STATUS_DATASET_IDS`) | TRANSPARENT | id list unchanged | reasoned: no id added |
| `scripts/lib/campaign-status/dashboard-template.test.ts:78-82` | BREAKING (test) | template loaders and version pin change | reasoned: updated in the same task; `used` datasets must still equal `STATUS_DATASET_IDS` |
| compiled `plugins/*/templates/status-dashboard/index.html` | TRANSPARENT | generated | reasoned: regenerated by `bun run build` |
| `scripts/verify.playbook-invocation.test.ts` | TRANSPARENT | only fixtures of `--data` prose | reasoned: `--db-batch` prose follows the same source-path form |
| Slices #1928 and #1929 | TRANSPARENT | build on this slice's template and CLI | reasoned: they rebase on the merged slice; no shared edit in this one |

No `executed:` row: baseline runs wait for implement time (low memory at plan time, and workers never run tests locally per the CI-first rule); the implementer supplies the post-change `executed:` proof `V-INT-05` requires.

## Execution Strategy & Stop Conditions
- Dashboard access: `.blackhole/status-artifact.json` `last_probe.ok` was `false` when the parent plan was written, so the stored dashboard is NOT written by this issue and `status-artifact.json` is NOT re-pointed. The implementer creates a scratch artifact from the Artifact tool's Data type (`quickstart` then publish with the type) and runs the spike and the live proof on it. If the scratch artifact cannot be created, stop and return the issue blocked naming the failure; never write the unreachable stored page.
- Task 2 is a live spike on a scratch doc in the scratch artifact (`data/team/status-rows/_bh_spike`, deleted afterwards). If a `dash.loader` on a store source does not receive the document's fields, stop and return the issue blocked naming the failed probe; do not fall back to uploads and do not switch to one-document-per-row without amending this plan.
- If a stored dataset exceeds 240 KB, abort `--db-batch` with an error; never truncate rows.
- If the batch exceeds 50 writes, abort with an error; if that ever triggers on real data, stop and file a follow-up rather than splitting silently.
- If summed `file_path` bytes of a batch exceed ~1 MiB, abort `--db-batch` with an error; never split a refresh across batches silently.
- If any compiled doc passes a content-gate budget (`scripts/checks/content-gates.check.ts`), move prose out of `status-page.md` instead of raising a budget.
- If two `bun run build` runs differ, stop and report; never hand-edit generated trees.
- If the change would need a file under `templates/hooks/**` or a `Stop` hook, stop: that is #1732.
- If the change would touch the `.cd-meta` header line or add an age display, stop: that is #1928.

## Task Breakdown
- [ ] **TDD Baseline Verification**: scoped baseline `bun test scripts/lib/campaign-status/data.test.ts scripts/lib/campaign-status/dashboard-template.test.ts scripts/campaign-status.test.ts`, run in CI on the branch head (no local suite, `ci-first-verification.md`). — **AC**: pass/fail counts quoted in the completion evidence; pre-existing failures are reported, not fixed.
- [ ] **Spike** (scratch artifact, not the stored page; the implementer creates it via the Artifact tool's Data type): with `ArtifactData` write `data/team/status-rows/_bh_spike` `{rows:"[{\"a\":1}]"}`, add throwaway `datasets/bh_spike` (store source) with a literal top-level `dash.loader('bh_spike', {...})` call (the form the template will use), read `data/users/me/check` and `runs`, and check whether the Sources panel reads `datasets/<id>.updated`. — **AC**: `.blackhole/.tmp/spike-1927.md` names the scratch artifact URL and records "loader receives the store doc fields: yes/no", "rows reach dash.data: yes/no" and "Sources reads datasets/<id>.updated: yes/no" with quoted tool output; both probe docs are deleted (`ArtifactData list datasets` shows no `bh_spike`). `yes` on the last line selects the every-refresh `datasets/<id>` write.
- [ ] **Write failing lib tests** in `data.test.ts`: `buildDbBatch` with a versions map. — **AC**: tests fail first for the expected reason (export missing), then pass; they assert (a) one `data/team/status-rows/<id>` write per `STATUS_DATASET_IDS` id whose `rows` parses back to `buildStatusData(r)[id]`, (b) an id present in versions carries `if_version`, an absent id carries none, (c) `datasets/<id>` writes appear only when absent or the stored source is not the store path and always use `kind: "store"`, (d) a 241 KB doc, a result over 50 writes, and a set of docs each under 240 KB whose summed `file_path` bytes exceed ~1 MiB each throw, (e) `buildDbBatch` produces its row files through `writeStatusData` (the `<dir>/rows/<id>.json` files exist and equal `buildStatusData(r)[id]`).
- [ ] **Implement `--db-batch`** in `data.ts`, `cli.ts`, `types.ts`, `campaign-status.ts`. — **AC**: `bun test scripts/lib/campaign-status/data.test.ts scripts/campaign-status.test.ts` passes; new cases: `parseStatusArgs(['--db-batch','d'])` selects the mode, `--db-batch` with `--json`/`--html`/`--data` throws `/only one of/`, `--versions` without `--db-batch` throws, `--db-batch` passes the `campaign-status.ts:551` guard (`report.alerts` go to stderr), a subprocess run on a fixture campaign dir prints `<dir>/writes.json` and every `file_path` in it exists.
- [ ] **Template**: 12 literal top-level `dash.loader('<id>', {...})` calls sharing one parse function (no loop), version +1. — **AC**: `dashboard-template.test.ts` passes with new cases: the literal-id scan finds all 12 loaders and their set equals `STATUS_DATASET_IDS`; a loader chunk fed `{rows:"[{\"a\":1}]"}` returns `[{a:1}]` and throws on malformed `rows`; `grep -c 'name="bh-template-version"' templates/status-dashboard/index.html` is 1 and its content equals the `origin/main` value plus 1 (computed at implement time).
- [ ] **Docs**: rewrite the Claude Code branch of `status-page.md` § Refresh procedure to: `--db-batch` (after two `ArtifactData list` calls with `out_dir`), one `ArtifactData batch` with the emitted `writes` (plus the `files/index.html` write on a template bump), no upload or blob-delete steps, migration note (legacy blobs left inert); update the command mentions in `checkpoint-protocol.md`, `claude-code-native.md`, `coordinator-dashboard.md`, `config-template.md`. — **AC**: `grep -c 'asset: true\|action: "delete"\|/_blob/' src/references/status-page.md` is 0 inside the Claude Code branch; `grep -n 'db-batch' src/references/status-page.md src/references/checkpoint-protocol.md src/references/claude-code-native.md src/references/coordinator-dashboard.md` has a hit in each; `bun run verify` exits 0; `git grep -n -e '--data' src/references` returns only lines that intentionally keep `--data` (the `coordinator-dashboard.md` mode list and mutual-exclusion line 62, and the status-page.md note that `--db-batch` reuses it); `coordinator-dashboard.md:62` names `--db-batch` in the exclusion list; `status-page.md:6` and `config-template.md:97` no longer describe `--data` as the Claude Code refresh command.
- [ ] **Regenerate dist trees**: `bun run build` twice. — **AC**: second run leaves `git status --short` unchanged.
- [ ] **Live proof (scratch artifact from Task 2, not the stored page)**: run the refresh once end to end against the scratch artifact, which carries the new template. — **AC**: the scratch artifact URL is quoted; the `ArtifactData batch` result reports applied with 0 asset uploads and 0 deletes, `data/users/me/check` reads `passed`, the page renders every panel; outputs quoted in the PR body. Migration of the owner's stored page happens on its first refresh once the owner restores access; this issue does not edit `status-artifact.json`.
- [ ] **Verify Integrity**: scoped tests plus `bun run verify` (CI on the pushed head is the evidence). — **AC**: CI job names and statuses quoted; no file outside Touch-Paths and generated trees modified.

## Sprint Contract
Per-task ACs are the contract. Out of scope (YAGNI, parked or sliced): freshness line (#1928), `--stale-check` gate (#1929), Stop/turn-end hook and fail-the-turn gate (#1732 after #1496), heartbeat dataset, automatic legacy-blob deletion, Cursor/local-file harness (`--html` is already one local call).

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
