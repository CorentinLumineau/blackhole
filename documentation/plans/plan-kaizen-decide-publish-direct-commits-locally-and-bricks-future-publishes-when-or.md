---
type: plan
summary: "fix(decide-round): refuse decide_publish direct when HEAD is behind origin target branch on non-.blackhole commits"
status: archived
outcome: implemented
review_trigger: "on issue-close #4116"
created: 2026-12-30
last_updated: 2026-12-30
issue: "#4116"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan #4116 — Refuse `decide_publish: "direct"` When Local Target Branch Is Behind Origin

## Problem & Objective

In tracked-state repos configured with `decide_publish: "direct"`, `publishDecideState` (`scripts/lib/campaign-status/decide-round.ts`) verified `.blackhole/` staleness via `checkStateWrite` (`git rev-list --count HEAD..origin/<targetBranch> -- .blackhole`) and checked `origin/<targetBranch>..HEAD` for local unpushed commits, but never checked overall `HEAD..origin/<targetBranch>`. Whenever `origin/<targetBranch>` advanced on non-`.blackhole/` files (such as any merged code PR), `publishDecideState` called `deps.commitAndPush`, creating a local commit on the target branch before `git push` failed non-fast-forward. That stranded an unpushed commit on local `HEAD`, causing every subsequent `decide_publish: "direct"` call to fail permanently with `HEAD has 1 unpushed commit(s) ahead of origin/<targetBranch>`.

Check `git rev-list --count HEAD..origin/${input.targetBranch}` across all paths before calling `deps.commitAndPush`, failing closed on malformed/negative/`NaN`/errored counts and refusing cleanly without advancing `HEAD` whenever `behind > 0`.

## Scope

- Update `publishDecideState` in `scripts/lib/campaign-status/decide-round.ts` to validate both `origin/${input.targetBranch}..HEAD` and `HEAD..origin/${input.targetBranch}` counts via a strict `parseCommitCount` helper, refusing without calling `deps.commitAndPush` when `behind > 0` or either count is non-numeric/negative/`NaN`/unsafe, and failing cleanly when `git` throws.
- Add optional `git` dependency on `PublishDeps` (defaulting to `state-branch`'s `git`) while preserving full compatibility with existing callers and tests.
- Add real-git and mocked unit regression tests in `scripts/lib/campaign-status/decide-round.test.ts` covering non-`.blackhole/` commits on `origin/main`, recovery after `git merge --ff-only origin/main`, malformed `rev-list` output, and `rev-list` git errors.
- Rebuild generated mirrors (`.cursor/`, `plugins/blackhole/`, `plugins/blackhole-claude/`) via `bun run build`.
- Stage and carry this plan into `documentation/plans/` and update `documentation/INDEX.md`.

## Touch-Paths

- `scripts/lib/campaign-status/decide-round.ts`
- `scripts/lib/campaign-status/decide-round.test.ts`
- `.cursor/scripts/lib/campaign-status/decide-round.ts` (build-synced copy via `bun run build`)
- `plugins/blackhole/scripts/lib/campaign-status/decide-round.ts` (build-synced copy via `bun run build`)
- `plugins/blackhole-claude/scripts/lib/campaign-status/decide-round.ts` (build-synced copy via `bun run build`)
- `documentation/plans/` (carried plan via `carry-staged-artifacts.ts`)
- `documentation/INDEX.md`

## Acceptance Criteria

- Before calling `deps.commitAndPush`, `publishDecideState` checks `git rev-list --count HEAD..origin/${input.targetBranch}` (all paths) and returns `{ status: 'refused', target: 'target-branch', reason: ... }` without committing when `behind > 0`.
- Non-numeric, negative, `NaN`, unsafe, or errored `rev-list --count` results fail closed without calling `deps.commitAndPush`.
- Regression tests in `scripts/lib/campaign-status/decide-round.test.ts` reproduce `origin/main` advancing on a non-`.blackhole/` file under `decide_publish: "direct"`, verifying `HEAD` is not advanced, zero unpushed commits are stranded, and fast-forwarding unblocks future publishes.

## Documentation Impact

`docs_governance.enabled` is `true`; no public CLI flags, schemas, or ADRs change. Only this carried plan and its row in `documentation/INDEX.md` are added.

## Verification

- `bun test scripts/lib/campaign-status/decide-round.test.ts`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
- `bun run scripts/route-artifacts.ts --campaign-dir <abs .blackhole> --issue 4116 --phase pr --diff-file <path>`
- `bun run scripts/staged-promotion-sweep.ts --campaign-dir <abs .blackhole> --repo-root "$PWD" --ref HEAD --issue 4116 --check`
