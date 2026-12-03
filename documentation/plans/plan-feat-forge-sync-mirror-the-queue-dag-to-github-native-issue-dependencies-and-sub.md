---
type: plan
summary: "Plan to mirror pre-PR queue dependencies to native blocked-by edges and epic parents to native sub-issues from forge sync, reusing the shipped PR-dependency pipeline, with the queue as SSOT and hard per-sync call caps"
status: archived
outcome: implemented
review_trigger: "on issue-close #1630"
created: 2026-12-01
last_updated: 2026-12-01
---

# Plan - Issue #1630

## Objective
Forge sync mirrors every non-terminal queue `depends_on` edge (including issues with no PR yet) to GitHub native blocked-by edges, and every `epic_parent` to a native sub-issue link, then reads forge-added edges back. The queue stays the SSOT; a forge sub-issue edge reads back into `epic_parent` only; Gitea and GitLab are an explicit loud skip for the parts they cannot hold; API calls per sync are capped. Scope is the owner-approved concept (recorded `concept_approval`, body hash `a500f667...`, 2026-11-29 and 2026-12-01). Pareto 3 x (11 - 4) = 21 is below the 30 floor; the owner approved knowingly, so there is no halt. Design: staged ADR-079 and `.blackhole/plans/issue-1630-design.md`; evidence: staged analysis and investigation notes.

## Critic defect resolutions
| # | Defect | Resolution |
|---|---|---|
| 1 | Plan overrode the owner decision with a Pareto halt | Halt removed; concept approval recorded; plan within the approved scope |
| 2 | Sub-issues deferred although approved | Sub-issues are task group B of this plan, with their own ADR section (ADR-079 decision 3-5) |
| 3 | Dispatch gate lacked approval and design/analyze/investigate artifacts | All four staged via `scripts/stage-manifest.ts append`; gate output at the end of this plan's return |
| 4 | Stale base and line numbers | Re-stamped `a38f07f56`; analysis note shows sections 6.5, 6.6, 6.8 and the two-way block unchanged; `isOpenPr` filter re-verified at `pr-dependencies.ts:111,244`, `stack-parent.ts:234` |
| 5 | Two live plans for one issue | This plan supersedes the old halted plan; the staged durable plan body is overwritten in place (same target path, one manifest entry) |
| 6 | Part is already shipped | Scope is only (a) pre-PR edges via a nullable `DependencyTarget.pr` and (b) sub-issues; `getDependencies`/`setDependencies` and `merge3` are reused unchanged |
| 7 | No measurable ACs | Every task below carries a machine-verifiable AC, including a forge-side-add test (V-TEST-11) |
| 8 | Read budget, scheduling, parity | Caps stated as constants; read-back into `epic_parent` only; Gitea/GitLab skipped row defined (AC B5) |
| 9 | Ruling check | `rulings_checked_at` 8, no conflict (R-005 consistent) |

