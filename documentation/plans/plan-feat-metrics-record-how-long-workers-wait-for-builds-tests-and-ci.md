---
type: plan
summary: "feat(metrics): record how long workers wait for builds, tests and CI"
status: archived
outcome: implemented
review_trigger: "on issue-close #2831"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2831"
track: standard
supersedes_adr: null
---

# Plan - Issue #2831

## Objective
How long each merged pull request had CI queued or running is recorded per issue and pull request, with a published schema, and the campaign report shows it.

## Design decisions
The decision record is the companion draft, ADR number 143. In short:
- **Source:** the forge's GitHub Actions run records. Start is run creation (the attempt start for a re-run), end is the last update of a completed run, and the value is the union of the intervals, so queue time counts and overlapping runs count once.
- **Writer:** `scripts/forge-sync.ts`, after the queue is installed, never in a dry run. The reader is injected, and a run with an injected adapter and no reader records nothing. A read error is one line on stderr and never fails the sync.
- **Which pull requests:** merged since `campaign_started_at`, named by a queue entry's `pr` or closing an issue through their body, without a reading, newest first, at most 10 per turn. A group pull request gives one reading per issue with the same value.
- **Record:** `.blackhole/agent-wait.json`, `{schema_version, readings[]}`, each with `issue`, `pr`, `merged_at`, `source`, `heads`, `agent_wait_ms` (integer or null) and `reason` (null or one of the five). Written atomically. It is a derived cache: a lost write is read again from the forge.
- **Summary for both readers:** one pure function takes the readings and the time and returns the median over distinct pull requests merged in the last 7 days, their count, and the count without a number. The report uses it, and the later regression rule can.
- **No CI, other forge, no wrapper:** null with a reason. Nothing is installed on the machine.
- **The loop report** is read as the campaign status report (`--json` and the text dashboard).

