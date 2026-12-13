---
type: plan
summary: "Plan to recheck blocked queue entries against the forge (owner-decision comments, landed blockers) so a catchup run does not declare itself drained"
status: archived
outcome: implemented
review_trigger: "on issue-close #2113"
created: 2026-12-09
last_updated: 2026-12-09
related: []
---

# Plan - Issue #2113

## Objective
A catchup run ends with budget left because forge-sync never re-evaluates `blocked` queue entries against the forge: an owner decision posted on the issue, or a blocking PR/issue that has since landed, leaves the entry `blocked` and the run reports an empty ready set. Add a blocked-entry recheck to `syncQueue` (pure) fed by one extra forge read in `scripts/forge-sync.ts`, so a blocked entry whose owner decision was posted or whose blocker landed becomes `ready` on the next forge-sync; then make `phase-catchup.md` run that sync before it logs "no ready work".

Pareto: gain 7, effort 4, priority 49 (>= 30, proceed).

Scope decision (Pareto): the issue lists three recheck signals. Two are in scope (owner-decision comment; blocker PR/issue merged or closed, same repo). The third, "touched paths exist in the target repo", and cross-repo or release blockers (`blackhole#2052`) need a different read (filesystem and a second repo's forge) and a different effect (parking a ready entry, not releasing a blocked one). Follow-up issue to file at plan approval: "forge-sync: recheck cross-repo/release blockers and touched-path existence for catchup" (kind/enhancement, ledger row if below the Pareto floor).

## Touch-Paths
- `scripts/lib/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `scripts/forge-sync.ts`
- `scripts/forge-sync.test.ts`
- `scripts/lib/forge-adapter/types.ts`
- `scripts/lib/forge-adapter/github.ts`
- `scripts/lib/forge-adapter/github.test.ts`
- `scripts/lib/campaign-status/forge-fake.ts`
- `src/references/forge-sync.md`
- `src/references/phase-catchup.md`
- `src/references/queue-dag.md`

Generated dist trees compiled from the reference docs are rebuilt by the build and are not hand-edited (the build target registry is the SSOT for which trees).

The queue entry lists only five of these paths; the other five are required (the adapter read, its fake, the lib test, the notes token row, the adapter interface). The orchestrator records a widen Scope Amendment for each before spawning the implementer.

## Documentation Impact
- `src/references/forge-sync.md` § 5 (new recheck row and its rules) and `src/references/phase-catchup.md` step 4 ("No ready work") are updated in the same PR.
- `src/references/queue-dag.md` `notes` row gains the `recheck-released` token.
- No new file under `documentation/`; the plan itself is staged as the durable plan body.

## Critical Files
- `scripts/lib/forge-sync.ts`
- `scripts/forge-sync.ts`
- `scripts/lib/forge-adapter/types.ts`

## Codebase Conventions
- `syncQueue` is a pure function of `SyncInput` (`scripts/lib/forge-sync.ts`); every forge read happens in `runForgeSync` and arrives as an input field (`landings`, `peerClaims`, `closeIfUnlisted`). The recheck follows that: a new optional input `blockedRecheck`, no I/O in the lib.
- Transition results are reported on `SyncResult` as arrays (`landed`, `released`) and echoed by `summaryLine` (`scripts/forge-sync.ts`); add `rechecked` the same way.
- Queue notes written by the sync are informational tokens with a `#P`-style tag (`pr-closed-unmerged #P`, `linked-pr-landed #P`); the new one is `recheck-released <reason>`.
- The GitHub comment read already exists as the `listComments` op inside `upsertStateComment` (`github.ts:211`); the new `issueComments` method reuses that endpoint, it does not add a new transport (`V-INT-02`). Gitea and GitLab adapters are a follow-up (see Follow-up); they omit the optional method and the owner-decision leg fails closed for them.
- Pending decisions are read through `readPendingDecisions(campaignDir)` (`scripts/lib/campaign-status/pending-decisions.ts`); reuse it, do not re-parse the file.
- Forge-state words: `ForgeIssue.state` OPEN/CLOSED, `ForgePr.state` OPEN/CLOSED/MERGED; `DONE_STATUSES` from `campaign-status/queue.ts`.
- Owner-gate waits are classified by `waitReason` (`scripts/lib/campaign-status/blocked-classes.ts`): `awaiting-*` and `blocked-escalated:` are owner gates. Reuse that classifier to decide which blocked entries are owner-gated.
- Never release: lane/peer notes (`applyLane` owns them), `linked-pr-landed #P` (its decision is "close or re-route", releasing would redispatch a finished issue), `merge-conflict-semantic:*`, `waiting-on-trunk-fix`, drain tokens (`ci-red`, `restack`, ...), and `blocked-escalated:Permanent:*`.

## Database/API Schema Changes (V-API-01 baseline)
Internal contract only, no public API:
- `ForgeAdapter.issueComments?(number: number): Promise<Array<{ id: number; body: string; createdAt: string | null }>>`: all comments of an issue, oldest first, up to the same 100-row page the state-comment read uses. GitHub `repos/{repo}/issues/{n}/comments?per_page=100`. The method is optional on the interface: an adapter that omits it (Gitea, GitLab in this PR) is treated as an unreadable comment source, so the owner-decision leg leaves its entries blocked. A failed read throws (never `[]`).
- `SyncInput.blockedRecheck?: { ownerDecisions: Record<string, { id: string; at: string | null }>; pendingIds: ReadonlySet<string>; readAt: string }`. `ownerDecisions` maps a queue key to the latest `Owner decision PD-NN` comment (`/\bOwner decision (PD-\d+)\b/i`); `pendingIds` is the ids still open in `pending-decisions.json`. Absent means no recheck of the owner-decision leg (blocker-landed leg still runs; it needs no extra read).
- `SyncResult.rechecked: Array<{ issue: number; reason: 'owner-decision' | 'blocker-landed'; ref: string }>`.
- Queue entry gains two optional informational fields written by the sync: `recheck_at` (ISO of the last comment read, used to skip an unchanged issue) and `recheck_decision` (the PD id that released it, so one comment releases an entry once). `queue-dag.md` § Per-issue fields lists both.
- Release rule, applied only to a `status: blocked` entry on an OPEN forge issue (never `in-flight`, never done):
  1. owner-decision leg: entry is owner-gated per `waitReason` (`awaiting-*`, `blocked-escalated:` non-Permanent), has a decision comment whose PD id is not in `pendingIds` and not equal to `recheck_decision` -> `status: ready`, `notes: recheck-released owner-decision PD-NN`, `recheck_decision` set.
  2. blocker-landed leg: the entry's blockers are every `depends_on` number plus every same-repo `#N` token in `notes` other than the entry's own `pr`; when there is at least one blocker and every one is closed or merged on the forge (issue state CLOSED, or PR MERGED, from `input.issues`, `input.prs`, `input.landings`; a blocker not read is unresolved, never assumed landed) and the notes carry no never-release token -> `status: ready`, `notes: recheck-released blocker-landed #N,#M`.
  3. A forge read that fails or is missing leaves the entry blocked (fail closed).

## Execution Strategy & Stop Conditions
- Comment-read volume: read comments only for owner-gated blocked entries whose forge `updatedAt` is newer than the entry's `recheck_at` (or has none), at most `BLOCKED_RECHECK_COMMENT_CAP = 25` issues per run, newest `updatedAt` first. If a run would exceed the cap then read the cap and leave the rest for the next sync, never fail the sync.
- If `issueComments` throws for an issue then leave that entry blocked, keep its `recheck_at` unchanged and continue; if the throw is repeated for every read in a run then print one stderr line and still install the queue.
- If any `in-flight` entry changes status or phase in the dry-run diff of the new test fixtures then abort the change and revisit the guard: the recheck must only touch `blocked` entries.
- If `state-write-guard.ts` refuses the written queue then stop and report the refusal; do not bypass the guard.
- If a never-release note (list under Codebase Conventions) is released by a test fixture then abort: the recheck is too broad.
- If adding `issueComments` to the interface breaks a full-object `ForgeAdapter` literal outside the Touch-Paths then stop and list the file; add it to Touch-Paths by amendment rather than casting around the type. The method is optional, so the Gitea and GitLab adapters must compile unchanged.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run `bun test scripts/forge-sync.test.ts scripts/lib/forge-sync.test.ts` before editing. — **AC**: pass/fail counts quoted in the completion evidence.
- [ ] **Write failing tests (lib)**: in `scripts/lib/forge-sync.test.ts` add `syncQueue` cases: (a) a blocked `awaiting-owner-on-return` entry with an `Owner decision PD-5` comment whose id is not pending becomes `ready`; (b) same with PD-5 still in `pendingIds` stays blocked; (c) a blocked entry with `depends_on: [7]` and issue #7 CLOSED becomes `ready`, and with #7 OPEN stays blocked; (d) a note `blocked on #9` with PR #9 MERGED releases; (e) `linked-pr-landed #P`, `merge-conflict-semantic:*`, lane and peer holds, and `in-flight` entries are never released; (f) an unreadable blocker (not in `issues`/`prs`/`landings`) stays blocked; (g) re-running on the released result changes nothing. — **AC**: each case fails against the current `syncQueue` for the stated reason (entry still `blocked`), observed before implementation.
- [ ] **Write failing test (script, the issue's AC)**: in `scripts/forge-sync.test.ts` add: a queue with a blocked entry whose forge issue has an `Owner decision PD-78` comment becomes `ready` after `runForgeSync`; a second with a blocking PR merged becomes `ready`; the summary line reports `N rechecked`. — **AC**: both tests fail with the entry still `blocked` before implementation, pass after.
- [ ] **Adapter read**: add `issueComments` to `ForgeAdapter` (`types.ts`), implement it in `github.ts` by sharing the endpoint its `upsertStateComment` already uses (extract the list call once, `V-DRY-01`), and add a scripted `issueComments` to `fakeForge`. — **AC**: `bun run typecheck` clean (Gitea and GitLab adapters unchanged); the fake answers comments by issue number and rejects an unscripted number.
- [ ] **Adapter test**: add cases for the new GitHub comment read in the adapter's own test file, next to the existing ones (the list call returns each comment's author and body for an issue; a failed call throws; the state-comment upsert still finds its marker comment through the shared list call). Written before the adapter change. — **AC**: the new cases fail before the adapter change and pass after; counts quoted.
- [ ] **Pure recheck**: add the `blockedRecheck` input, release rules, `rechecked` result and the `BLOCKED_RECHECK_COMMENT_CAP` selector (exported pure helper `blockedEntriesToRead(queue, issues, cap)`) to `scripts/lib/forge-sync.ts`. — **AC**: all lib tests from the failing-test task pass; `syncQueue` is still free of I/O (no `fs`/adapter import added).
- [ ] **Script wiring**: in `scripts/forge-sync.ts` read comments for the selected entries (serial, a throw leaves that entry unread), build `blockedRecheck` with `readPendingDecisions(campaignDir)` ids, pass it to `syncQueue` (both the dry-run and the re-applied pass), extend `summaryLine` with `N rechecked (#..)`. — **AC**: script tests pass; `--dry-run` reports the release and writes nothing.
- [ ] **Docs**: `forge-sync.md` § 5 table gains the two release rows plus the never-release list and the read cap; `phase-catchup.md` step 4 "No ready work" becomes: run `bun run scripts/forge-sync.ts` and recompute the ready set first, exit only when it is still empty, and log what remains blocked with its `waitReason` and the owner-decision count; `queue-dag.md` lists the `recheck-released` note and the two entry fields. — **AC**: `bun run build` regenerates dist trees with no diff outside the generated trees; `grep -n "recheck-released" src/references/forge-sync.md src/references/queue-dag.md src/references/phase-catchup.md` hits all three.
- [ ] **Verify Integrity**: `bun run verify` (typecheck, lint, checks, build-drift) and the two test files green. — **AC**: output quoted; `V-BLASTRADIUS-01` and the content-gate check (`V-CONTENTGATE-01`, `forge-sync.md` section ceilings) pass, otherwise split the new prose into the existing § 5 rather than a new section.

## Follow-up
Title: `forge-sync: implement issueComments for the Gitea and GitLab adapters (blocked-entry owner-decision recheck)`

Scope: implement the optional `ForgeAdapter.issueComments` for the Gitea and GitLab adapters (Gitea `repos/{slug}/issues/{n}/comments?limit=100`, GitLab `projects/{id}/issues/{n}/notes?per_page=100`) by sharing the list call each `upsertStateComment` already uses (`gitea.ts:404`, `gitlab.ts:361`), plus their adapter tests. Touch-Paths: the two adapter files and their tests (4 files).

Acceptance criteria:
- A blocked owner-gated entry on a Gitea or GitLab repo with an unpended `Owner decision PD-NN` comment becomes `ready` on the next forge-sync.
- A failed read throws and leaves the entry blocked.
- No change to `syncQueue` or the script beyond what the first PR shipped.

Why separable: the recheck lib, script wiring and GitHub adapter ship first and work on every forge for the blocker-landed leg; the owner-decision leg degrades closed on the two backends until this lands, and reverting either slice is independent.

## Sprint Contract
Per-task ACs above are the contract. Done means (GitHub forge for the owner-decision leg, every forge for the blocker-landed leg): a blocked entry with an unpended owner-decision comment or a landed blocker becomes `ready` on the next forge-sync (tests green), nothing outside `blocked` entries and never-release notes changes, the catchup playbook syncs before it declares the run drained, and `bun run verify` is clean.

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
| `plan_over_budget` | PASS (10 files after moving the Gitea and GitLab adapters to the follow-up) |
| `ac_facts_literal_bump` | PASS |

## Scope Amendments
- 2026-12-11 — widen — `e2e/scenarios/epic-to-stacked-milestone-prs/golden/trace.json` — the sync summary line gained a rechecked count that this golden pins
- 2026-12-11 — widen — `e2e/scenarios/group-demotion-after-plan-rescore/golden/trace.json` — the sync summary line gained a rechecked count that this golden pins
- 2026-12-11 — widen — `e2e/scenarios/mixed-concern-refusal/golden/trace.json` — the sync summary line gained a rechecked count that this golden pins
- 2026-12-11 — widen — `e2e/scenarios/review-missing-criterion-detaches-member/golden/trace.json` — the sync summary line gained a rechecked count that this golden pins
- 2026-12-11 — widen — `e2e/scenarios/stacked-child-replay-after-parent-merges/golden/trace.json` — the sync summary line gained a rechecked count that this golden pins

## Dependency Blast-Radius
`summaryLine` (`scripts/forge-sync.ts`) gained a `, N rechecked` suffix. Its pinned consumers: the eight e2e golden traces under `e2e/scenarios/*/golden/trace.json` (grouped-dispatch, ingest-new-issue, singleton-dispatch, epic-to-stacked-milestone-prs, group-demotion-after-plan-rescore, mixed-concern-refusal, review-missing-criterion-detaches-member, stacked-child-replay-after-parent-merges), `scripts/forge-sync.test.ts` (asserts the summary line), and the e2e normalize/replay test `scripts/e2e.test.ts`. Mitigation: the goldens were regenerated and `bun test` (full) plus `bun run verify` run green.
