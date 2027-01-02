---
type: plan
summary: "Bind fake-forge handlePrCreate head ref to ctx.branch when --head/-H is omitted (issue #4178)"
status: current
review_trigger: "on issue-close #4178"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: Resolve `ctx.branch` in fake-forge `handlePrCreate`

Issue #4178. Two defects prevented `gh pr create` without `--head`/`-H` from binding a PR to the checked-out branch:

1. `handlePrCreate` in `scripts/lib/e2e/fake-forge-porcelain.ts` ignored `ctx.branch` and defaulted `head` to `'HEAD'` whenever `--head`/`-H` was omitted.
2. `PR_CONTEXT_VERBS` in `scripts/e2e-forge.ts` only listed `'view'`, `'checks'`, and `'diff'`, so the CLI entrypoint never populated `ctx.branch` when invoking `gh pr create`.

As a result, `createPull` stored `head: { ref: 'HEAD', sha: shaOf('HEAD') }`, bypassed `ctx.headSha(ctx.branch)`, and broke subsequent branch-scoped `gh pr view`, `gh pr checks`, `gh pr diff`, and `followHeads` lookups.

## Changes

1. Destructure `ctx` in `handlePrCreate` (`scripts/lib/e2e/fake-forge-porcelain.ts`) and resolve `head` as `flagValue(rest, '--head', '-H') ?? ctx.branch ?? 'HEAD'`.
2. Add `'create'` to `PR_CONTEXT_VERBS` in `scripts/e2e-forge.ts` so the CLI entrypoint populates `ctx.branch` via `currentBranch()` for `gh pr create`.
3. Add falsifiable unit tests in `scripts/lib/e2e/fake-forge-porcelain.test.ts` verifying:
   - `pr create` without `--head`/`-H` under `{ branch, headSha }` binds `head.ref` to `ctx.branch` and `head.sha` to `ctx.headSha(ctx.branch)`, and an immediate `pr view` under `{ branch }` resolves that PR.
   - Explicit `--head` and `-H` still override `ctx.branch`.
   - Omitting both `--head`/`-H` and `ctx.branch` still falls back to `'HEAD'`.
4. Add an end-to-end CLI test in `scripts/e2e-forge.test.ts` running `scripts/e2e-forge.ts` in a temporary git checkout on a feature branch: `gh pr create` without `--head`/`-H` records `head.ref` and `head.sha` from the branch and origin, writes `refs/pull/<n>/head`, and allows an immediate `gh pr view` without a PR number to resolve the PR.
5. Rebuild compiled plugin mirrors (`bun run build`) and regenerate `documentation/INDEX.md` (`bun run scripts/generate-doc-index.ts --write`).
