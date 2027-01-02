---
type: plan
summary: "Resolve campaignDir before computing repoRoot in loadStagedInput so relative paths like '.' resolve staged files against the repository root (issue 4172)"
status: current
review_trigger: "on file change"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: resolve campaignDir before computing repo root in `loadStagedInput`

Issue #4172. `loadStagedInput` in `scripts/lib/staged-promotion-sweep.ts` computed `path.resolve(path.dirname(campaignDir), staged)` without resolving `campaignDir` first. When invoked with `campaignDir = "."` from inside `<repo>/.blackhole`, `path.dirname(".")` returned `"."` instead of `<repo>`, causing `stagedPathExists` to return `false` (`staged_path_missing`) and `readStaged` to return `null`.

## Changes

1. Compute `const repoRoot = path.dirname(path.resolve(campaignDir));` once inside `loadStagedInput` and resolve staged paths with `path.resolve(repoRoot, staged)`.
2. Add a falsifiable unit test in `scripts/lib/staged-promotion-sweep.test.ts` calling `loadStagedInput('.', '7')` from inside a temp `<repo>/.blackhole` directory (restoring `process.chdir` in `finally`), verifying `stagedPathExists` returns `true` and `readStaged` returns the staged file content.
3. Rebuild compiled plugin mirrors (`bun run build`) and regenerate the documentation index (`bun run scripts/generate-doc-index.ts`).
