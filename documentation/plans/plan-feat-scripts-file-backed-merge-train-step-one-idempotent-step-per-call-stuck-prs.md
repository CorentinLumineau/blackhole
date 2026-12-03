---
type: plan
summary: "Implementation plan for a file-backed, idempotent merge-train step (issue #1759)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1759"
created: 2026-12-02
last_updated: 2026-12-02
related: [documentation/decisions/ADR-026-actionman-workclaude-merge-ready-gate.md]
---

# Plan - Issue #1759

## Objective
Add `scripts/merge-train.ts step --queue <file> [--json]`: one idempotent merge-train step per call, backed by a queue file under `.blackhole/`. Each call classifies every queued PR (ready / waiting / stuck / blocked) with `prReadiness`, merges at most one ready PR through a configurable merge command with the expected head SHA, and persists queue and per-PR state atomically. A stuck PR is reported and skipped, so it never blocks a later PR. A restart resumes from the file. A lock stops two concurrent `step` calls from double-merging.

**Dependency (satisfied)**: slice 1, #1758, merged (PR #1781); `prReadiness({repo, pr, gate}, reader?)` and `PrReadiness` are exported from `scripts/lib/merge-gate/pr-readiness.ts` with the shape `{pr, head_sha, gate_run: {status, conclusion} | "absent", labels, mergeable, owner_approved_fresh, blocking_reasons[]}`. The gate argument is `ReadinessGate` (`decisions.owner_gate` plus a required `gate_workflow`), resolved exactly as `scripts/pr-readiness.ts` does (`ownerGateConfig`). The step logic takes readiness through an injected function, so tests need no forge access. A `mergeable: null` PR (`mergeable-unknown`) is `waiting`, never `blocked`.

**Track note**: route `plan_mode: quick` but `security_review_required: true` and the change spawns a configured command and writes shared state, so the Quick Track threat screen answers yes (modifies a merge path); escalated to Standard. STRIDE-lite: Tampering/EoP, the merge command is an argv array run without a shell and its `{pr}`/`{head}` substitutions are digits and a 40-hex SHA validated before spawn; Repudiation, every verdict and merge is persisted with a timestamp; DoS, a stale lock is reclaimed by pid or lease; Info disclosure, only a stderr tail of the merge command is stored. `threat_screen_passed` stays false because the screen escalated rather than passed.

Assumptions (state them, do not ask; each is a flag or queue-file field so the owner can override without code):
1. "Rebase" is `updatePrBranch(repo, pr, expectedHeadSha)` from `scripts/lib/forge-adapter/github-rest.ts` (REST update-branch, no local worktree). It already exists, so no new rebase code (`V-INT-02`).
2. The merge command is an argv array in the queue file with `{pr}` and `{head}` placeholders (for example `["bash","scripts/merge-pr.sh","{pr}","{head}"]`). Exit 0 is merged, 124 is gate timeout, `drift_exit_code` (default 3) is a base-drift refusal, any other non-zero is blocked with the stderr tail.
3. "Gated" means the PR carries `decisions.owner_gate.pending_label` (read with `ownerGateConfig` from `scripts/lib/campaign-status/owner-gate.ts`). A gated PR is never rebased because a head change voids a fresh approval.
4. "Stuck" means `gate_run == "absent"` continuously for more than `stuck_after_minutes` (default 20, queue-file field). The first-absent timestamp is persisted per PR, so a restart keeps the clock.

## Touch-Paths
- `scripts/lib/merge-gate/merge-train.ts` (new: types, queue-file parse/validate, `classifyPr`, `planStep`, state transitions; pure)
- `scripts/lib/merge-gate/merge-train.test.ts` (new)
- `scripts/lib/file-lock.ts` (new: O_EXCL lock with pid + lease stale reclaim)
- `scripts/lib/file-lock.test.ts` (new)
- `scripts/merge-train.ts` (new CLI: `step`, wiring of real readiness, merge command, `updatePrBranch`, `readPrLanding`, `installStateFile`)
- `scripts/merge-train.test.ts` (new: `runStep` with injected deps and a fixture queue file)
- `src/references/merge-gate.md` (add a short "File-backed merge train" section after § 4 naming the CLI, queue-file shape, exit codes; no restated lock or classification logic)
- `src/references/phase-loop.md` (add a pointer in the gated-batch wording, near lines 27 and 375, to `merge-train.ts step` for the per-PR loop; cite the merge-gate.md section; `merge-gate.md` § 4 stays the ordering contract)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Owner-gated paths: no `contributor-contract.json` exists in this repo at `plan_base_commit`, so none named.

