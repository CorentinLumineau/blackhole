---
type: plan
summary: "initiative-design.ts --apply --activate installs initiatives.<id> through installStateFile (issue #2692)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2692"
created: 2026-12-22
last_updated: 2026-12-22
---

# Plan - Issue #2692: initiative-design --apply --activate installs an initiative through installStateFile

## Objective
`bun run scripts/initiative-design.ts --apply --activate --initiative <id>` writes the proposal into `queue.json` as `initiatives.<id>` (`status: active`, milestones `pending`, issues unclaimed) through `installStateFile` (snapshot, prune, guard), replacing consumer workarounds. Pareto: gain=4 effort=4 priority=28 (recorded campaign route R-00421 overrides the knee). Owner sign-off stays upstream (`askOrPark()`, `clarify-gates.md` § Initiative sign-off gate, `phase-handle.md` § Initiative design step): the CLI is only the sanctioned write after approval.

Recorded decisions: (1) `--apply --activate` needs an explicit `--initiative <id>`, exit 2 without it; (2) on an existing `initiatives.<id>` apply follows ADR-085's idempotent re-run rule: started milestones and their ids are kept, new milestones continue after the highest `M<k>`; (3) no sign-off logic in the CLI.

Assumptions (one line each): `--topic <t>` is optional, default the existing topic else the initiative id (the guard requires a non-empty `topic`, `state-write-guard.ts:189`); an unstarted `pending` milestone of an existing initiative is replaced by the fresh proposal (its issues are candidates again, `candidatesOf`), started ones stay verbatim; a proposal with a cycle, an over-budget milestone or no milestone is never applied (exit 1, queue untouched); an existing initiative with `status: done` is refused (exit 1) rather than silently reopened.

## Touch-Paths
- `scripts/lib/initiative-design.ts` (add pure `applyInitiative(queue, id, topic, proposal)`; no I/O)
- `scripts/lib/initiative-design.test.ts` (unit tests for `applyInitiative`)
- `scripts/initiative-design.ts` (`--apply`, `--activate`, `--topic` flags, `installStateFile` call, usage and exit codes)
- `scripts/initiative-design.test.ts` (CLI tests)
- `documentation/decisions/ADR-085-initiatives-in-queue-state.md` (CLI paragraph under `### Design step`, line ~66-79, plus one `## Post-acceptance amendments` bullet)
- `src/references/phase-handle.md` (§ Initiative design step: bash usage block, exit codes, sign-off bullet names the apply mode)
- `src/references/clarify-gates.md` (line ~94, "Approve and activate" option names `--apply --activate`)
- `src/references/phase-plan.md` (line ~115, one clause naming the apply mode)
- plus all generated dist trees per `scripts/lib/build/targets.ts`
- `documentation/plans/plan-initiative-design-apply-activate-installs-an-initiative-through-installstatefile.md` (this plan, carried from the staged manifest)

## Documentation Impact
ADR-085 (CLI paragraph + amendment), `phase-handle.md`, `clarify-gates.md`, `phase-plan.md` name the new mode. `queue-dag.md` `initiatives` row is unchanged (shape is not altered). No other `documentation/` doc lists the CLI flags.

