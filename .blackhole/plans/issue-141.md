---
issue: #141
plan_base_commit: b25c0c6
track: standard
---

# Plan - Issue #141

## Objective

Close the last of the "3 hidden `spawnSync('bun run build')` calls" finding in
`documentation/architecture/retrospective-blackhole.md` §1.3 (Coupling Metrics). #138/PR #142
already consolidated `checkBuild()`'s separate `spawnSync('bun', ['run', 'build'], ...)` call to
source from the existing, memoized `runGeminiBuild()` helper — leaving `checkCodexBuildExec()`
(V-CODEX-01, `scripts/verify.ts`) as the one remaining call site still running its own separate,
unmemoized `spawnSync('bun', ['run', 'build'], ...)`.

The fix: `checkCodexBuildExec()` sources its build invocation from `runGeminiBuild()` too — the
exact same wiring pattern #138 applied to `checkBuild()`, `checkGeminiBuild()`, and
`checkGeminiDistributionBundle()`. Per Decision Record 2 in `.blackhole/plans/issue-138.md`,
`bun run build --gemini` (what `runGeminiBuild()` runs) and plain `bun run build` produce
byte-identical **codex** output under current `scripts/build.ts` flag semantics — `buildCodex`
defaults to `true` regardless of either flag, and `--gemini` only *adds* the gemini/antigravity
mirror stages on top, it never removes the codex stage. So substituting the shared helper cannot
change whether `V-CODEX-01`'s "did the codex build succeed" check passes or fails.

Verified via `main()`'s existing check order (`scripts/verify.ts` line ~811): `checkBuild()` →
`checkGeminiBuild()` → `checkGeminiDistributionBundle()` → `checkCodexBuild()` (which calls
`checkCodexBuildExec()` first). `checkCodexBuild()` already runs **last**, after all three other
checks that populate `runGeminiBuild()`'s module-level memo (`geminiBuildResult`). So in the
normal `bun run verify` pass, this fix turns `checkCodexBuildExec()`'s build step into a pure
cache hit — the second, redundant full `bun run build` invocation is eliminated entirely from
every `bun run verify` pass, not just deduplicated in code.

**Pareto** (from issue, independently confirmed): Gain 4 (closes the retrospective's last
unconsolidated `spawnSync` coupling channel; removes one redundant full-build process from every
`bun run verify` pass) × (11 − Effort 2) = 36 ≥ 30. PASS — single-function wiring change reusing
100%-existing, already-tested infrastructure (`runGeminiBuild()`), identical shape to #138's own
fix, strictly smaller scope (one call site vs. three).

## Touch-Paths

- `scripts/verify.ts` — `checkCodexBuildExec()` only (lines ~445–455). Do **not** touch
  `runGeminiBuild()`, `checkBuild()`, `checkGeminiBuild()`, `checkGeminiDistributionBundle()`,
  `checkCodexBuild()`, `checkCodexManifest()`, `checkCodexSkillFile()`, or
  `checkCodexAgentFiles()` — all already correct for this issue's purpose (see Codebase
  Conventions and Decision Record 1).

**Explicitly out of scope** (no touch-path, no edit required):

