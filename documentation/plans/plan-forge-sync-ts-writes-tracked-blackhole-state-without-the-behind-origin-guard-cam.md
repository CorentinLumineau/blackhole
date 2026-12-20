---
type: plan
summary: "Guard every tracked .blackhole state write against a behind-origin clone, once, in installStateFile"
status: archived
outcome: implemented
review_trigger: "on issue-close #2608"
created: 2026-12-19
last_updated: 2026-12-19
issue: "#2608"
---

# Plan - Issue #2608

## Objective
`forge-sync.ts` rewrites tracked `.blackhole/queue.json` (and rotates archive snapshots) on a clone that is behind `origin/<target_branch>`, because it never runs `checkStateWrite` (`scripts/lib/repo-state-kind.ts:46`). Close the gap for every tracked-state writer with one guard in the shared write path `installStateFile` (`scripts/lib/state-write-guard.ts:447`), which `forge-sync.ts:74`, `pareto-score.ts:58`, `record-route.ts`, `record-group.ts`, `wave-plan.ts`, `merge-train.ts`, `initiative-claim.ts`, `record-adoption.ts`, `queue-migrate.ts`, `migrate-ledger-schema.ts`, `triage-deferred-findings.ts`, `campaign-status/record.ts` and `campaign-status/pending-decisions.ts` all call. `parkLanded` in forge-sync writes via `pending-decisions.ts:224` (also `installStateFile`), so it is covered and needs no separate guard. Priority 48 (gain 6, effort 3, from the issue).

Root cause: the freshness check is prose step 0 of the write protocol (`blackhole-state.md` § Write protocol) plus per-script opt-ins (`repo-state-guard.ts`, `decide-round.ts:212`, `doctor.ts`); the writers themselves carry none, so each new writer silently skips it.

Chosen design (hard choice): guard inside `installStateFile`, before the archive snapshot, rather than per-script calls. Alternative rejected: add `checkStateWrite` to each of 13+ callers (drifts again when a writer is added, V-DRY-01).

## Touch-Paths
- `scripts/lib/state-write-guard.ts`
- `scripts/lib/state-write-guard.test.ts`
- `scripts/forge-sync.test.ts`
- `.claude/skills/blackhole/references/blackhole-state.md` (Write protocol step 0: the guard is now enforced in `installStateFile`; the CLI stays for non-script writers) plus all generated dist trees per `scripts/lib/build/targets.ts` (if the source mirrors there: edit `src/references/blackhole-state.md`)

## Documentation Impact
`blackhole-state.md` § Write protocol step 0 (reword to say `installStateFile` enforces it). No ADR change.

## Task Steps
1. RED tests first (`state-write-guard.test.ts`): build a temp git repo with a tracked `.blackhole/queue.json` and a bare `origin` whose `main` carries a newer commit touching `.blackhole/`; call `installStateFile` with `livePath=<repo>/.blackhole/queue.json`. Expect `{ ok: false, reason: <message containing "Refusing to write tracked .blackhole state" and "behind origin/main"> }`, live file byte-identical, no `archive/` snapshot created, no `.tmp` left. Second case: same repo up to date, install succeeds. Third: untracked/local `.blackhole` (temp dir, no git) installs unchanged (all existing tests stay green).
2. Implement in `installStateFile`: when `path.basename(path.dirname(livePath)) === '.blackhole'`, resolve `repoRoot = path.dirname(path.dirname(livePath))`, read `target_branch` from the sibling `config.json` (default `main`, tolerate a missing or malformed config), and `repo` label from config `repo` or the root path; call `checkStateWrite({ repo, path: repoRoot, targetBranch })`. On `!ok` return `{ ok: false, reason: check.message }` before `mkdirSync`/snapshot. Reuse `checkStateWrite` and its message verbatim (V-INT-02); `detectStateKind` makes local repos a no-op.
3. `forge-sync.test.ts`: add a case that `runForgeSync` against the stale tracked fixture throws `Refused to write ...: Refusing to write tracked .blackhole state` and leaves `queue.json` and `archive/` unchanged; `--dry-run` on the same fixture still succeeds (reads only).
4. Update `blackhole-state.md` step 0 wording; rebuild dist trees (`bun run build`).
5. Grep existing tests that call `installStateFile`/writers inside a tracked git repo fixture and give them an up-to-date origin or `kind` isolation so they stay green.

## Acceptance Criteria (machine-verifiable)
- **AC1**: `installStateFile` on a tracked `.blackhole` behind `origin/main` returns `ok: false` with the `checkStateWrite` message; live file unchanged; no archive snapshot. Test: `scripts/lib/state-write-guard.test.ts`.
- **AC2**: `runForgeSync` (non-dry-run) in that state throws and writes neither `queue.json` nor archive snapshots; `--dry-run` still returns the queue. Test: `scripts/forge-sync.test.ts`.
- **AC3**: up-to-date tracked repo and local (untracked) repo installs behave as before; the whole existing `state-write-guard.test.ts` suite passes unchanged. Test: same file.
- **AC4**: `grep -n checkStateWrite scripts/lib/state-write-guard.ts` returns the one call site; no per-script guard added (scope `scripts/*.ts`, no exemptions).

## Execution Strategy & Stop Conditions
- If an existing test that installs state in a tracked repo fixture fails because of a fetch to a missing `origin`, then fix the fixture (add origin) and do not weaken the guard.
- If the guard causes a worker running in a per-issue worktree to be refused on a legitimate state write, then stop and park the owner question below instead of adding a bypass flag.

## Risks / notes
- Each guarded install runs one `git fetch` of the target branch (forge-sync does up to 3). Acceptable; memoize per process only if a measured slowdown appears.
- Fetch failure on a tracked repo refuses the write (`fetch_failed`), same as `campaign-record` behaviour; offline sessions on tracked repos stop writing state by design.

## Parked owner question (non-blocking)
- Should state writes from a per-issue worktree (branch `blackhole/issue-N`, which can legitimately trail main's `.blackhole/` commits) be exempt? Default in this plan: no exemption; campaign state is written from the main checkout only.
