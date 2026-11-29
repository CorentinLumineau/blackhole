---
type: plan
summary: "Plan for issue 1512: record state kind (tracked or local) for every campaign and refuse a tracked .blackhole write behind origin/<target_branch>; library, CLI, doctor row and protocol step"
status: current
review_trigger: "on issue-close #1512"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan: state kind per repo and the tracked-state-behind-origin refusal, for every campaign

## Objective
For every campaign (a single-repo campaign is the one-repo case; a multi-repo campaign calls it once per repo), know whether `.blackhole/` is `tracked` (committed on the target branch, as in the monorepo) or `local` (gitignored), and refuse a state write to a `tracked` repo whose `.blackhole/` is behind `origin/<target_branch>`. A refusal names the repo and the branch; a `local` repo is never fetched and never refused. Owner direction on this issue: the guard is about all campaigns, not only multi-repo ones, and the plugin itself must be aware of it (a stale tracked copy was edited in a real run). So the slice delivers: a pure library, a one-command CLI that defaults to the current repo and `target_branch` from `.blackhole/config.json`, a `doctor` row that reports the kind and the behind state at every start, and a mandatory first step in the state Write protocol. The declared per-repo `state_kind` carried by the future `campaign.repos[]` entry (#1509) is just the optional `--kind` argument; no config key is added here.

**Dependency**: none. The issue says it depends on the `campaign.repos[]` slice (#1509, open, not on `origin/main`), but with the global scope the single-repo path needs nothing from it; #1509 only passes its entry's `repo`, `path`, `target_branch` and `kind` through. Implementable and testable now.

## Touch-Paths
- `scripts/lib/repo-state-kind.ts` (new: `detectStateKind`, `trackedStateBehind`, `checkStateWrite`)
- `scripts/lib/repo-state-kind.test.ts` (new)
- `scripts/repo-state-guard.ts` (new CLI: `check`)
- `scripts/repo-state-guard.test.ts` (new: usage, defaults and exit codes only)
- `scripts/doctor.ts` and `scripts/doctor.test.ts` (one new advisory check `checkStateKind`, wired into `runDoctorChecks`)
- `src/references/blackhole-state.md` (Write protocol step 0 plus one short subsection, see Documentation Impact)
- Generated from `src/references/blackhole-state.md` by `bun run build`, plus all generated dist trees per `scripts/lib/build/targets.ts`: never hand-edited.
- Not touched: `src/references/config-template.md` and `scripts/checks/config-registration.check.ts` (no config key is added; `campaign.repos[]` and its registration are #1509), `scripts/lib/state-branch.ts` and `scripts/lib/run-context.ts` (the existing `state_store: local | branch` is a different axis, see Conventions), `contributor-contract.json` (absent in this repo; no owner-gated path is touched).

## Documentation Impact
`src/references/blackhole-state.md`: Write protocol gains a step 0 "tracked-state freshness" (run `repo-state-guard.ts check` before the snapshot, every campaign, skip nothing; a refusal stops the write and the orchestrator pulls or rebases first), and a subsection "State kind per repo" with the two kinds, how `detectStateKind` decides, the refusal message, the CLI line, the doctor row, and one sentence that this is not the `state_store: local | branch` axis. Generated trees follow from the build. No ADR; no `documentation/decisions/INDEX.md` change.

## Codebase Conventions
- Two different "state store" words exist. `state_store: 'local' | 'branch'` (`scripts/lib/run-context.ts:48`) says whether the disk outlives the session (ADR-049). The new axis is whether `.blackhole/` is git-tracked in the consumer repo. Name the type `StateKind = 'tracked' | 'local'` and the field `state_kind`; the doc paragraph says so.
- Git access: `spawnSync('git', args, { cwd, encoding: 'utf-8' })` as in `scripts/lib/state-branch.ts:15-20`; never a shell string, never `execSync`. Prefer real temp repos (`withTempDir`, `runGit` from `scripts/lib/test-fixtures.ts`, bare-remote pattern at `scripts/lib/state-branch.test.ts:44-60`) over mocks.
- CLI shape: `parseFlags` / `unknownFlagKeys` from `scripts/lib/argv-flags.ts`, a `USAGE` constant, `main(): number` returning 0 ok, 1 refused, 2 usage, as `scripts/state-branch.ts`. Do not re-implement flag parsing (V-INT-02). Defaults: `--path` = cwd, `--target-branch` and `--repo` read from `.blackhole/config.json` (`target_branch`, `repo`, required keys per `scripts/doctor.ts` `REQUIRED_CONFIG_KEYS`) via `readJsonFile` from `scripts/lib/fs.ts`; an explicit flag wins.
- Doctor row shape: `DoctorCheck = { id, severity, ok, detail }` (`scripts/doctor.ts:15`), `WARN` severity (it informs, `exitCodeFromChecks` must not fail on it), inserted after the config-valid branch of `runDoctorChecks` so it only runs when config parses. It reuses `checkStateWrite`; it never reimplements detection (V-DRY-01).
- "Behind" means: commits on `origin/<target_branch>` that touch `.blackhole/` and are not in `HEAD` (`git rev-list --count HEAD..origin/<branch> -- .blackhole`). Uncommitted local edits to `.blackhole/` are normal for a tracked repo mid-campaign and must not count; commits on origin touching other paths must not count either.
- A `tracked` check fetches only `origin <target_branch>` (`git fetch --quiet origin <branch>`). A fetch failure refuses (fail closed, reason `fetch_failed`): "cannot verify" is not "fresh".
- No PreToolUse blocking hook (ADR-065): the refusal is a command the orchestrator runs before a state write per `blackhole-state.md`, not a hook.
- Declared kind (the optional `--kind`, later from a `repos[]` entry) wins over detection; detection (`git ls-files -- .blackhole` non-empty is `tracked`) is the fallback.
- Comments: one canonical rationale at `StateKind`'s definition, referenced by name elsewhere; no issue numbers in source comments (V-DOC-05/06).

## Task Steps
1. Write `repo-state-kind.test.ts` first (red), then the library, then the CLI and its test, then the doctor row and its test, then the doc.
2. `repo-state-kind.ts` exports: `type StateKind`, `detectStateKind(repoPath): StateKind`, `trackedStateBehind(repoPath, targetBranch, remote = 'origin'): { behind: number } | { error: string }`, `type StateWriteCheck = { ok: true; kind: StateKind } | { ok: false; kind: 'tracked'; reason: 'behind' | 'fetch_failed'; behind: number | null; message: string }`, `checkStateWrite({ repo, path, targetBranch, kind?, remote? }): StateWriteCheck`. A `local` kind returns `{ ok: true, kind: 'local' }` without fetch or rev-list.
3. Refusal message (exact shape, asserted by test): `Refusing to write tracked .blackhole state in <repo>: it is <n> commit(s) behind origin/<branch>. Run git pull --rebase origin <branch> in <path>, then retry.` The `fetch_failed` variant: `Refusing to write tracked .blackhole state in <repo>: cannot verify it against origin/<branch> (<git error>).`
4. CLI: `bun run scripts/repo-state-guard.ts check [--repo <owner/name>] [--path <dir>] [--target-branch <branch>] [--kind tracked|local] [--remote <name>]`. Prints `State: <repo> <kind>, writable.` on success; the message to stderr on refusal.
5. Doctor: `checkStateKind(repoRoot, config)` returns id `state-kind`, severity `WARN`, `ok: true` with detail `<kind>` for local or fresh tracked, `ok: false` with the refusal message when tracked and behind or unverifiable. Skip (no row) when `repoRoot` is a bare checkout with no git.
6. Doc: Write protocol step 0 and the subsection, then `bun run build` twice, then `bun run verify`.

## Task Breakdown
- [ ] **Write failing tests (lib)**: `scripts/lib/repo-state-kind.test.ts` with real temp repos and a bare remote: (a) repo with gitignored `.blackhole/` and no remote gives `{ ok: true, kind: 'local' }` and runs no fetch; (b) tracked repo level with origin gives `ok: true, kind: 'tracked'`; (c) a second clone pushes a commit touching `.blackhole/queue.json`, the first clone is refused with `reason: 'behind'`, `behind: 1`, message containing the repo name and the branch name; (d) a second-clone commit touching only `src/x.ts` does not refuse; (e) an uncommitted edit to a tracked `.blackhole/queue.json` does not refuse; (f) declared `kind: 'local'` on a repo with tracked state skips the check, declared `kind: 'tracked'` on a repo with no tracked files is checked; (g) an unreachable remote on a tracked repo gives `reason: 'fetch_failed'`. -- **AC**: `bun test scripts/lib/repo-state-kind.test.ts` fails before the library exists (module not found), then passes with all seven cases.
- [ ] **Implement the library**: `scripts/lib/repo-state-kind.ts` per Task Steps 2-3. -- **AC**: the lib test passes; `grep -n "execSync\|shell: true" scripts/lib/repo-state-kind.ts` returns nothing; typecheck inside `bun run verify` reports no error in the file.
- [ ] **CLI and its test**: `scripts/repo-state-guard.ts` and `scripts/repo-state-guard.test.ts` spawning `bun run scripts/repo-state-guard.ts` against temp repos. -- **AC**: exit 1 with the refusal on stderr naming repo and branch for a tracked-behind repo run from its own cwd with no flags (defaults from `.blackhole/config.json`); exit 0 and `State: <repo> local, writable.` for a local repo; exit 2 with USAGE for an unknown flag or when no repo can be resolved; `bun test scripts/repo-state-guard.test.ts` exits 0.
- [ ] **Doctor awareness**: `checkStateKind` in `scripts/doctor.ts`, wired in `runDoctorChecks`, tested in `scripts/doctor.test.ts`. -- **AC**: `bun test scripts/doctor.test.ts` passes with new cases: tracked-behind repo yields `{ id: 'state-kind', severity: 'WARN', ok: false }` whose detail names the repo and branch, local repo yields `ok: true`; `exitCodeFromChecks` over a list containing only that failing WARN row returns 0.
- [ ] **Document**: the `blackhole-state.md` step 0 and subsection of Documentation Impact. -- **AC**: `grep -c "repo-state-guard.ts check" src/references/blackhole-state.md` is at least 2 (step 0 and subsection) and the subsection names both kinds and the distinction from `state_store`; `bun run build` run twice leaves the second run with no diff (`git status --short` identical after both runs); the generated copies under `plugins/`, `skills/`, `references/` carry the same paragraph.
- [ ] **Verify integrity**: `bun run verify`. Never the full `bun test` suite. -- **AC**: exit 0, output quoted in the completion evidence; no file outside Touch-Paths and the generated trees is modified.

## Story Impact
None: blackhole has no user-story catalog; this slice adds an internal guard, a doctor row and a reference paragraph.
