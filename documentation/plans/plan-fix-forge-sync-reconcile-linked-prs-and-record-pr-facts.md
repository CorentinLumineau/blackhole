---
type: plan
summary: "Plan for issue 1786: reconcile a queue entry's linked PR in the forge sync (merged-while-open parks, closed-unmerged releases, out-of-window fallback), record pr_facts and ac_count, drop the in-memory QueueDrift correction"
status: archived
outcome: implemented
review_trigger: "on issue-close #1786"
created: 2026-12-02
last_updated: 2026-12-02
---

# Plan - Issue #1786

## Objective
Slice S1 of the owner-approved wave-plan design (#1785, approved 2026-12-02). The forge sync reads a queue entry's linked `pr` only through the open-PR index and the closing-keyword merged index, so an entry whose own PR already merged (a `Part of #N` PR, issue still open) or was closed unmerged keeps `pr` set and counts as drain work forever. Fix:

1. A linked PR MERGED while the issue stays open: `status: blocked`, `notes: linked-pr-landed #P`, parked once as an owner decision through the `campaign-record.ts park` lib (close the issue, or re-route the remainder). Never auto-re-dispatched.
2. A linked PR CLOSED unmerged: `pr: null`, `notes: pr-closed-unmerged #P`, back to `ready`.
3. A linked PR not in the `prList({state:'all'})` window (`MERGED_PR_LIMIT`) resolves through `readPrLanding`; a null read records `pr_facts.state: 'unknown'`, never clean.
4. Every entry with a live `pr` carries `pr_facts {state, verdict, mergeable, read_at}` (CI deliberately not cached); every entry carries `ac_count` (issue-body checkbox count).
5. Drop the in-memory QueueDrift correction in `campaign-status/merged.ts` (V-PAT-05: the sync now writes the truth, so the renderer must not hold a second correction path).

Pareto (from issue): gain 9, effort 4, priority 63 (>= 30). Single reviewable PR, ~150-400 changed lines with tests (the drift removal is mostly deletions).

Assumptions stated, not blocking (no `[NEEDS CLARIFICATION]`):
- "linked" means `entry.pr` is a number. Only that edge is reconciled; the issue-body `Part of`/branch matching stays as it is.
- Both new rules fire only when the forge reports the issue `OPEN` (a `CLOSED` issue or a closing-keyword merged PR already resolves to `closed`/`merged` earlier in the loop). A merged closing PR on a still-`OPEN` issue (forge close lag) lands in `linked-pr-landed` for at most one turn, then the issue closes and the entry goes `closed/done`.
- `linked-pr-landed` applies to every non-done status including `in-flight` (a PR that merged ends the work; `in-flight` is not a live-worker signal, `queue-dag.md` step on in-flight). Closed-unmerged resets `status: ready`, `phase: handle` (re-route from scratch, same as ingest) for any non-done status.
- `ac_count` counts every `- [ ]`/`- [x]` (also `*`) checkbox line in the body; `0` when none. Child-tracking lines count too (simplest rule; S6/S8 may refine).
- A parked decision is written before the queue install, so a failed install re-runs the transition and `addPendingDecision` dedups by question (blocks merge, no duplicate). Parking happens only on the transition (the previous note was not already `linked-pr-landed #P`), never again for an unchanged entry, so an owner-resolved decision is not re-parked. `--dry-run` parks nothing.

## Touch-Paths
- `scripts/lib/forge-sync.ts`
- `scripts/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `scripts/forge-sync.test.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/lib/campaign-status/merged.ts`
- `scripts/lib/campaign-status/merged.test.ts`
- `scripts/lib/campaign-status/report.ts`
- `scripts/lib/campaign-status/board.ts`
- `scripts/lib/campaign-status/board.test.ts`
- `scripts/lib/campaign-status/overview.ts`
- `scripts/lib/campaign-status/campaign-dashboard.test.ts`
- `scripts/lib/pareto-order.ts` (one-line exclusion of `linked-pr-landed`; S2 replaces it with `drainStep`)
- `scripts/lib/pareto-order.test.ts`
- `src/references/forge-sync.md` (§ 5 rows, § 7 note)
- `src/references/queue-dag.md` (Per-issue field rows `pr_facts`, `ac_count`; note values)
- `src/references/coordinator-dashboard.md` and `src/references/status-page.md` (remove the `drift` field / "queue said" text)
- Plus all generated dist trees per `scripts/lib/build/targets.ts` (`bun run build`, second run leaves no diff).

Owner-gated paths: none (no `contributor-contract.json` exists at the base commit; no touch-path is a protected policy/CI/release file).

## Documentation Impact
- `src/references/forge-sync.md` § 5: two new reconcile rows (merged linked PR with open issue; PR closed unmerged), a fallback-read paragraph, `pr_facts`/`ac_count` sync paragraph. Companion `queue-dag.md` field rows. `coordinator-dashboard.md` / `status-page.md`: delete the `drift` payload field description (V-DOCSYNC-01).
- No new `documentation/` file and no ADR (the design's ADR belongs to S4). Search-before-write: not applicable. Staged durable plan body only (`plan` route).

## Critical Files
- `scripts/lib/forge-sync.ts`
- `scripts/lib/state-write-guard.ts`
- `scripts/lib/campaign-status/pending-decisions.ts`
- `scripts/lib/forge-adapter/pr-landing.ts`

## Codebase Conventions
- Sync stays a pure function: `syncQueue` (scripts/lib/forge-sync.ts:170) takes everything it needs in `SyncInput` and does no I/O; `scripts/forge-sync.ts` `runForgeSync` does the reads (`prList`, landing fallback) and writes through `installStateFile` (guard) only. New reads are injected (`opts.readLanding`, like `opts.adapter`/`opts.peers`) so tests never touch a forge.
- Entries are `SyncedEntry = QueueIssue & Record<string, unknown>`; add `pr_facts?: PrFacts` and `ac_count?: number` to `QueueIssue` (types.ts:3), not a parallel type. Entries are never removed; an entry the forge did not list is kept unchanged.
- Verdict from labels reuses `reviewOf` (`scripts/lib/campaign-status/pr-signals.ts:31`), the existing `ai-review:*` reader (V-INT-02: no second parser). Landing state reuses `readPrLanding` / `PrLanding` (`forge-adapter/pr-landing.ts:41`), whose states are `open|merged|closed-unmerged`; `pr_facts.state` is that enum plus `unknown`. `ForgePr.mergeable` is already `boolean|null|absent` (types.ts:35); absent/null both record `null`.
- Parking reuses `readPendingDecisions` / `addPendingDecision` / `writePendingDecisions` (`campaign-status/pending-decisions.ts:101,126,182`), the same lib `campaign-record.ts park` (campaign-record.ts:258) calls; no shell-out. `addPendingDecision` already dedups an identical question and merges `blocks`.
- Notes follow the existing plain-prefix style (`another lane: x`, `open PR: x`); the new ones are `linked-pr-landed #P` and `pr-closed-unmerged #P`. Only exact sync-written notes are cleared again by the sync (`isLaneNote` pattern); `pr-closed-unmerged #P` is informational and is overwritten by the next gate note, never auto-cleared elsewhere.
- Tests: `bun:test`, fixtures via the existing `issue()`/`pr()`/`sync()` helpers in `scripts/lib/forge-sync.test.ts:6-26`; the CLI-level test in `scripts/forge-sync.test.ts` uses the fake adapter. Red-first.
- Data-structure orientation (citation discipline): `closedIssues(body)` (merged.ts:19) yields issue numbers a PR body closes; `mergedPrIndex` (forge-sync.ts:109) maps issue number -> PR (key = issue, value = PR) and is closing-keyword only, so a `Part of #N` PR is absent from it (forge-sync.test.ts:201 pins that). The new index is the opposite axis: PR number -> `ForgePr` row (key = PR number), looked up by `entry.pr`.

## Dependency Blast-Radius
Interfaces changed: `SyncInput`/`SyncResult` (forge-sync.ts:21,45), `Reconciled`/`reconcileMerged` return (merged.ts:5), `StatusReport.drift` + `QueueDrift` (types.ts:193,399).

| Consumer | Classification | Note | verification |
|---|---|---|---|
| `scripts/forge-sync.ts:60-100` (`runForgeSync`, `summaryLine`) | BREAKING-additive | passes `landings`, parks `landed`, prints new counts | reasoned: only caller of `syncQueue` besides tests; extended in this PR |
| `scripts/lib/forge-sync.test.ts`, `scripts/forge-sync.test.ts` | TRANSPARENT | new optional input / result fields | executed at implement: `bun test scripts/lib/forge-sync.test.ts scripts/forge-sync.test.ts` |
| `scripts/lib/campaign-status/report.ts:326-442` | BREAKING | `reconciled.drift` removed from `buildBlockers` args and `StatusReport` | executed at implement: `bun test scripts/lib/campaign-status/` + typecheck |
| `scripts/lib/campaign-status/board.ts:39,120` | BREAKING | `BoardInput.drift` and the "queue said" status text removed | executed at implement: board.test.ts |
| `scripts/lib/campaign-status/overview.ts:45-77` | BREAKING | `driftBlockers` and the `drift` param of `buildBlockers` removed | executed at implement: overview/dashboard tests |
| `src/references/coordinator-dashboard.md:145`, `status-page.md` | doc | payload field `drift` documented | reasoned: doc-only, edited in the same PR (V-DOCSYNC-01) |
| `scripts/lib/pareto-order.ts:21-26` (`needsDrain`) | TRANSPARENT | new note excluded | executed at implement: pareto-order.test.ts |

## Database/API Schema Changes
`queue.json` per-issue additions (additive, optional; the guard validates only `status`/`phase`, so no guard change):
```ts
export type PrFacts = {
  state: 'open' | 'merged' | 'closed-unmerged' | 'unknown';
  verdict: string | null;        // ai-review:* label suffix (reviewOf); null = none or unread
  mergeable: boolean | null;     // null = not computed / not read; never treated as clean
  read_at: string;               // ISO, the sync's `now`
};
// QueueIssue gains: pr_facts?: PrFacts; ac_count?: number;
// SyncInput gains:  landings?: Record<number, PrLanding | null>   // fallback reads for PRs outside the window
// SyncResult gains: landed: Array<{ issue: number; pr: number }>; released: Array<{ issue: number; pr: number }>
```
Removed: `QueueDrift`, `StatusReport.drift`, `Reconciled.drift`, `BoardInput.drift`. Rules in `syncQueue`, per non-done entry with a numeric `pr` and forge issue state `OPEN`:
| PR row (window row, else `landings[pr]`) | Result |
|---|---|
| MERGED / `merged` | `status: blocked`, `notes: linked-pr-landed #P`, `pr` kept, `pr_facts.state: merged`; pushed to `landed` only when the previous note differs |
| CLOSED / `closed-unmerged` | `pr: null`, `status: ready`, `phase: handle`, `notes: pr-closed-unmerged #P`, `pr_facts` dropped; pushed to `released` |
| OPEN / `open` | unchanged status; `pr_facts` refreshed (verdict from labels, mergeable, read_at) |
| no row and no landing, or landing null | unchanged status/pr; `pr_facts {state:'unknown', verdict:null, mergeable:null, read_at}` |
Helper exported for the caller: `prsOutsideWindow(queue, issues, prs): number[]` (numeric `pr` of non-done entries whose issue is `OPEN` and whose number has no row in `prs`).

## Execution Strategy & Stop Conditions
- Host protection first: read `free -m` MemAvailable and `loadavg/nproc` before each test/build; every command through `with-test-lock`; scoped test files only, never the full suite (CI verifies).
- If `bun test scripts/lib/forge-sync.test.ts` is not red on the new cases before the implementation lands, then stop and fix the test (a test that passes today proves nothing, V-TEST-11).
- If a new field makes `state-write-guard` refuse the queue write, then stop and report: the guard checks only `status`/`phase`/count, so this signals a wrong shape.
- If removing `drift` forces a change outside the Touch-Paths consumers listed (`grep -rn "drift" scripts/lib/campaign-status/`), then halt and amend the Touch-Paths via a Scope Amendment rather than widening silently.
- If `bun run build` leaves a diff on the second run, then stop and fix the source, never hand-edit a dist tree.
- If `readPrLanding` needs an adapter field that does not exist (e.g. `adapter.forge` absent), then use `config.forge`-resolved `adapter.forge` (types.ts:178 declares it `readonly`); if neither is available abort and report rather than guessing a forge.

## Task Breakdown
- [ ] **TDD Baseline Verification**: before editing, run `bun test scripts/lib/forge-sync.test.ts scripts/forge-sync.test.ts scripts/lib/campaign-status/merged.test.ts scripts/lib/campaign-status/board.test.ts scripts/lib/pareto-order.test.ts` through `with-test-lock`. — **AC**: all green; pass/fail counts quoted in the completion evidence.
- [ ] **Write failing tests (red-first, lib)** in `scripts/lib/forge-sync.test.ts`: (a) queue `{ '42': {status:'ready', phase:'review', pr:5825} }`, issue 42 OPEN, `prs=[pr(5825,{state:'MERGED', body:'Part of #42', mergedAt})]` -> entry `blocked`, notes `linked-pr-landed #5825`, `landed=[{issue:42,pr:5825}]`, and `needsDrain(entry)` is false (today the sync leaves the entry untouched and `needsDrain` is true); (b) closed-unmerged row -> `pr` null, `ready`, `phase:'handle'`, notes `pr-closed-unmerged #5825`, `released` lists it; (c) no row + `landings:{5825:{state:'merged',...}}` -> same as (a); `landings:{5825:null}` -> status/pr unchanged, `pr_facts.state==='unknown'`, `mergeable===null`, `verdict===null`; `prsOutsideWindow` returns `[5825]`; (d) idempotency: syncing the (a) output again leaves `landed` empty and the entry unchanged; (e) OPEN row with label `ai-review:lgtm` and `mergeable:true` -> `pr_facts {state:'open', verdict:'lgtm', mergeable:true, read_at:NOW}` with no CI key; (f) done entries and `CLOSED` issues are untouched by both rules; (g) `ac_count` is 3 for a body with `- [ ] a`, `- [x] b`, `* [ ] c`, 0 for none, refreshed on reconcile. — **AC**: `bun test scripts/lib/forge-sync.test.ts` fails on each new case for the stated reason (quote the red output) before any `src` code changes; the existing cases (e.g. line 201 "Part of #N never marks it done") still pass.
- [ ] **Write failing tests (red-first, CLI + drain gate)**: `scripts/forge-sync.test.ts`: fake adapter whose `prList` omits PR 5825, injected `readLanding` returning merged -> queue written blocked, one `PD-n` in `pending-decisions.json` (question names #42 and #5825, options close / re-route, `blocks:[42]`, gate `linked-pr-landed`), a second `runForgeSync` adds no decision; `readLanding` returning null -> `pr_facts.state:'unknown'`, nothing parked; `dryRun` parks nothing. `scripts/lib/pareto-order.test.ts`: an entry `{status:'blocked', pr:5825, notes:'linked-pr-landed #5825'}` is not in `orderReady`. — **AC**: all new cases red before implementation; red output quoted.
- [ ] **Types**: in `scripts/lib/campaign-status/types.ts` add `PrFacts`, `pr_facts?`, `ac_count?` on `QueueIssue`; remove `QueueDrift` and `StatusReport.drift`. — **AC**: `bun x tsc --noEmit` (or the repo typecheck command, scoped) clean for the touched files; `grep -n "QueueDrift" scripts/lib` returns 0 matches (scope: `scripts/lib`; no exemptions).
- [ ] **Implement reconciliation in `syncQueue`** (`scripts/lib/forge-sync.ts`): PR-number index over `input.prs`; the rule table above inside the existing per-entry loop, before the `ownPr` linking step so a released entry may re-link a new open PR the same turn; `pr_facts` via `reviewOf`; `parseAcCount(body)` in `ingest` and `reconcile`; export `prsOutsideWindow`; result carries `landed`/`released`; `summaryLine` mentions both counts. — **AC**: the lib red tests turn green; all previously-green forge-sync cases stay green; no new `Record<string, any>`/`any`.
- [ ] **Implement the caller** (`scripts/forge-sync.ts`): after `prList`, compute `prsOutsideWindow`, read each through `opts.readLanding ?? readPrLanding(adapter.forge, config.repo, n)` (serial, each wrapped so a throw becomes null), pass `landings`; for each `landed` entry (non-dry-run) `addPendingDecision` + `writePendingDecisions` BEFORE `install(queue)`. Re-apply on the re-read queue as today. — **AC**: CLI red tests green; the parked question names the issue and PR, has options close / re-route with a recommended one, and `blocks:[issue]`; a second run adds nothing; `--dry-run` leaves `pending-decisions.json` absent.
- [ ] **Never auto-re-dispatch**: add `linked-pr-landed` to the foreign/owner-gate exclusion in `needsDrain` (`scripts/lib/pareto-order.ts:12-15`), one regex alternative, with the S2 pointer removed from nothing else. — **AC**: the pareto-order red test is green; `selectBatch` never returns a `linked-pr-landed` entry in a fixture that also holds a ready issue.
- [ ] **Drop the QueueDrift correction** (V-PAT-05): `reconcileMerged` keeps `mergedOnly` and the `named` bookkeeping, loses the `out[key]` status rewrite and `drift`; remove `drift` from `report.ts`, `board.ts` (`BoardInput.drift`, "queue said" text), `overview.ts` (`driftBlockers`, `buildBlockers` param); delete/convert the drift cases in `merged.test.ts`, `board.test.ts`, `campaign-dashboard.test.ts:275-290` to assert the entry now renders from its queue status. — **AC**: `grep -rn "drift" scripts/lib/campaign-status/` (scope: that directory, exemptions: none) has no match for `drift` as a report/board/overview identifier; `bun test scripts/lib/campaign-status/` green with counts quoted; no behaviour left reading a merged PR to rewrite a queue status in memory.
- [ ] **Docs**: `forge-sync.md` § 5 rows and § 7 note, `queue-dag.md` field rows (`pr_facts`, `ac_count`) and the two new note values, remove `drift` from `coordinator-dashboard.md:145` and the `status-page.md` mention. — **AC**: each of the four changed behaviours is stated once in `forge-sync.md` § 5; `queue-dag.md` lists both fields; `grep -rn "queue said" src/references` has 0 matches (scope: `src/references`, no exemptions).
- [ ] **Build and verify**: `bun run build` twice, then `bun run verify`, through `with-test-lock`, one at a time. — **AC**: second build leaves `git status` clean; `bun run verify` exits 0 (quote the tail), including `V-TREE-01`, `V-CONTENTGATE-01/02` for the edited reference files, and `V-DOCHEALTH`.
- [ ] **Scout check / record**: one improvement inside the diff recorded, or "code already clean". — **AC**: Improvement Record line present in the PR body.

## Sprint Contract
Per-task ACs above are the contract; "red-first" means each new test is shown failing for the stated reason before the implementing change. Definition of done for S1: the four issue ACs hold in fixtures (merged -> blocked + parked once; closed-unmerged -> pr null + ready; out-of-window fallback incl. null -> unknown; `ac_count` stored), the drift correction is gone, docs match, `bun run verify` is green, CI is green on the pushed head. Out of scope (later slices): `drainStep`, held `pr-state-unknown`, drain-before-wave key, any `wave-plan.ts`, guard receipts.

## Scope Amendments

- widen: `scripts/lib/campaign-status/checkpoint-section.test.ts` (the `buildBlockers` call loses its drift argument when the in-memory QueueDrift correction is removed).
- widen: `e2e/scenarios/ingest-new-issue/golden/` and `e2e/scenarios/singleton-dispatch/golden/` (regenerated with `bun run e2e --update <id>` for `ac_count`, `pr_facts` and the sync summary-line suffix `0 landed, 0 released`).
- widen: `scripts/lib/campaign-status/campaign-dashboard.test.ts` (Gitea PR-cards fixture: PR 205, merged on the forge while the queue still holds it, is no longer rewritten to done by the renderer, so its card reads from the queue and is exempt from the `not checked` assertion like 204 and 213).

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS (pending CLI) |
| `critical_files_exist` | PASS (pending CLI) |
| `mitigation_concrete` | PASS (pending CLI) |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |
