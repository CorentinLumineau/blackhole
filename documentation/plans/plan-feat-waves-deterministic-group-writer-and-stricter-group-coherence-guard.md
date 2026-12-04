---
type: plan
summary: "Deterministic group_* writer script and stricter queue group coherence guard (issue 1952)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1952"
created: 2026-12-04
last_updated: 2026-12-04
---

# Plan: deterministic group_* writer and stricter group coherence guard (#1952)

## Objective

Move the derivation of `group_id` / `group_lead` / `group_members` from orchestrator prose in `src/references/queue-dag.md` into a `scripts/record-group.ts` step that writes them through `installStateFile`, and close two gaps in `groupError` (`scripts/lib/state-write-guard.ts:97`): it skips entries with no group fields and unchanged entries, and compares only `group_id` across members.

## Touch-Paths

- `scripts/record-group.ts` (new CLI, mirrors `scripts/record-route.ts`) and `scripts/record-group.test.ts`
- `scripts/lib/record-group.ts` (new pure planner, mirrors `scripts/lib/record-route.ts`) and `scripts/lib/record-group.test.ts`
- `scripts/lib/state-write-guard.ts` and `scripts/lib/state-write-guard.test.ts`
- `src/references/queue-dag.md` (§ Per-issue fields `group_*` rows and the group-write step), plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/blackhole-state.md` only if it restates the guard's refusal list (a one-line add), same dist clause

Not touched: `scripts/lib/wave-group.ts` (`proposeGroups` already sets lead = lowest member), `scripts/lib/wave-receipt.ts`, `scripts/lib/wave-plan.ts`.

## Documentation Impact

`src/references/queue-dag.md` (`group_*` rows, lines 92-94 on origin/main, say "Written on every member from an accepted wave receipt's unit `members`" with no named step): name `scripts/record-group.ts` as the writer and state the new guard refusals. Verify (grep) whether `blackhole-state.md` § Write protocol lists the guard refusals; add one bullet if so.

## Codebase Conventions

- V-INT-02, reuse: `installStateFile` (snapshot, `.tmp`, validate, atomic `mv`), `readReceiptFile`, `unitKeys`, `campaignRepo` (`scripts/lib/wave-receipt.ts`), `parseFlags`/`unknownFlagKeys` (`scripts/lib/argv-flags.ts`), `readJsonFile` (`scripts/lib/fs.ts`). No new JSON read/write helper and no hand-rolled argv parser (V-ARGV-01).
- Script/lib split follows `scripts/record-route.ts` + `scripts/lib/record-route.ts`: lib exports a pure `planRecordGroup(...)` returning `{ok:false,reason} | {ok:true, ...}`, the CLI does file I/O only. Exit 0 written or already written (idempotent, nothing written), 1 refused, 2 bad usage. Usage line pins `bun run --cwd <plugin root>` (V-CWDPIN-01); docs invoke it by source path `scripts/record-group.ts`, never a `package.json` alias (V-INVOKE-01).
- The orchestrator stays sole writer of `queue.json` (`blackhole-state.md` § Single-writer invariant); the script is invoked by the orchestrator, never by a worker.
- Tests are `bun:test` beside the source, using the temp-dir helpers and the `describe('validateStateWrite — queue group coherence')` fixtures at `state-write-guard.test.ts:786` (`makeTempDir`, `check`, `refusal`). Do not run them locally; CI verifies.
- Data-structure orientation (Step 6): `QueueIssue.group_*` keyed by issue-number string in `queue.issues`; receipt unit `members` is a number[] on a unit whose `id` is the lead key (`repo#N`, `scripts/lib/wave-plan.ts:20,133`); resolve a member's key through `unitKeys(campaignDir, N, receipt)`, never string-concatenate.
- No issue/PR numbers in source comments (V-DOC-06); one canonical rationale at `groupError`, referenced by name elsewhere (V-DOC-05).

## Task Steps

### T1. Stricter group coherence guard (`scripts/lib/state-write-guard.ts`)

Rework `groupError` so cross-member coherence is judged on the written queue, not only on changed entries.

