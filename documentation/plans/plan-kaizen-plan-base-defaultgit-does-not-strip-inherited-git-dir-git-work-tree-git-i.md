---
type: plan
summary: "Strip inherited GIT_DIR, GIT_WORK_TREE, and GIT_INDEX_FILE in plan-base defaultGit via cleanGitEnv() (issue 4119)"
status: archived
outcome: implemented
review_trigger: "on issue-close #4119"
created: 2026-12-30
last_updated: 2026-12-30
issue: "#4119"
track: quick
---

# Plan: strip inherited git repo env vars in plan-base defaultGit

## Objective

Pass `cleanGitEnv()` from `scripts/lib/git-env-guard.ts` into `gitSpawnGuard(args, cleanGitEnv())` inside `defaultGit` in `scripts/lib/plan-base.ts` so inherited `GIT_DIR`, `GIT_WORK_TREE`, and `GIT_INDEX_FILE` cannot override `-C <repoRoot>` while preserving `GIT_TERMINAL_PROMPT=0` and `GIT_NETWORK_TIMEOUT_MS` for network subcommands.

## Touch Paths

- `scripts/lib/plan-base.ts`
- `scripts/lib/plan-base.test.ts`
- Mirrored build outputs (`.cursor/scripts/lib/plan-base.ts`, `plugins/blackhole/scripts/lib/plan-base.ts`, `plugins/blackhole-claude/scripts/lib/plan-base.ts`)

## Verification

1. Add a TDD regression test in `scripts/lib/plan-base.test.ts` calling `checkPlanBaseAncestry` (local and `fetch: true`) and `checkCampaignPlanBase` with `GIT_DIR`, `GIT_WORK_TREE`, and `GIT_INDEX_FILE` pointed at a foreign repo (restored in `finally`).
2. Confirm red before the fix and green after passing `cleanGitEnv()` to `gitSpawnGuard`.
3. Run `bun run build`, `bun test scripts/lib/plan-base.test.ts`, and `bun run scripts/generate-doc-index.ts --check`.
