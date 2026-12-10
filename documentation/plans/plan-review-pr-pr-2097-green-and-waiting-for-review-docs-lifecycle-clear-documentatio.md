---
type: plan
summary: "Review, unblock and merge PR #2097 (documentation lifecycle debt clearance)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2119"
created: 2026-12-09
last_updated: 2026-12-09
---

# Plan - Issue #2119

## Objective
Bring PR #2097 (`docs(lifecycle): clear documentation lifecycle debt (#2093)`, branch `antigravity/issue-2093`) to a terminal state: an independent review verdict and, if approved, a merge. Gain 6, Effort 2, Priority 54 (>= 30, proceeds). Live state at plan time: the PR is OPEN, `review:pending`, and now reports `mergeable=CONFLICTING`, `mergeStateStatus=DIRTY` (the issue body said CLEAN), 95 docs-only files, so a conflict against `main` must be resolved before any merge.

## Touch-Paths
- `documentation/INDEX.md`
- `documentation/architecture/retrospective-blackhole.md`
- `documentation/audits/*.md`
- `documentation/plans/*.md`
- `documentation/reviews/*.md`

Edits happen only on PR #2097 branch `antigravity/issue-2093` (a conflict resolution, if needed). No source, script or build file changes.

## Documentation Impact
None - the PR itself is the documentation change; this task reviews and lands it. `documentation/INDEX.md` is generated and is regenerated, never hand-edited.

## Task Steps
1. Refresh PR facts: `gh pr view 2097 --json mergeable,mergeStateStatus,headRefOid,labels`. If already merged or closed, record that and stop.
2. Resolve the conflict. Conflicts in `documentation/INDEX.md` are resolved by regeneration (`doc-governance.md` § INDEX.md Maintenance): rebase the branch on `origin/main`, then run `bun run scripts/generate-doc-index.ts --write` and `--check`. Any conflict in another file is resolved by taking main for non-lifecycle content and keeping only the lifecycle frontmatter change (`status`, `outcome`, `last_updated`).
3. Review the diff independently (reviewer role): each changed doc has a status in the lifecycle enum (`current|deprecated|archived`), `outcome` only `implemented|not-planned`, plans archived only when their issue is merged/closed in `queue.json` or on the forge (`doc-lifecycle-sweep.ts` report mode), and no doc content body rewritten beyond frontmatter and index rows (`V-DOC-GOV-04`).
4. Run `bun run scripts/generate-doc-index.ts --check` and `bun run scripts/doc-lifecycle-sweep.ts` (report mode) on the branch; quote output. Confirm CI is green on the new head (`gh pr checks 2097`).
5. Post the verdict label `review:approved` or `review:changes-requested`. If approved and CI is green, merge via the campaign merge gate (`merge-gate.md`; the issue text names `scripts/merge-pr.sh`, which does not exist in this checkout, so use the documented merge path, e.g. `scripts/merge-batch.ts`/`merge-train.ts`, never a direct push to main).

## Task Breakdown
- [ ] **Refresh and conflict resolution**: rebase `antigravity/issue-2093` on `origin/main`, regenerate `documentation/INDEX.md`. — **AC**: `gh pr view 2097 --json mergeable --jq .mergeable` returns `MERGEABLE` and `bun run scripts/generate-doc-index.ts --check` exits 0.
- [ ] **Independent review**: audit lifecycle metadata of the 95 files per Task Step 3. — **AC**: a verdict label (`review:approved` or `review:changes-requested`) is present on PR #2097 and `doc-lifecycle-sweep.ts` report output is quoted.
- [ ] **Merge if approved**: land via the merge gate after CI is green. — **AC**: `gh pr view 2097 --json state --jq .state` returns `MERGED`, or the verdict is `review:changes-requested` with findings in the ledger.
- [ ] **Verify integrity**: `bun run verify` doc-health checks clean on the merged head. — **AC**: V-DOCHEALTH-01/02/04 pass, output quoted.

## Sprint Contract
Done when PR #2097 is no longer `review:pending` and is merged (approved) or carries filed, ledger-recorded change requests. Open risk: base drift keeps re-conflicting `documentation/INDEX.md`; mitigation is regenerate-on-conflict, abort and re-review if a non-INDEX file conflicts in a way that changes doc body content.
