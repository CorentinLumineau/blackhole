---
type: plan
summary: "Bind fake-forge handlePrCreate head ref to ctx.branch when --head/-H is omitted (issue #4178)"
status: current
review_trigger: "on issue-close #4178"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: Resolve `ctx.branch` in fake-forge `handlePrCreate`

Issue #4178. `handlePrCreate` in `scripts/lib/e2e/fake-forge-porcelain.ts` previously ignored `ctx.branch` and defaulted `head` to `'HEAD'` whenever `--head`/`-H` was omitted. As a result, `createPull` stored `head: { ref: 'HEAD', sha: shaOf('HEAD') }`, bypassed `ctx.headSha(ctx.branch)`, and broke subsequent branch-scoped `gh pr view`, `gh pr checks`, `gh pr diff`, and `followHeads` lookups.

## Changes

1. Destructure `ctx` in `handlePrCreate` (`scripts/lib/e2e/fake-forge-porcelain.ts`) and resolve `head` as `flagValue(rest, '--head', '-H') ?? ctx.branch ?? 'HEAD'`.
2. Add falsifiable unit tests in `scripts/lib/e2e/fake-forge-porcelain.test.ts` verifying:
   - `pr create` without `--head`/`-H` under `{ branch, headSha }` binds `head.ref` to `ctx.branch` and `head.sha` to `ctx.headSha(ctx.branch)`, and an immediate `pr view` under `{ branch }` resolves that PR.
   - Explicit `--head` and `-H` still override `ctx.branch`.
   - Omitting both `--head`/`-H` and `ctx.branch` still falls back to `'HEAD'`.
3. Rebuild compiled plugin mirrors (`bun run build`) and regenerate `documentation/INDEX.md` (`bun run scripts/generate-doc-index.ts --write`).
