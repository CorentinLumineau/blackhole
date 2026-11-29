---
type: plan
summary: "Halted plan for mirroring the queue DAG to GitHub native dependencies and sub-issues: REST available on both repos, blocked-by mirroring already shipped (#1217), priority 21 below the Pareto floor"
status: current
review_trigger: "on issue-close #1630"
created: 2026-11-29
last_updated: 2026-11-29
---

# Plan - Issue #1630

## Objective
Mirror the queue DAG (`depends_on`, `epic_parent`) to GitHub native issue dependencies and sub-issues during forge-sync, read native edges back, keep `queue.json` the SSOT, fail open.

## Outcome: planning halted (Pareto gate, Step 5)
Gain 3 x (11 - Effort 4) = 21, below the 30 floor (the issue carries priority 18 from gain 3, effort 5). Recommended disposition: close as low ROI, or park until a consumer needs the pre-PR edges on the forge. No implementation plan is issued.

## Findings (evidence, read-only)
1. **REST availability (proposal step 1) is answered.** `GET repos/{repo}/issues/1630/dependencies/blocked_by` and `.../issues/1/sub_issues` both return HTTP 200 on `CorentinLumineau/blackhole` (public) and `CorentinLumineau/monorepo` (private, Free personal account). `.../issues/1/parent` returns 404 only because issue 1 has no parent.
2. **Dependency mirroring already exists (closed #1217, ADR-027).** `scripts/pr-deps-sync.ts` -> `syncPrDependencies` (`scripts/lib/pr-dependencies.ts`) plus `scripts/lib/forge-adapter/dependencies.ts` and `github.ts` `nativeDependencies()` write native `blocked_by` edges for queue issues and read them back two-way with a three-way merge against `forge_deps.synced`, with 404/410 fail-open to PR-body lines and loud 403s (`forge-sync.md` section 6.8).
3. **The only gap for blocked-by is scope.** The sync visits entries passing `isOpenPr` (`scripts/lib/stack-parent.ts:234`, `pr != null` and not closed), so pre-PR `depends_on` edges are not on the forge, and `planPrDependencies` is PR-shaped (stack-first, restack rows). Widening it means designing a non-PR branch of that planner and about one GET per queue issue per sync (rate-limit cost on a 100+ entry queue).
4. **Sub-issues are the real new work.** `epic_parent` comes from `Part of #N` and is deliberately not written back (`forge-sync.md` section 6.5). Native sub-issues need a new adapter surface (`POST issues/{n}/sub_issues` by global id, `GET .../parent`), a Gitea/GitLab parity decision, and a new two-way merge key. The queue DAG treats `epic_parent` as non-blocking, so the forge would show a tree the queue never schedules by.
5. **Value is visibility only.** The queue stays the SSOT and no scheduling, merge-gate or review behaviour changes.

## Touch-Paths
N/A - no code change planned while halted.

## If the owner overrides the halt (smallest viable slice)
- Widen the `isOpenPr` filter in `syncPrDependencies` to any non-terminal entry with `depends_on`, with a non-PR branch in `planPrDependencies` (no restack), reusing `getDependencies`/`setDependencies` unchanged.
- Candidate files: `scripts/lib/pr-dependencies.ts` (+ test), `scripts/lib/forge-adapter/dependencies.ts` and `github.ts` only if sub-issues are included, `src/references/forge-sync.md`, `src/references/queue-dag.md`, `documentation/decisions/INDEX.md` (new ADR for sub-issues).
- Defer sub-issues to a separate issue with its own ADR; cap the per-sync read budget.

## Why-no-plan
Priority 21 < 30 and the dominant sub-capability (blocked-by mirroring) is already shipped.

## Rollback
N/A
