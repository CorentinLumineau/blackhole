---
type: plan
summary: "Plan for issue 1512: record each repo's state kind (tracked or local) and refuse a tracked .blackhole write behind origin/<target_branch>; library, CLI and protocol paragraph"
status: archived
outcome: implemented
review_trigger: "on issue-close #1512"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan: per-repo state-store kind and the tracked-state-behind-origin refusal

## Objective
For a multi-repo campaign, record per repo whether `.blackhole/` is `tracked` (committed on the target branch, as in a consumer such as the monorepo) or `local` (gitignored), and refuse a state write to a `tracked` repo whose `.blackhole/` is behind `origin/<target_branch>`. A refusal names the repo and the branch; a `local` repo is never fetched, never refused. Delivered as a pure library plus a one-command CLI plus a protocol paragraph. The `campaign.repos[]` config key that will carry the declared kind belongs to #1509 and is not touched here.

**Dependency (orchestrator gate)**: #1512 "Depends on the campaign.repos[] slice" (#1509, open, not on `origin/main`; slice 1 PR #1514 closed unmerged, so no multi-repo code exists yet). This plan is deliberately self-contained: the library takes `{repo, path, target_branch, kind?}` as plain arguments, so it is implementable and testable now and #1509 only has to pass its entry through. Dispatch the implementer after #1509 lands if the owner wants the wiring proof in the same wave; otherwise this slice ships standalone and #1509 consumes it. Not a blocker for planning.