## Documentation Impact
- `src/references/merge-gate.md` and `src/references/phase-loop.md` (above); the build regenerates `skills/`, `.claude/`, `.cursor/`, `codex-*`, `.agents/build/`, `plugins/`.
- No new file under `documentation/`; no ADR (reuses the existing state-write protocol and forge adapter). Search-before-write: `merge-gate.md` already owns merge-step rules, so the section goes there instead of a new doc. `documentation/plans/` receives the staged plan body via the carry step.
- `ARCHITECTURE.md`, `DESIGN.md`: no change.

## Critical Files
- `scripts/lib/state-write-guard.ts` (`installStateFile` is the only sanctioned queue-file writer)
- `scripts/lib/forge-adapter/github-rest.ts` (`updatePrBranch`, `viewPr`)
- `scripts/lib/forge-adapter/pr-landing.ts` (`readPrLanding`, merged-state reconcile)
- `scripts/lib/campaign-status/owner-gate.ts` (`ownerGateConfig`)
- `src/references/merge-gate.md`

## Codebase Conventions
- CLI shape follows `scripts/trunk-red.ts`: `parseFlags`/`unknownFlagKeys` from `scripts/lib/argv-flags.ts` (`V-ARGV-01` allowlist is closed; this file is not on it, but reuse the helper anyway, `V-INT-02`), `readJsonFile` from `scripts/lib/fs.ts`, `if (import.meta.main) process.exit(main())`, usage errors exit 2, result JSON on stdout. Blocked/stuck PRs are data (exit 0), never an error, per #1758's convention.
- Pure logic in `scripts/lib/*.ts` with injected clock and I/O; the CLI file only wires (same split as `peer-campaigns.ts` / `scripts/peer-campaigns.ts`).
- State writes: `installStateFile({livePath, archiveDir, content, entityKey, allowShrink})` (snapshot, `.tmp`, `validateStateWrite`, atomic rename). Queue file keeps its entries under a top-level array `prs`, so `--entity-key prs`. Merged PRs stay in the file with `status: "merged"` and are never deleted, so no shrink occurs and `allowShrink` stays false.
- Forge reads/writes only through `scripts/lib/forge-adapter/*` (`updatePrBranch`, `readPrLanding`); readiness from `scripts/lib/merge-gate/pr-readiness.ts` (#1758). No new `gh` shelling (`V-INT-02`).
- Tests: `bun test <file>` beside the source, fixtures inline, temp dirs via `makeTempDir`/`cleanupDirEntries` from `scripts/lib/fs.ts`. Build-time registries (`content-gates`, `V-CONFIG-02`) are unaffected because no new config key is added (everything is a queue-file field or CLI flag).
- Playbook prose invokes scripts by source path `bun run scripts/merge-train.ts ...`, never a `package.json` alias (`V-INVOKE-01`).

## Database/API Schema Changes
Queue file (`.blackhole/merge-train.json`, path passed with `--queue`; gitignored scratch like the rest of `.blackhole/` state):

```json
{
  "version": 1,
  "repo": "owner/name",
  "merge_command": ["bash", "scripts/merge-pr.sh", "{pr}", "{head}"],
  "stuck_after_minutes": 20,
  "drift_exit_code": 3,
  "prs": [
    {
      "pr": 123,
      "status": "queued | merging | merged | dropped",
      "first_seen_at": "ISO8601",
      "gate_absent_since": "ISO8601 | null",
      "gate_timeout_reruns": 0,
      "rebases": 0,
      "last_class": "ready | waiting | stuck | blocked | null",
      "last_reason": "string | null",
      "merging_head": "sha | null",
      "merged_at": "ISO8601 | null"
    }
  ],
  "refreshed_at": "ISO8601"
}
```

`step --json` result (one object on stdout, exit 0 for every verdict including blocked/stuck/locked): `{action: "merged" | "rebased" | "rerun" | "none" | "locked", pr: number | null, classes: [{pr, class, reason}], refreshed_at}`. Exit 1: state write refused or queue file invalid. Exit 2: usage.

Lock: `<queue>.lock` created with `O_EXCL` holding `{pid, acquired_at}`; stale when the pid is dead or older than a 10-minute lease (`MERGE_TRAIN_LOCK_LEASE_MS`, named constant). Held lock returns `action: "locked"`.

Step algorithm (order is the contract):
1. Acquire lock (else `locked`).
2. Load + validate queue file.
3. Reconcile: any entry `merging` or `queued` whose PR `readPrLanding` reports merged becomes `merged` (covers a crash between merge and persist).
4. For each `queued` PR in file order, read `prReadiness`, classify, update `gate_absent_since`.
5. Take the first `ready` PR. Write `status: "merging"`, `merging_head: <head_sha>` first (write-ahead), run the merge command, then record the outcome: exit 0 and landing confirmed gives `merged`; 124 with `gate_timeout_reruns < 1` increments it and leaves `queued` (`action: "rerun"`), at the cap it becomes `blocked`; `drift_exit_code` on a non-gated PR with `rebases < 1` calls `updatePrBranch` (`action: "rebased"`), on a gated PR or at the cap it is `blocked`; any other exit is `blocked` with the stderr tail.
6. Persist through `installStateFile`; release lock in a `finally`.

## Task Breakdown
- [ ] **TDD Baseline Verification**: confirm `scripts/lib/state-write-guard.test.ts` and `scripts/trunk-red.test.ts`-style neighbours pass before editing, through `with-test-lock`, scoped files only (resource gates per `resource-frugal-testing.md`). — **AC**: pass/fail counts of those scoped files quoted in the completion evidence.
- [ ] **T0 Dependency gate**: confirm `scripts/lib/merge-gate/pr-readiness.ts` exports `PrReadiness` on the PR's base. — **AC**: `git ls-tree origin/main scripts/lib/merge-gate/pr-readiness.ts` lists the file (true at plan time); if it ever does not, the implementer stops and returns the issue blocked (no stub of `prReadiness` is written here).
- [ ] **T1 File lock** (`scripts/lib/file-lock.ts`, tests first): `acquireLock(path, {now, pidAlive, leaseMs})` returns a release handle or `null`. — **AC**: `bun test scripts/lib/file-lock.test.ts` passes cases: (a) a second acquire on a held path returns null; (b) two concurrent `Promise.all` acquires on one path yield exactly one handle; (c) a lock whose pid is dead is reclaimed; (d) a lock older than the lease is reclaimed; (e) release removes the file and a later acquire succeeds. Removing the `O_EXCL` flag makes (b) fail.
- [ ] **T2 Classification** (`classifyPr` in `scripts/lib/merge-gate/merge-train.ts`, tests first): readiness plus entry plus clock gives `{class, reason}`. — **AC**: `bun test scripts/lib/merge-gate/merge-train.test.ts` table-tests: gate success + mergeable + (not gated or `owner_approved_fresh`) is `ready`; gate `in_progress`/`queued` is `waiting`; gate `absent` for less than `stuck_after_minutes` is `waiting` and sets `gate_absent_since`; absent for more than T is `stuck`; gate conclusion `failure` is `blocked`; gated PR with `owner_approved_fresh: false` is `blocked`; `mergeable: false` (conflict) is `blocked`; gate appearing clears `gate_absent_since`.
- [ ] **T3 Step planning and outcomes** (`planStep`/outcome transitions, tests first): picks the first ready PR, models write-ahead and each merge exit. — **AC**: tests show (a) a stuck PR queued before a ready PR is reported `stuck` and the later PR is merged in the same call; (b) at most one PR merged per call when two are ready; (c) exit 124 leaves the PR `queued` with `gate_timeout_reruns: 1`, a second 124 makes it `blocked`; (d) `drift_exit_code` on a non-gated PR calls the injected `updatePrBranch` once with the entry's head SHA and sets `rebases: 1`, a second drift is `blocked`; (e) drift on a gated PR never calls `updatePrBranch` and is `blocked`; (f) merge command receives `{pr}` and `{head}` substituted with the readiness `head_sha`.
- [ ] **T4 Restart resume** (`runStep` with injected deps in `scripts/merge-train.ts`, tests first, file-backed in a temp dir): — **AC**: `bun test scripts/merge-train.test.ts` shows (a) step 1 persists `gate_absent_since`; a fresh `runStep` call (no in-memory state) with a later clock classifies the PR `stuck`; (b) an entry left `merging` whose landing reads merged is reconciled to `merged` and the merge command is not run again; (c) an entry left `merging` whose landing reads open is re-evaluated and merged at most once overall (merge command call count 1 across both calls).
- [ ] **T5 Concurrency**: `runStep` takes the lock around load-to-persist. — **AC**: test pre-holds the lock with a live pid and asserts `action: "locked"`, merge command call count 0, queue file bytes unchanged; test with a dead-pid lock asserts normal progress; the lock file is absent after every call, including when the merge command throws.
- [ ] **T6 Persistence guard**: all writes go through `installStateFile` with `entityKey: "prs"`. — **AC**: a test corrupting the candidate (empty `prs` when live has entries) gets exit 1 and the live file byte-identical; archive snapshot count after N steps never exceeds `resolveArchiveRetention()`; no `*.tmp` file remains after success or refusal.
- [ ] **T7 CLI wiring** (`main`): parse `step --queue --json [--config <path>]`; wire real deps (`prReadiness`, `updatePrBranch`, `readPrLanding`, `spawnSync` of the merge command with an argv array). — **AC**: a test of `main` argv handling shows an unknown flag or missing `--queue` exits 2 with usage and a valid invocation with stubbed `runStep` exits 0 printing one JSON object; a test asserts the merge command is spawned without `shell: true`. No live forge call in any test.
- [ ] **T8 Docs**: add the `merge-gate.md` section and edit `phase-loop.md`. — **AC**: both files cite `bun run scripts/merge-train.ts step --queue` by source path (grep for `merge-train.ts` hits both); neither restates the lock or classification algorithm (the section names `scripts/merge-train.ts` as SSOT); `bun run build` run twice leaves no diff on the second run; `bun run verify` passes (content-gate budgets for the two reference files stay under their ceilings, quoted from the verify output).
- [ ] **Verify Integrity**: scoped tests plus `bun run build` and `bun run verify` through `with-test-lock`, one at a time, after the MemAvailable/load pre-flight. — **AC**: output of `bun test scripts/lib/file-lock.test.ts scripts/lib/merge-gate/merge-train.test.ts scripts/merge-train.test.ts` shows 0 fail; `bun run verify` exit 0; both quoted. Never the full `bun test` suite.

Ledger/counter note: no `facts.ts` numeric fact is bumped by a literal. If a check-count or script-count fact turns out to cover new `scripts/*.ts` files, re-derive it at implement time from its parser and set `count + 1` live, never from a number frozen here.

## Execution Strategy & Stop Conditions
- If `scripts/lib/merge-gate/pr-readiness.ts` is absent on the base commit, then abort implementation and return the issue blocked on #1758 (never stub `prReadiness`).
- If #1758's `PrReadiness` lacks any of `head_sha`, `gate_run`, `labels`, `mergeable`, `owner_approved_fresh`, then stop and file a note on #1758 instead of reading the forge a second time (`V-INT-02`).
- If the lock test (b) passes without `O_EXCL`, then revert the lock to a stronger primitive before continuing; a lock test that cannot fail proves nothing (`V-TEST-11`).
- If `installStateFile` refuses the queue file for a non-shrink reason, then abort the step with exit 1 and leave the live file untouched; never retry with `allowShrink`.
- If `bun run build` leaves a diff on its second run, then stop and fix the nondeterminism before any commit.
- If MemAvailable is below 2500 MB or load1/nproc is above 2.0, then wait 60 s and re-check, up to 30 min, then halt and report the floor.

## Sprint Contract
Per-task ACs above are the contract. Done = T0..T8 ACs met, scoped tests green, `bun run build` idempotent, `bun run verify` exit 0, PR body carries `Closes #1759`. Out of scope: stack-aware ordering (the caller orders the queue file, `mergeNextOrder` can feed it), a daemon or watcher, new `config.json` keys, any change to `merge-pr.sh` in the monorepo.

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