## Two slices
One pull request would hold about eighteen files, over the limit of 12 per unit.
- **First slice (this plan's Touch-Paths and tasks, "Part of #2831"):** the decision record, the schema, the computation, the writer. Criteria 1 and 3.
- **Second slice (criterion 2, "Closes #2831"):** `scripts/lib/campaign-status/report.ts`, its test, `types.ts`, `dashboard.ts`, its test, `scripts/campaign-status.ts`, `src/references/coordinator-dashboard.md` and the dist trees. The report gets an optional `agent_wait` object, null when there is no record file. File it as a follow-up with its own plan, or the owner overrides the size limit for one pull request.

## Touch-Paths
- `schemas/agent-wait.json`
- `scripts/lib/agent-wait.ts`
- `scripts/lib/agent-wait.test.ts`
- `scripts/forge-sync.ts`
- `scripts/forge-sync.test.ts`
- `scripts/state-schemas.test.ts`
- `documentation/reference/state-schemas.md`
- `documentation/decisions/ADR-143-agent-wait-is-ci-time-read-from-the-forge.md`
- `documentation/decisions/INDEX.md`
- `src/references/blackhole-state.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

Not touched: the queue schema, the state write guard and the forge adapters. A separate file does not depend on how long a merged entry stays in the queue.

## Scope Amendments
- 2026-12-23 — widen — `scripts/lib/state-branch.ts` — the record is per machine, and this file lists what the state branch leaves out
- 2026-12-23 — widen — `scripts/lib/state-branch.test.ts` — its test for that list

## Documentation Impact
The decision record and its index row, the schema table in the state schema reference, and one row for the new state file in the campaign state reference.

## Critical Files
- `scripts/forge-sync.ts`

## Codebase Conventions
- A computation is pure and takes the time and the readers as arguments; `ci-capacity-reader.ts` is the model for an injected forge read.
- Reuse `median` from the review noise report, `isIgnoredCheck` from the CI verdict, `closedIssues` from the merged reconciliation and `writeJsonAtomic`.
- A published schema uses only the keywords `state-schemas.test.ts` accepts, and that test lists every file in `schemas/`.
- An absent reading is null with a reason, never 0.
- A playbook or living document cites only paths that exist.

## Database/API Schema Changes
New `schemas/agent-wait.json` (`schema_version` 1, `backward_compatible_since` 1) and the state file it describes. No change to the queue or the ledger.

## Execution Strategy & Stop Conditions
- If an end-to-end scenario fails on a forge call the fake forge does not script, stop and report: scripting it adds files past the limit.
- If a real response for one merged pull request of this repository lacks `created_at`, `updated_at` or `run_attempt`, stop: the definition rests on them.
- If the new call pushes `forge-sync.ts` over its line budget, halt and move the whole step behind one function in `agent-wait.ts`.
- If `verify` reports a stale eval fixture, stop and re-lock with `bun run eval:lock write` before the pull request.
- If the slice needs a thirteenth file, stop and report it rather than dropping a test.

## Issue acceptance criteria, red tests and mutations
Tests in `scripts/lib/agent-wait.test.ts` unless named. Run records are hand-built; the fake forge gives a completion time equal to the start.

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | Queue time counts | created 10:00, attempt start 10:10, updated 10:20, attempt 1: 20 minutes | start at `run_started_at` |
| 1b | A re-run does not span the gap | attempt 2 started the next day: only that attempt | start at `created_at` for every attempt |
| 1c | Overlapping and replaced heads | two overlapping runs on two heads: the union, and `heads` 2 | add the durations |
| 1d | Only this pull request's runs | another branch, a run after the merge, a `schedule` run, an ignored name: not counted | drop one filter each |
| 1e | No reading is not zero | no runs, other forge, fork head, too many pages, an unfinished run: null with its reason | return 0 |
| 1f | Written per issue and pull request | a group pull request with two issues: two readings; a second sync reads nothing again; an eleventh waits | key by pull request only; drop the cap |
| 1g | The sync writes it unprompted | `forge-sync.test.ts`: a sync with a reader writes the file; a throwing reader leaves the sync result unchanged; a dry run writes nothing | remove the call; let the error through |
| 1h | The schema is published | `state-schemas.test.ts`: a written file validates, a reading with a number and a reason is refused by the writer, every bundle ships the schema | omit the file from the list |
| 2 | The report shows it (slice 2) | report and dashboard tests: median, counts, and "no reading" without a file | drop the field; count a null as 0 in the median |
| 2b | The median can feed the regression rule | the summary counts a group pull request once and skips readings older than 7 days | median over readings; no window |
| 3 | The decision record says source and limits | a test reads the record for the source and the list of what is not counted | delete the list |

## Task Breakdown
- [ ] **Failing tests**: rows 1 to 1h, 2b and 3. — **AC**: each fails for the missing behavior.
- [ ] **Schema and record**: the schema, the decision record and its index row, the two references. — **AC**: rows 1h and 3 pass.
- [ ] **Computation**: intervals, filters, reasons, the summary, the GitHub read. — **AC**: rows 1 to 1f and 2b pass.
- [ ] **Writer**: the call in the forge sync, then the build. — **AC**: row 1g passes and `bun run verify` passes.
- [ ] **One real reading**: run the reader for one merged pull request of this repository. — **AC**: the pull request states the value and the run times it came from.
- [ ] **Mutations**: apply each once and revert. — **AC**: each fails its named test.

## Sprint Contract
Done means the acceptance criteria of the six tasks above, with the mutations listed in the pull request.

## Quality Gate Results
Checked on 2026-12-23, before implementation.

- touch_paths_declared: PASS (judged by hand)
- schema_baseline: PASS (judged by hand: the new schema is specified above)
- ac_mapping: PASS (`plan-quality-gate.ts`)
- critical_files_exist: PASS (`plan-quality-gate.ts`)
- mitigation_concrete: PASS (`plan-quality-gate.ts`)
