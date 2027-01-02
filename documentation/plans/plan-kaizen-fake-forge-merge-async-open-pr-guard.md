---
type: plan
summary: "Guard fake-forge enqueueMergeAsync and pollMergeAsync with isOpenPr so closed or already-merged PRs cannot merge (issue #4181)"
status: current
review_trigger: "on issue-close #4181"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: Guard fake-forge merge-async routes with `isOpenPr`

Issue #4181. `mergePull` (`scripts/lib/e2e/fake-forge-pull-routes.ts`) guards against non-open PRs via `isOpenPr(current)` before checking `sha`, returning HTTP 405. `enqueueMergeAsync` and `pollMergeAsync` omitted that guard, allowing closed-unmerged or already-merged PRs to call `markPrMerged`, set `merged_at`, close linked `Closes #N` issues, and emit duplicate `pr-merge-async` writes.

## Changes

1. In `enqueueMergeAsync` (`scripts/lib/e2e/fake-forge-pull-routes.ts`), compute `current = prRow(state.prs[idx], state.repo)` and reject `!isOpenPr(current)` with HTTP 405 (`gh: Pull Request is not mergeable (HTTP 405)\n`) before validating `body.sha`, recording no write and leaving state unchanged.
2. In `pollMergeAsync` (`scripts/lib/e2e/fake-forge-pull-routes.ts`), when `entry.status !== 'merged'` and `!isOpenPr(prRow(state.prs[idx], state.repo))`, transition the async job to `status: 'failed'` and return `{ status: 'failed', details: { uuid, message: 'Pull Request is not mergeable' } }` without calling `markPrMerged`, while preserving idempotent re-polling of already-`merged` jobs.
3. Add falsifiable unit tests in `scripts/lib/e2e/fake-forge-pull-routes.test.ts` covering closed-unmerged and already-merged `enqueueMergeAsync` refusals (including 405 precedence over 409), closed-before-completion `pollMergeAsync` failures (both enqueued and pending), and idempotent re-polling of already-merged jobs.
4. Regenerate `documentation/INDEX.md` (`bun run scripts/generate-doc-index.ts --write`) and verify narrow checks (`bun run build`, `bun run scripts/generate-doc-index.ts --check`, `bun test scripts/lib/e2e/fake-forge-pull-routes.test.ts scripts/lib/e2e/fake-forge.test.ts`, `bun run typecheck`).