- `src/references/ground-truth.md` — the `V-CODEX-01` description row ("Codex build succeeds as
  part of default `bun run build`") stays accurate: the check's black-box contract ("does the
  codex build succeed") is unchanged by sourcing the build from `runGeminiBuild()` instead of a
  separate `spawnSync` call — see Objective's byte-identical-output argument. `verify_check_count`
  is untouched (no check ID added/removed).
- `documentation/architecture/retrospective-blackhole.md` §1.3 — its frontmatter declares
  `review_trigger: "on major version release"` (not "on file change"); it is a point-in-time
  `x-rearchitect` audit snapshot (`status: draft`), not a living document synced per-PR. Its "3
  hidden `spawnSync`" figure is already stale after #138 (down to 2) independent of this issue;
  reconciling it is out of scope here per its own declared review trigger — do not edit it in
  this PR.
- `scripts/verify.build.test.ts` — no pure function (`evaluateBuildCheck`,
  `detectBuildOutputDrift`, `evaluateDistributionBundle`) changes; `checkCodexBuildExec()` is an
  impure, unexported orchestration wrapper (see Codebase Conventions row 3), consistent with
  `checkBuild()`/`checkGeminiBuild()` having no direct unit tests either.

## Critical Files

- `scripts/verify.ts` — the CI gate itself. `checkCodexBuild()` (which calls
  `checkCodexBuildExec()` first) gates `V-CODEX-01` through `V-CODEX-04` — if
  `checkCodexBuildExec()` returns `false`, all four fail with "skipped — build failed" (lines
  ~584–589). A broken edit here would false-negative or false-positive the entire Codex CLI
  compile-output check family, not just `V-CODEX-01`. Preserve the exact `VERIFY_SKIP_BUILD`
  skip-guard semantics and the function's `boolean` return contract (`checkCodexBuild()` depends
  on it to decide whether to cascade-fail V-CODEX-02..04).

## Codebase Conventions