## Codebase Conventions
- Writer pattern: `scripts/record-route.ts` builds the content in a pure `plan*` function, then `installStateFile({ livePath, archiveDir: <dir>/archive, content: JSON.stringify(x, null, 2) + '\n', entityKey: 'issues' })`; `!install.ok` -> stderr `... write refused: <reason>`, exit 1.
- `parseFlags`/`unknownFlagKeys` (`scripts/lib/argv-flags.ts`) with the allowed-key list extended; usage errors exit 2 via the existing `fail`.
- Queue guard facts: `initiativeError` (`state-write-guard.ts:180`) requires non-empty `topic`, valid `status`, non-empty `milestones`; the guard also refuses when origin is ahead (`staleTrackedStateReason`) and prunes snapshots to `BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION` (default 2, `resolveArchiveRetention`).
- Orientation check (issue #917): `isStarted(m, issues)` (`scripts/lib/initiative-design.ts:34`) is the started predicate; `designInitiative(issues, sizing, existing)` already continues ids after the highest existing `M<k>` (`first`, line ~140) so apply must pass the same `existing` it uses for design.

## Task Steps
Test first (red), then code.

1. Pure builder. In `scripts/lib/initiative-design.ts` add `applyInitiative(queue, id, topic, proposal): QueueJson`: new `initiatives[id]` = `{ topic: existing?.topic ?? topic, status: 'active', milestones: [...started existing milestones unchanged, ...proposal.milestones stripped to {id, issues, touch_paths, depends_on, pr: null, status: 'pending'}] }`. Never mutates the input; never touches `issues` entries (no claims).
   - **AC**: for a queue with no `initiatives`, the result holds `initiatives.<id>` with `status: 'active'`, every milestone `pending`, no `topic|priority|effort|unscored|budget` keys on milestones, and `issues` deep-equal to the input.
   - **Tests (red first)**: `scripts/lib/initiative-design.test.ts` -> `applyInitiative builds an active initiative with pending stripped milestones`; `applyInitiative keeps a started milestone verbatim and continues ids after the highest M<k>`; `applyInitiative drops an unstarted pending milestone in favour of the proposal`; `applyInitiative does not mutate its input or add initiative/milestone_id to issues`.
2. CLI flags and refusals. In `scripts/initiative-design.ts` accept `apply`, `activate`, `topic`. Usage rules (exit 2, nothing written): `--apply` without `--activate`, `--activate` without `--apply`, `--apply --activate` without a string `--initiative`, `--topic` given without `--apply`. Without `--apply` the script behaves exactly as today (`--initiative` still must exist; with `--apply` a new id is allowed). Update the usage string and the header comment's exit-code line.
   - **AC**: each listed usage error exits 2 and `queue.json` is byte-identical afterwards.
   - **Tests**: `scripts/initiative-design.test.ts` -> `--apply --activate without --initiative exits 2 and writes nothing`; `--apply without --activate exits 2`; `--activate without --apply exits 2`; `read-only mode is unchanged: no flags leaves queue.json byte-identical` (existing test stays green).
3. Apply via the guard. With `--apply --activate --initiative <id>`: run `designInitiative` as today (existing = that initiative's milestones, or `[]` when new); if `cycles` non-empty, any `budget.ok === false`, or `milestones` empty, print the proposal, write nothing, exit 1; if the existing initiative is `done`, stderr and exit 1; else `installStateFile({ livePath: queue.json, archiveDir: <dir>/archive, content, entityKey: 'issues' })`. Refused -> stderr `initiative-design: queue write refused: <reason>`, exit 1, queue untouched. Success -> stdout `{"applied":true,"initiative":"<id>","milestones":["M1",...]}`, exit 0.
   - **AC (happy path)**: a queue with two ready issues of one epic ends with `initiatives.<id>` `status: active`, `milestones[0].status: 'pending'`, issues `[1,2]`; the other queue keys and every issue entry are unchanged; `archive/queue-*.json` exists and equals the pre-write bytes.
   - **AC (guard refusal)**: a queue that already contains an entry with `initiative: "ghost", milestone_id: "M1"` (guard refuses `names unknown initiative`) plus ready issues makes the CLI exit non-zero, print `queue write refused` on stderr, leave `queue.json` byte-identical and leave no `queue.json.tmp`.
   - **AC (snapshot prune)**: with `BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION=1` and pre-seeded older `queue-*.json` snapshots in `archive/`, one apply leaves exactly 1 `queue-*.json` snapshot, the newest, which holds the pre-apply queue.
   - **AC (idempotent re-run)**: queue with `initiatives.a` holding M1 `in-flight` (issues `[1]`, `issue 1 milestone_id M1`) and new ready issues; `--apply --activate --initiative a` keeps M1 byte-identical, adds `M2` pending, and a second identical run changes nothing in `initiatives` (same JSON; `proposal.milestones` empty -> exit 1 `nothing to apply`, queue untouched).
   - **AC (refused proposal)**: a dependency cycle between two ready issues exits 1 and the queue is byte-identical.
   - **Tests**: `scripts/initiative-design.test.ts` -> `--apply --activate installs an active initiative and snapshots the queue`; `--apply --activate leaves the queue unchanged and exits non-zero when the guard refuses`; `--apply --activate prunes archive snapshots to the retention`; `--apply --activate on an existing initiative keeps started milestones and continues ids`; `a second --apply --activate run writes nothing`; `--apply --activate does not apply a proposal with a cycle`; `--apply --activate refuses a done initiative`.
4. Docs. ADR-085 `### Design step`: add the apply mode to the CLI paragraph (flags, `--initiative` required, exit codes 0/1/2, idempotent rule, `installStateFile` snapshot+prune+guard) and one Post-acceptance amendment bullet dated 2026-12-22 (#2692). `phase-handle.md` § Initiative design step: usage block gains `bun run scripts/initiative-design.ts --apply --activate --initiative <id> [--topic <t>] [--campaign-dir <dir>]`, the sign-off bullet replaces "through `state-write-guard.ts`" with the apply command, the read-only bullet says "read-only unless `--apply --activate`". `clarify-gates.md` line ~94 and `phase-plan.md` line ~115 each get one clause.
   - **AC**: `grep -c -- '--apply --activate' documentation/decisions/ADR-085-initiatives-in-queue-state.md src/references/phase-handle.md src/references/clarify-gates.md` is >= 1 per file, and `bun run build` regenerates the dist trees with no diff beyond them.
   - **Test**: existing doc/build drift checks (`bun run build` then CI `check:*` / build-drift job); no new test file.
5. Verify (CI-first). Local: `bun test scripts/initiative-design.test.ts scripts/lib/initiative-design.test.ts` through `with-test-lock`, lint/typecheck of the touched files; push and read CI for the rest.

## Execution Strategy & Stop Conditions
- If the happy-path test cannot pass without altering `state-write-guard.ts` (the guard refuses a CLI-built initiative), stop and report: the builder shape is wrong, the guard stays unchanged.
- If `parseFlags` yields a non-boolean value for bare `--apply`/`--activate`, halt and align with how other scripts read boolean flags before continuing.
- If a refused write leaves `queue.json` changed or a `queue.json.tmp`, abort and fix before any other task.