## Touch-Paths
- `scripts/lib/repo-state-kind.ts` (new: `detectStateKind`, `trackedStateBehind`, `checkStateWrite`)
- `scripts/lib/repo-state-kind.test.ts` (new)
- `scripts/repo-state-guard.ts` (new CLI: `check`)
- `scripts/repo-state-guard.test.ts` (new: usage and exit codes only)
- `src/references/blackhole-state.md` (one short subsection, see Documentation Impact)
- Generated from `src/references/blackhole-state.md` by `bun run build`, plus all generated dist trees per `scripts/lib/build/targets.ts`: never hand-edited.
- Not touched: `src/references/config-template.md` and `scripts/checks/config-registration.check.ts` (no config key is added here; `campaign.repos[]` and its registration are #1509), `scripts/lib/state-branch.ts` and `scripts/lib/run-context.ts` (the existing `state_store: local | branch` is a different axis, see Conventions), `contributor-contract.json` (absent in this repo; no owner-gated path is touched).

## Documentation Impact
`src/references/blackhole-state.md` gains a subsection "State kind per repo (multi-repo)": the two kinds, how `detectStateKind` decides, the refusal rule and message, the CLI line, and one sentence saying it is not the `state_store: local | branch` axis. Generated trees follow from the build. No ADR: this is a slice of the multi-repo model, which #1509 or the design issue records; no `documentation/decisions/INDEX.md` change.

## Codebase Conventions
- Two different "state store" words exist. `state_store: 'local' | 'branch'` (`scripts/lib/run-context.ts:48`) says whether the disk outlives the session (ADR-049). The new axis is whether `.blackhole/` is git-tracked in the consumer repo. Name the new type `StateKind = 'tracked' | 'local'` and the field `state_kind` to avoid a second meaning for `state_store`; the doc paragraph says so.
- Git access: `spawnSync('git', args, { cwd, encoding: 'utf-8' })` as in `scripts/lib/state-branch.ts:15-20`; never a shell string, never `execSync`. Take an injectable `git` function parameter defaulting to that helper only if a test needs it; prefer real temp repos (`withTempDir`, `runGit` from `scripts/lib/test-fixtures.ts`, bare-remote pattern at `scripts/lib/state-branch.test.ts:44-60`) over mocks (V-TEST rules: wiring against real collaborators).
- CLI shape: `parseFlags` / `unknownFlagKeys` from `scripts/lib/argv-flags.ts`, a `USAGE` constant, `main(): number` returning 0 ok, 1 refused, 2 usage, as `scripts/state-branch.ts`. Do not re-implement flag parsing (V-INT-02).
- "Behind" means: commits on `origin/<target_branch>` that touch `.blackhole/` and are not in `HEAD` (`git rev-list --count HEAD..origin/<branch> -- .blackhole`). Uncommitted local edits to `.blackhole/` are normal for a tracked repo mid-campaign and must not count as behind; commits on origin that touch other paths must not count either.
- A `tracked` check fetches only `origin <target_branch>` (`git fetch --quiet origin <branch>`). A fetch failure refuses (fail closed, reason `fetch_failed`): the point of the guard is that a stale write corrupts state, so "cannot verify" is not "fresh".
- No PreToolUse blocking hook (ADR-065): the refusal is a command the orchestrator runs before a state write per `blackhole-state.md`, not a hook.
- Declared kind (from the future `repos[]` entry) wins over detection; detection (`git ls-files -- .blackhole` non-empty is `tracked`) is the fallback so a repo without the field still works.
- Comments: one canonical rationale at `StateKind`'s definition, referenced by name elsewhere; no issue numbers in source comments (V-DOC-05/06).

## Task Steps
1. Write `repo-state-kind.test.ts` first (red), then the library, then the CLI and its test, then the doc paragraph.
2. `repo-state-kind.ts` exports: `type StateKind`, `detectStateKind(repoPath): StateKind`, `trackedStateBehind(repoPath, targetBranch, remote = 'origin'): { behind: number } | { error: string }`, `type StateWriteCheck = { ok: true; kind: StateKind } | { ok: false; kind: 'tracked'; reason: 'behind' | 'fetch_failed'; behind: number | null; message: string }`, `checkStateWrite({ repo, path, targetBranch, kind? , remote? }): StateWriteCheck`. A `local` kind returns `{ ok: true, kind: 'local' }` without running fetch or rev-list.
3. Refusal message (exact shape, asserted by test): `Refusing to write tracked .blackhole state in <repo>: it is <n> commit(s) behind origin/<branch>. Run git pull --rebase origin <branch> in <path>, then retry.` The `fetch_failed` variant: `Refusing to write tracked .blackhole state in <repo>: cannot verify it against origin/<branch> (<git error>).`
4. CLI: `bun run scripts/repo-state-guard.ts check --repo <owner/name> --path <dir> --target-branch <branch> [--kind tracked|local] [--remote <name>]`. Prints `State: <repo> <kind>, writable.` on success; prints the message to stderr on refusal.
5. Doc subsection in `src/references/blackhole-state.md`, then `bun run build` twice, then `bun run verify`.

## Task Breakdown
- [ ] **Write failing tests (lib)**: `scripts/lib/repo-state-kind.test.ts` with real temp repos and a bare remote: (a) repo with gitignored `.blackhole/` and no remote at all gives `{ ok: true, kind: 'local' }` and runs no fetch; (b) tracked repo level with origin gives `ok: true, kind: 'tracked'`; (c) a second clone pushes a commit touching `.blackhole/queue.json`, the first clone is refused with `reason: 'behind'`, `behind: 1`, and a message containing both the repo name and the branch name; (d) a second-clone commit touching only `src/x.ts` does not refuse; (e) an uncommitted edit to a tracked `.blackhole/queue.json` does not refuse; (f) declared `kind: 'local'` on a repo that has tracked state skips the check, declared `kind: 'tracked'` on a repo with no tracked files is checked; (g) an unreachable remote on a tracked repo gives `reason: 'fetch_failed'`. — **AC**: `bun test scripts/lib/repo-state-kind.test.ts` fails before the library exists (module not found), then passes with all seven cases.
- [ ] **Implement the library**: `scripts/lib/repo-state-kind.ts` per Task Steps 2-3. — **AC**: the lib test passes; `grep -n "execSync\|shell: true" scripts/lib/repo-state-kind.ts` returns nothing; `bunx tsc --noEmit -p .` (or the repo's typecheck inside `bun run verify`) reports no error in the file.
- [ ] **CLI and its test**: `scripts/repo-state-guard.ts` and `scripts/repo-state-guard.test.ts` spawning `bun run scripts/repo-state-guard.ts` against a temp tracked-behind repo. — **AC**: exit 1 with the refusal on stderr naming repo and branch for the behind repo; exit 0 and `State: <repo> local, writable.` for a local repo; exit 2 with USAGE for a missing `--repo` or an unknown flag; `bun test scripts/repo-state-guard.test.ts` exits 0.
- [ ] **Document**: the `blackhole-state.md` subsection of Documentation Impact. — **AC**: `grep -c "repo-state-guard.ts check" src/references/blackhole-state.md` is at least 1 and the subsection names both kinds and the distinction from `state_store`; `bun run build` run twice leaves the second run with no diff (`git status --short` identical after both runs); the generated copies under `plugins/`, `skills/`, `references/` carry the same paragraph.
- [ ] **Verify integrity**: `bun run verify`. Never the full `bun test` suite. — **AC**: exit 0, output quoted in the completion evidence; no file outside Touch-Paths and the generated trees is modified.

## Story Impact
None: blackhole has no user-story catalog; this slice adds an internal guard and a reference paragraph.