| Concern | Established pattern | Where |
|---|---|---|
| Shared memoized full-build invocation | `runGeminiBuild()` (module-level memoized `geminiBuildResult: {ok, output} \| null`) — already reused by `checkBuild`, `checkGeminiBuild`, `checkGeminiDistributionBundle` (post-#138/#142) to avoid re-running `bun run build --gemini` more than once per `bun run verify` pass. Reuse verbatim; do not add a second spawnSync call for the same purpose (`V-INT-02`). | `scripts/verify.ts` lines 371–379 |
| Skip-guard-then-build-then-map pattern | Every consumer of `runGeminiBuild()` follows the same shape: `if (process.env.VERIFY_SKIP_BUILD !== '1') { const build = runGeminiBuild(); if (!build.ok) { fail(...); return <early>; } }`. `checkGeminiBuild()` (lines 383–389) and `checkGeminiDistributionBundle()` (lines 431–437) are the two closest analogues — `checkCodexBuildExec()`'s existing skip-guard shape is already structurally identical, only the build-invocation line inside it needs to change. | `scripts/verify.ts` lines 382–389, 430–437 |
| Pure-function / orchestration split | `evaluateBuildCheck`, `detectBuildOutputDrift`, `evaluateDistributionBundle` are pure, exported, unit-tested; `checkBuild`/`checkGeminiBuild`/`checkGeminiDistributionBundle`/`checkCodexBuildExec` are impure orchestration wrappers that spawn processes and are not exported/unit-tested directly (established convention, unchanged by #138). Keep this fix inside the orchestration wrapper only. | `scripts/verify.ts` (whole file); `scripts/verify.build.test.ts` (whole file) |
| `--gemini`/`--all` byte-identical-output rationale | Documented inline as a code comment above `geminiBuildResult`'s declaration (added by #138/#142): "`--gemini` and `--all` produce byte-identical output under current `build.ts` flag semantics (`buildCodex` defaults to `true` regardless of either flag)". This is the exact justification for why `checkCodexBuildExec()` can safely source from `runGeminiBuild()` — no new comment needed, the existing one already covers this call site (it says "so this call also covers the codex mirror"). | `scripts/verify.ts` lines 365–370 |

## Database/API Schema Changes

**None.** `checkCodexBuildExec()` is unexported, but its call contract
(`checkCodexBuild()`'s `if (!checkCodexBuildExec())` branch) is unchanged: still returns `false`
and calls `fail('V-CODEX-01', ...)` on build failure, still returns `true` and calls
`pass('V-CODEX-01')` on success. `CheckResult`/`results` shape untouched. `V-CODEX-01` id
unchanged. `ground-truth.md`'s `verify_check_count` stays unchanged — no check ID added or
removed.

## Execution Strategy & Stop Conditions

- If `bun run build --gemini` (via `runGeminiBuild()`) fails on a clean checkout of this plan's
  base commit — **STOP**. That would mean `V-GEMINI-01`/`V-GEMINI-02`/`V-BUILD-01` are already
  red before this change, and wiring `checkCodexBuildExec()` to the same helper would just
  propagate a pre-existing failure into `V-CODEX-01` too. (Expected: green — `bun run verify`
  passed on `b25c0c6` per #138/#142 having just landed.) Re-verify at implementation time.
- Do not change `checkCodexBuild()`'s cascade-fail logic (`fail('V-CODEX-02'/'V-CODEX-03'/
  'V-CODEX-04', 'skipped — build failed')` when `checkCodexBuildExec()` returns `false`) — that
  branch's contract is independent of *how* `checkCodexBuildExec()` determines success/failure,
  only *that* it still returns a `boolean`.
- Do not add a new V-code or a new check function — this issue closes a coupling/duplication
  finding, it does not change what is validated.
- If matching `checkGeminiBuild()`'s skip-guard-then-build-then-map shape exactly (per Codebase
  Conventions row 2) turns out to require restructuring `checkCodexBuildExec()`'s early-return
  shape in a way that changes its `boolean` return contract — **STOP** and re-investigate; the
  existing shape (`if (!build.ok) { fail(...); return false; } ... pass(...); return true;`)
  should map directly without needing to change the function's signature or its caller.

### Decision Records (Hard Choice Protocol)

**Decision Record 1 — Consolidate now vs. defer further**
- Context: #138 explicitly deferred this exact call site (its own Decision Record 1 and
  Execution Strategy both name `checkCodexBuildExec()`'s separate `bun run build` call as
  out-of-scope, filed as this follow-up issue).
- Alternatives: (a) consolidate `checkCodexBuildExec()` to reuse `runGeminiBuild()` now (this
  issue); (b) defer again, leaving the retrospective's §1.3 finding at "2 hidden calls" instead
  of 0.
- Choice: (a).
- Rationale: the Pareto math clears the ≥30 gate (36), the fix is a direct copy of an
  already-proven pattern (3 prior call sites already migrated with zero regressions per #138's
  landed PR #142), and `checkCodexBuild()`'s call ordering in `main()` (last, after the three
  other `runGeminiBuild()` consumers) means the fix has zero risk of changing check order or
  memo-population timing — it can only ever hit an already-warm cache in the normal `verify`
  flow. Deferring further has no compounding benefit; the risk profile does not improve with time.
- Confidence: High.

**Decision Record 2 — No `ground-truth.md` or retrospective doc edits**
- Context: #138 updated `ground-truth.md`'s `V-BUILD-01` row because that fix *expanded* what the
  check validates (plain build → full target set including gemini/antigravity mirrors) — a
  user-facing behavior change. This issue does not expand what `V-CODEX-01` validates; it only
  changes *how* the existing "codex build succeeds" check sources its build invocation.
- Alternatives: (a) leave `ground-truth.md`'s `V-CODEX-01` row and the retrospective doc
  untouched; (b) edit both to record "0 remaining hidden spawnSync calls" as a form of
  documentation closure.
- Choice: (a).
- Rationale: `ground-truth.md`'s row already accurately describes `V-CODEX-01`'s black-box
  contract, which is unchanged (V-DOC-02/04 requires doc updates on *behavior* change, not
  internal wiring). The retrospective's `review_trigger: "on major version release"` explicitly
  exempts it from per-PR sync — and it is already stale independent of this issue (post-#138 it
  says "3 hidden calls" when there are 2), so partially patching just the count this PR affects
  would leave it in a still-inconsistent state; full reconciliation belongs to its own
  major-version-release review pass, not this issue's declared scope.
- Confidence: High.

## Task Breakdown

- [ ] **TDD Baseline Verification**: `bun test && bun run verify` on `b25c0c6` (this plan's base
      commit) — confirm both fully green. Confirm `bun run build --gemini` on clean HEAD exits 0
      (re-verify at implementation time since HEAD may have moved).
- [ ] **RED evidence (procedural, not unit-testable)**: `checkCodexBuildExec()` is an unexported,
      side-effecting orchestration function (see Codebase Conventions row 3) — same as #138's
      `checkBuild()`, there is no pure-function RED phase. Record the "before" state directly:
      `grep -n "'run', 'build'" scripts/verify.ts` shows **two** `spawnSync('bun', ['run',
      'build', ...])` call sites (`runGeminiBuild()` line ~375 and `checkCodexBuildExec()` line
      ~447) before the fix. Paste this grep output into the PR description as before-evidence.
- [ ] **Implement Minimal Logic** — `scripts/verify.ts` `checkCodexBuildExec()`:
  - Replace `const build = spawnSync('bun', ['run', 'build'], { cwd: root, encoding: 'utf-8' }); if (build.status !== 0) { fail('V-CODEX-01', \`build failed: ${build.stderr || build.stdout}\`); return false; }`
    with `const build = runGeminiBuild(); if (!build.ok) { fail('V-CODEX-01', \`build failed: ${build.output}\`); return false; }` — matching `checkGeminiBuild()`'s existing shape exactly (Codebase Conventions row 2).
  - Preserve the `if (process.env.VERIFY_SKIP_BUILD !== '1') { ... }` skip guard exactly as-is —
    unchanged condition, unchanged placement.
  - Keep `pass('V-CODEX-01'); return true;` after the guarded block unchanged.
- [ ] **Verify Integrity**: `bun run verify` green, same pass/fail count as baseline (no check
      count change); `bun test` green with zero test file changes (no new tests needed per
      Codebase Conventions row 3 — this is a wiring change to an already-impure, already-untested
      orchestration function, identical in kind to #138's `checkBuild()` change).
- [ ] **After-evidence**: re-run `grep -n "'run', 'build'" scripts/verify.ts` — confirm exactly
      **one** remaining `spawnSync('bun', ['run', 'build', ...])` call site (`runGeminiBuild()`
      itself). Paste into the PR description alongside the before-evidence from the RED step, as
      direct proof the retrospective's §1.3 "hidden spawnSync calls" coupling channel is now
      fully consolidated to a single call site.
- [ ] **Manual redundant-build-elimination check** (supplementary, non-blocking evidence): time
      `bun run verify` on a clean working tree before and after the fix. Since the fix removes
      one full `bun run build` invocation (a cache hit replaces it), total wall-clock time should
      not increase and typically drops. Note the observed timing in the PR description.
- [ ] **PR**: branch `blackhole/issue-141` (`V-BRANCH-03`); body includes `Closes #141`
      (`V-GIT-01`); confirm diff is restricted to `scripts/verify.ts` only (`V-SCOPE-02`).

## Sprint Contract

Done when:
- `bun run verify` exits 0, same check count and pass/fail results as baseline (no behavior
  change to `V-CODEX-01`'s outcome, only its implementation).
- `bun test` exits 0 with zero test file changes.
- `grep -n "'run', 'build'" scripts/verify.ts` shows exactly one remaining `spawnSync('bun',
  ['run', 'build', ...])` call site (`runGeminiBuild()`), down from two before the fix — pasted
  before/after into the PR description as closure evidence for retrospective-blackhole.md §1.3.
- No new V-code introduced; `ground-truth.md` and `documentation/architecture/
  retrospective-blackhole.md` left untouched per Decision Record 2.
- `checkCodexBuild()`'s cascade-fail behavior for `V-CODEX-02`/`V-CODEX-03`/`V-CODEX-04` on build
  failure is unchanged (verified by inspection — no code in that branch is touched).
- PR links `Closes #141`, branch named `blackhole/issue-141`, diff restricted to
  `scripts/verify.ts`.