1. Drop the "all group fields absent" and "unchanged against live" early-continues for the cross-member leg. Keep per-entry shape checks (all-or-none, string id, 2+ unique positive members, lead among them) for entries that carry any group field, now regardless of whether they changed (group fields were never written before this rule, so no legacy queue needs the exemption; remove the "stays writable" sentence from the doc comment).
2. Dangling membership: for every entry carrying a group, each `m` in `group_members` must exist with the same `group_id`. An ungrouped or id-less member now fails because the other members are no longer skipped as unchanged. Refusal text keeps the `member #M carries group_id ...` shape of the existing tests.
3. Divergence: every member of the group must carry `group_lead` and `group_members` deep-equal to the entry's own, not just `group_id`. New refusal: `member #M carries group_lead X / group_members [...] that differ from #N's`.
4. Non-lead in-flight binding (issue's "past `receiptBindingError`"): in `receiptBindingError`'s `holds()`, when the entry has no unit of its own, accept it if its `group_lead` names an entry whose receipt unit (via `unitKeys`) lists this issue in `members` and `group_members` equals that unit's `members`. A member absent from every unit's `members` is still refused.

AC (machine-verifiable, state-write-guard.test.ts, new cases in the `queue group coherence` block):
- **AC1.1**: queue `{11: grouped(11,[11,12]), 12: {}}` where 11 is unchanged vs live (live identical) is refused with `member #12 carries group_id undefined`. Dissolve case: live both grouped, candidate clears 12 only, refused.
- **AC1.2**: `{11: {...g}, 12: {...g, group_lead: 12}}` and `{...g, group_members:[11,12,13]}` on 12 are each refused with a message naming `group_lead` / `group_members` and `#12`.
- **AC1.3**: two-member coherent group with receipt holding unit `repo#11` `members:[11,12]` lets issue 12 turn `in-flight` (installs); the same write with 12 absent from `members` is refused with `turns in-flight without the wave receipt`.
- **AC1.4**: existing group tests (`state-write-guard.test.ts:786-845`) are updated only where the removed unchanged-skip changes their expectation (the "legacy group_id unchanged" case near line 841 becomes a refusal or is deleted with a stated reason); all others unchanged.

### T2. Deterministic writer (`scripts/lib/record-group.ts`, `scripts/record-group.ts`)

1. `planRecordGroup({ queue, receipt, campaignDir })`: for every receipt unit with `members.length >= 2`, set `group_id` (`grp-<lead>`, the convention in the existing test fixtures), `group_lead` = lowest member, `group_members` = sorted members on every member's queue entry. Refuse when a member is missing from the queue, when the receipt unit key does not resolve (`unitKeys`), or when `readReceiptFile` fails. Units without `members` and singletons are left untouched (no group fields). Idempotent: if every entry already carries the planned values return `{ok:true, written:false}`.
2. CLI: `--campaign-dir <abs .blackhole>` (receipt read from `<dir>/wave-receipt.json`, `RECEIPT_FILE`), writes via `installStateFile({ livePath: queue.json, archiveDir, content, entityKey: 'issues' })`; on refusal exits 1 with the guard's reason and leaves queue.json untouched. Prints `{"grouped":[{"lead":N,"members":[...]}],"written":bool}`.

AC:
- **AC2.1** (lib test): a receipt with one unit `repo#11` `members:[11,12]` over a queue of 11 and 12 yields both entries with `group_id: 'grp-11'`, `group_lead: 11`, `group_members: [11,12]`; a second run returns `written:false`.
- **AC2.2** (CLI test, temp dir): the script installs through the guard for the same fixture, exit 0, queue.json on disk carries the fields on both members, an `archive/queue-*.json` snapshot exists; with a tampered receipt (`receipt_id` mismatch) it exits 1 and queue.json is byte-identical.
- **AC2.3** (lib test): unit member #99 not in the queue is refused with a reason naming #99; a singleton unit writes no group fields.

### T3. Docs (`src/references/queue-dag.md`)

Replace the unnamed derivation prose in the `group_id`/`group_lead`/`group_members` rows with: written by `bun run scripts/record-group.ts --campaign-dir <dir>` after `wave-plan.ts check` accepts the proposal and before the group's lead is dispatched; add the guard's two new refusals (dangling `group_members`, divergent `group_lead`/`group_members`) and the non-lead in-flight rule.

AC:
- **AC3.1**: `grep -c "scripts/record-group.ts" src/references/queue-dag.md` is at least 1, and the file no longer contains the sentence "Written by the grouping engine; not written in this release" (already absent on origin/main; verify).
- **AC3.2**: `bun run build` produces dist trees with no diff beyond the expected regeneration; V-INVOKE-01 / V-CWDPIN-01 checks in CI pass for the new invocation line.

## Execution Notes

- Order: T1 test-first (red), T1 code, T2 test-first, T2 code, T3. Commit tests before code per TDD.
- Verification is CI only (`ci-first-verification`): push once and read the job logs.
- Scope-overstep: no edit to `wave-group.ts`, `wave-receipt.ts` or `wave-plan.ts`; if the non-lead binding needs a receipt helper, add it as a small exported function in `wave-receipt.ts` and amend Touch-Paths first.

## Quality Gate Notes

- Pareto: Gain 6, Effort 3, Priority 48 (>= 30, passes).
- Size estimate: S/M, roughly 4 source files, 4 test files, 1 doc.
- Touch-path SSOT companion check: a new `.ts` script under `scripts/` may need registration in a scripts/checks table (e.g. a `TARGET_SCRIPTS`/script inventory in `scripts/lib/build/` or `AGENTS.md`); the implementer greps for how `record-route.ts` is registered and mirrors it, amending Touch-Paths.
