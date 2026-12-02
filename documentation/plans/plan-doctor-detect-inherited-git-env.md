---
type: plan
summary: "Doctor D-GITENV-01 BLOCK row detecting inherited GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE that redirect git away from the campaign repo (issue #1777)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1777"
created: 2026-12-02
last_updated: 2026-12-02
---

# Plan - Issue #1777

## Objective

`bun run scripts/doctor.ts` fails closed (BLOCK row `D-GITENV-01`) when an inherited `GIT_DIR`, `GIT_WORK_TREE` or `GIT_INDEX_FILE` makes git resolve to a different repository, worktree or index than the one `cwd` names. Root cause: those variables override `cwd` for every bare `git` call, so doctor's own git-backed checks (`D-FORGE-01` origin detection, `state-kind`) silently inspect another repo. Priority: Gain 6 x (11 - Effort 3) = 48 (>= 30).

Scope decision (Pareto): ship the detector as a shared helper plus the doctor row. `campaign-status.ts target` and other git helpers are out of scope here; the helper is exported so each can adopt it in its own follow-up (ledger/forge issue by the orchestrator), not folded into this PR.

## Touch-Paths
- `scripts/lib/git-env-guard.ts` (new: `inheritedGitEnvConflict`)
- `scripts/lib/git-env-guard.test.ts` (new)
- `scripts/doctor.ts` (new `checkGitEnv`, wired first in `runDoctorChecks`, before any git-backed check)
- `scripts/doctor.test.ts` (new `checkGitEnv` describe + wiring test)
- `src/references/config-template.md` is NOT touched. No dist trees change (no `src/**` edit), so `bun run build` yields no diff.

No path above is owner-gated; the repo has no `contributor-contract.json`.

## Codebase Conventions
- Doctor rows are `DoctorCheck = {id, severity, ok, detail?}`; BLOCK for safety-critical (`D-CONFIG-01`, `D-FORGE-01`), exported `checkX` function per row, consumed in `runDoctorChecks` (`scripts/doctor.ts:328`).
- Git subprocess pattern: `spawnSync('git', args, { cwd, encoding: 'utf-8' })` (`scripts/lib/repo-state-kind.ts:14`, `scripts/doctor.ts:257`). Reuse that shape; add an `env` option rather than a new runner (V-INT-02).
- Tests: `bun:test`, temp repos via `runGit` from `scripts/lib/test-fixtures.ts`, env injection via the `withEnv`-style save/restore in `scripts/doctor.test.ts:272`. Pass env as a function parameter in the helper so unit tests never mutate `process.env`.
- Doctor must run with the real `process.env` in `main()`; tests pass an explicit env.

## Task Steps

1. **Helper `inheritedGitEnvConflict(repoRoot, env = process.env)`** in `scripts/lib/git-env-guard.ts`. Constant `GIT_REPO_ENV_VARS = ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE']`. If none is set (non-empty) in `env`, return `null` without spawning git. Otherwise run, in `repoRoot`, `git rev-parse --show-toplevel`, `--absolute-git-dir` and `--git-path index` twice: once with `env` as inherited and once with those three keys removed. Compare `fs.realpathSync` of each pair. Return `null` when all agree; otherwise `{ vars: string[] set, inherited: {toplevel, gitDir, index}, expected: {...} }`. Inherited probe failure (git exits non-zero while a var is set) counts as a conflict (fail closed); clean probe failure (not a git repo) returns `null` so a non-git dir adds no row, mirroring `checkStateKind`.
   - **AC**: `bun test scripts/lib/git-env-guard.test.ts` passes with cases: (a) no vars set -> `null` and a spy/counter shows git not spawned; (b) `GIT_DIR` pointing at a second temp repo's `.git` while `repoRoot` is repo A -> non-null, `vars` contains `GIT_DIR`, `inherited.toplevel` realpath-equals repo B; (c) `GIT_DIR`+`GIT_WORK_TREE` both set to repo A's own `.git`/root (same repo) -> `null` (red-before-green: case (b) fails against a stub returning `null`); (d) `GIT_INDEX_FILE` pointing outside repo A's git dir -> non-null; (e) empty-string var -> treated as unset; (f) symlinked path to same repo -> `null` (realpath compare).

2. **Doctor row `D-GITENV-01`**: `export function checkGitEnv(repoRoot, env = process.env): DoctorCheck | null` returning `{id:'D-GITENV-01', severity:'BLOCK', ok:false, detail}` on conflict, where `detail` names each set variable, the repo git resolved to, the repo cwd names, and the fix (`unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE`, or launch via `env -u`); `{... ok: true}` when a var is set but agrees; `null` when none set. In `runDoctorChecks`, push it first (before `D-VERIFY-01`, so every later git-backed check is already known-tainted) and skip nothing else (all checks still print).
   - **AC**: `bun test scripts/doctor.test.ts` passes with new cases: BLOCK row not ok and `exitCodeFromChecks([row])` is 1 on the cross-repo `GIT_DIR` fixture; row `null` with clean env; `runDoctorChecks(repoA)` with `GIT_DIR` set to repo B (via `withEnv`) returns `D-GITENV-01` as `checks[0]` with `ok: false`; same call with env cleared contains no `D-GITENV-01`.

3. **Verification (scoped, CI-first)**: through `with-test-lock` after the memory/load gate: `bun test scripts/lib/git-env-guard.test.ts scripts/doctor.test.ts`, then `bun run build` (no diff expected, no `src/` edit) and `bun run verify`. Push; CI on the head is the evidence. Never the full suite locally.
   - **AC**: both scoped test files exit 0; `git status --short` after `bun run build` shows no `dist`/generated diff; `bun run verify` exit 0 (note: `doctor.ts` D-VERIFY-01 runs verify, so run doctor tests with `DOCTOR_SKIP_VERIFY=1` where the existing tests already do).

## Quality notes
- V-TEST-11: case (b) and the doctor wiring test use two real distinct repos, so a no-op helper cannot pass.
- V-DRY-01/V-INT-02: no second git runner; `repo-state-kind.ts` untouched. A shared runner extraction is deliberately not done (two call sites, different return shapes).
- Out of scope, to file as follow-ups by the orchestrator: adopt `inheritedGitEnvConflict` in `campaign-status.ts target` and the worker/orchestrator git helpers; optionally a playbook line in `launch-gate.md` that a `D-GITENV-01` BLOCK stops a launch.