## Touch-Paths
- `scripts/lib/forge-adapter/types.ts` (`DependencyTarget` at :138, new sub-issue methods near :207-213)
- `scripts/lib/forge-adapter/dependencies.ts` (body channel guard at :92 and :114)
- `scripts/lib/forge-adapter/github.ts` (:179,:183, new sub-issue channel near :194)
- `scripts/lib/forge-adapter/gitea.ts` (:257,:261; sub-issue methods return unsupported)
- `scripts/lib/forge-adapter/gitlab.ts` (:150,:154,:164 null guard; sub-issue methods unsupported)
- `scripts/lib/pr-dependencies.ts` (planner loop :111, sync loop :244, row types)
- `scripts/lib/sub-issues.ts` (new, pure planner)
- `scripts/pr-deps-sync.ts` (report, skipped notice)
- Tests: `scripts/lib/forge-adapter/dependencies.test.ts`, `scripts/lib/pr-dependencies.test.ts`, `scripts/lib/sub-issues.test.ts` (new), `scripts/pr-deps-sync.test.ts`, `scripts/backlog-hygiene.test.ts:89`, `scripts/lib/campaign-status/forge-fake.ts`
- Docs: `src/references/forge-sync.md` (section 6.8 and the two-way block at :338), `src/references/queue-dag.md:69`, `scripts/lib/campaign-status/types.ts:37`
- Plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/forge-sync.md` and `src/references/queue-dag.md` (fields `forge_deps.read_at`, `forge_parent`); `documentation/decisions/INDEX.md` and `ARCHITECTURE.md` Active Constraints carry staged ADR-079 rows (carried by the implementer). Search-before-write: `documentation/` has no existing doc on native sub-issues; the plan, ADR, analysis and investigation notes are new files.

## Critical Files
- `scripts/lib/forge-adapter/dependencies.ts`
- `scripts/lib/pr-dependencies.ts`
- `scripts/lib/forge-adapter/github.ts`

## Codebase Conventions
- One get/set flow per concern in `dependencies.ts`; backends only supply channels (ADR-027).
- Failures: 404/410 (`isUnavailable`) fail open and are reported; every other error, 403 included, throws; never switches channel silently.
- Planning is a pure function (`planPrDependencies`), I/O lives in `syncPrDependencies` and adapters; the CLI never writes the live queue (it writes `--out`, installed through the state-write-guard).
- Tests use `bun:test` doubles, no network; a real-forge call is never part of a test.
- Constants for caps live next to the planner as named exports, not config keys.

## Database/API Schema Changes
- `DependencyTarget` becomes `{issue: number | null; pr: number | null}`; when `pr` is null the body channel is skipped.
- `ForgeAdapter` gains `getSubIssues(parent): Promise<{supported: boolean; children: number[]}>`, `addSubIssue(parent, child): Promise<void>`, `removeSubIssue(parent, child): Promise<void>`.
- Queue entry: `forge_deps.read_at?: string` (ISO) and new optional `forge_parent?: {synced: number | null}`; both written only by `pr-deps-sync.ts --apply`.
- Report: `PrDepsReportRow.pr` becomes `number | null`; new `sub_issue_rows` and `skipped` arrays.
- Exported caps: `PRE_PR_READ_BUDGET = 40`, `SUB_ISSUE_PARENT_READ_BUDGET = 20`, `SUB_ISSUE_WRITE_BUDGET = 30`.

## Dependency Blast-Radius
| Consumer | Classification | Note | Verification |
|---|---|---|---|
| `scripts/lib/forge-adapter/dependencies.ts:92,114` | BREAKING | body read/write on null `pr` | reasoned: type checker flags every `target.pr` use; implementer runs `executed:` per V-INT-05 |
| `scripts/lib/forge-adapter/gitlab.ts:150,154,164` | DEPRECATION | list/ body paths need a null guard | reasoned: same |
| `scripts/lib/forge-adapter/github.ts:179,183`, `gitea.ts:257,261` | TRANSPARENT | pass-through | reasoned: unchanged signatures |
| `scripts/backlog-hygiene.test.ts:89`, `scripts/lib/campaign-status/forge-fake.ts` | BREAKING | doubles need three new methods | reasoned: compile-time |
| `scripts/pr-deps-sync.ts`, `scripts/pr-deps-sync.test.ts` | BREAKING | row `pr` nullable | reasoned: compile-time |
| `scripts/lib/campaign-status/types.ts:37`, `board.ts:80` | TRANSPARENT | optional fields only | reasoned: additive |

## Execution Strategy & Stop Conditions
- Order: group A (pre-PR blocked-by) lands first inside the one PR and its tests are green before group B starts; if group A tests fail after two fix attempts then stop and report, no group B work.
- If the existing `pr-dependencies.test.ts` cases change outcome after the planner edit then revert the edit and re-scope the pre-PR branch to its own function.
- If a sub-issue write returns 422 for a child that already has a parent then record a failed row and abort that child only; never set `replace_parent`.
- If a read returns HTTP 403 then abort the whole sync run with the loud error and write no queue change.
- If worst-case calls per sync in the test with a 150-issue fixture exceed the three caps then halt and lower the caps before merging.

## Task Breakdown
Group A: pre-PR dependencies
- [ ] **A0 TDD baseline**: run only `scripts/lib/pr-dependencies.test.ts` and `scripts/lib/forge-adapter/dependencies.test.ts` through `with-test-lock` (CI runs the rest). — **AC**: both files' pass counts quoted before any edit.
- [ ] **A1 Failing tests first** in `pr-dependencies.test.ts`: (i) a pre-PR issue B with `depends_on: [A]` plans a native edge `{issue: B, pr: null}` and no restack; (ii) a forge-added edge read for a pre-PR issue (`reads[B].blockedBy = [A]`, empty queue `depends_on`) yields `dependsOn` containing A (forge-side-add path, V-TEST-11); (iii) a forge edge removed since `forge_deps.synced` drops it from `dependsOn`; (iv) a forge edge naming an issue outside the queue is NOT adopted for a pre-PR target. — **AC**: all four fail on the base commit for the stated reason (planner returns no row for `pr: null`).
- [ ] **A2 Types**: make `DependencyTarget.pr` nullable; `dependencies.ts` uses a no-op body channel when `target.pr == null`; GitLab `list` returns `[]` for null `pr`. — **AC**: `dependencies.test.ts` new cases pass: native available writes and reads back with no body call; native unavailable (404) returns `native: false` and writes nothing; a spy asserts `bodies.read`/`write` are never called for `pr: null`.
- [ ] **A3 Planner**: in `planPrDependencies` plan pre-PR entries (`pr == null`, status not merged/closed, not gitlab) through a separate early branch reusing `merge3`; `PrDepsPlan.pr` nullable. — **AC**: A1 tests pass; every pre-existing test in `pr-dependencies.test.ts` passes unchanged.
- [ ] **A4 Sync loop and budget**: `syncPrDependencies` reads pre-PR candidates (queue edge or recorded `forge_deps.synced` first, then others) oldest `forge_deps.read_at` first, at most `PRE_PR_READ_BUDGET`, stamps `read_at` on a successful read, returns `deferred_reads`. — **AC**: a 150-issue fixture makes exactly 40 pre-PR `getDependencies` calls, the next run starts with the 40 not yet read, and no issue is starved over 4 runs; a 403 stub makes the run throw with no queue change.
- [ ] **A5 GitLab and unavailable reporting**: gitlab pre-PR targets are skipped with a row; 404/410 sets `native: false` and the CLI notice names them. — **AC**: `bodyOnlyNotice` test names the pre-PR issue; a gitlab fixture produces a `skipped` row with reason `unsupported: gitlab has no pre-PR native edge`.

Group B: sub-issues
- [ ] **B1 Failing tests** in new `sub-issues.test.ts` for the pure `planSubIssues`: queue `epic_parent` E with forge children empty plans one add; forge has child C of E that the queue lacks plans `epic_parent = E` read-back (forge-side-add path) and never touches `depends_on`; forge removal since `forge_parent.synced` clears the queue value; queue change since the last sync wins and is pushed; a child with a different forge parent yields a failed row, no replace. — **AC**: all fail before implementation (module absent).
- [ ] **B2 Pure planner** `scripts/lib/sub-issues.ts`: three-way rule (queue Q, forge F, last L: Q equals F nothing; L equals Q adopt F; else push Q), budgets 20 parent reads and 30 writes with deferral rows. — **AC**: B1 tests pass; planner output for a fixture with 25 parents reports 5 deferred reads.
- [ ] **B3 GitHub channel**: `getSubIssues` (paginated GET `sub_issues`, 404/410 gives `supported: false`), `addSubIssue` (GET child for its global id, refuse a PR, POST `sub_issue_id`, no `replace_parent`), `removeSubIssue` (DELETE `.../sub_issue` with body). — **AC**: tests with a stubbed `runGhApi` assert the exact method, endpoint and JSON body of each call, and that a 403 throws.
- [ ] **B4 Gitea and GitLab**: all three methods return `{supported: false, children: []}` or resolve as no-op without any network call. — **AC**: tests assert zero spawned commands for both backends.
- [ ] **B5 Wiring and report**: `syncPrDependencies` calls `planSubIssues`, writes `epic_parent` and `forge_parent.synced` into the output queue only after the read-back matches; the CLI prints `sub_issue_rows` and a stderr notice for unsupported backends. — **AC**: `pr-deps-sync.test.ts` asserts a dry run writes nothing, an apply run writes `epic_parent` only, and the gitea fixture prints the unsupported notice naming the backend.

Group C: docs
- [ ] **C1 Docs and doubles**: update `forge-sync.md` section 6.8 and the two-way block (pre-PR row, sub-issue rules, caps, flap rule), `queue-dag.md:69` (`read_at`, `forge_parent`), `campaign-status/types.ts:37`, doubles in `backlog-hygiene.test.ts:89` and `forge-fake.ts`. — **AC**: the doc-health and content-gate checks inside `bun run verify` pass on the CI head; the table row "issue with no PR yet" now states it applies to the issue's own pre-PR edges too.
- [ ] **C2 Verify**: typecheck and lint the changed files locally, then push once; CI is the full-suite evidence. — **AC**: CI run on the pushed head green, job name and status quoted.

## Sprint Contract
Done when the forge shows a native blocked-by edge for a pre-PR queue dependency and a native sub-issue link for an `epic_parent`, a forge-added edge or parent reaches the queue (blocked-by as `depends_on` for queue issues only, parent as `epic_parent` only), Gitea and GitLab report an explicit skip, and one sync stays within the three caps.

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
