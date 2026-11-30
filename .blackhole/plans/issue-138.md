---
issue: #138
plan_base_commit: c1a5331
track: standard
---

# Plan - Issue #138

## Objective

Close the gap where `V-BUILD-01` (`checkBuild()` in `scripts/verify.ts`) only runs plain `bun run
build` and never regenerates the `--gemini`/`--all` mirror outputs — the Gemini/Antigravity
workspace tree (`.agents/build/`) and the redistributable Antigravity plugin bundle
(`plugins/blackhole/`) — so drift in those **committed, git-tracked** directories is never
caught by CI's git-diff-cleanliness check. Found during PR #134 review (issue #130); pre-existing
gap, not introduced by #130.

`V-GEMINI-01`/`V-GEMINI-02` already run `bun run build --gemini` (via the shared, memoized
`runGeminiBuild()` helper — PR #117) but only assert **shape**: file counts, tree structure, no
stale `{{#cursor}}`/`{{#claude}}` conditionals, manifest completeness. They never diff the
regenerated output against git's committed state, so a stale-but-shape-valid `.agents/build/` or
`plugins/blackhole/` would pass both checks silently.

The fix: extend `checkBuild()` to source its build invocation from the existing `runGeminiBuild()`
helper instead of its own separate `bun run build` spawnSync call, so the **same**
`BUILD_OUTPUT_PATTERNS`/`detectBuildOutputDrift`/`evaluateBuildCheck` porcelain-diff check that
already guards cursor/claude/skills/codex output now also covers the gemini workspace and
antigravity distribution mirrors — zero duplication of V-GEMINI-01/02's shape-assertion logic,
no new V-code, no new check function. Verified during planning (dry-run on this plan's base
commit): `bun run build --gemini` currently leaves the working tree clean, so wiring this in
will not immediately break CI with pre-existing drift.

**Pareto** (from issue): Gain 5 × (11 − Effort 3) = 40 ≥ 30. PASS — confirmed independently: this
is a single-function wiring change reusing 100%-existing, already-tested infrastructure
(`runGeminiBuild`, `BUILD_OUTPUT_PATTERNS`, `detectBuildOutputDrift`, `evaluateBuildCheck`), for
real coverage gain (silent CI blind spot on two committed mirror trees, closed).

## Touch-Paths

- `scripts/verify.ts` — `checkBuild()` only (lines ~767–787). Do **not** touch
  `evaluateBuildCheck`, `detectBuildOutputDrift`, `BUILD_OUTPUT_PATTERNS`, `checkGeminiBuild`,
  `checkGeminiDistributionBundle`, or `checkCodexBuild*` — all already correct for this issue's
  purpose (see Codebase Conventions and Decision Record 1).
- `scripts/verify.build.test.ts` — add one regression test to the `detectBuildOutputDrift`
  describe block only.
- `src/references/ground-truth.md` — the `V-BUILD-01` description row in the Verify checks
  table only (line ~57). Do **not** change `verify_check_count` (stays 19 — no new check ID).

**Generated, not hand-edited** (commit alongside, produced by `bun run build`): every derived
per-target copy of `ground-truth.md` (root `references/`, `skills/blackhole/references/`,
`.cursor/skills/blackhole/references/`, `.claude/skills/blackhole/references/`,
`.agents/build/skills/blackhole/references/`, `plugins/blackhole/skills/blackhole/references/`,
`codex-skills/blackhole/references/`). `V-BUILD-01` — after this very fix — fails the build if
these are left dirty; do not hand-edit them.

**Explicitly out of scope**: `.github/workflows/verify.yml` (CI already just runs `bun run
verify`; no workflow change needed — verified: the workflow's separate post-verify `bun run
build` step only re-checks the plain-build subset and is unaffected by this change).
`checkCodexBuildExec()`'s separate, unmemoized `bun run build` call (see Decision Record 1 and
Execution Strategy).

## Critical Files

- `scripts/verify.ts` — the CI gate itself. A broken edit here silently disables build-drift
  protection across **all** five distribution targets (skills.sh, Cursor, Claude, Gemini/
  Antigravity, Codex), not just the two this issue targets. `checkBuild()` runs first in
  `main()`'s check sequence (line 804) and its `VERIFY_SKIP_BUILD` skip guard must stay exactly
  consistent with the same guard in `checkGeminiBuild()`/`checkGeminiDistributionBundle()` — a
  mismatch would make one check silently skip while another doesn't, producing confusing partial
  results.

## Codebase Conventions

| Concern | Established pattern | Where |
|---|---|---|
| Shared memoized full-build invocation | `runGeminiBuild()` (module-level memoized `geminiBuildResult: {ok, output} \| null`) — already used by `checkGeminiBuild`/`checkGeminiDistributionBundle` to avoid re-running `bun run build --gemini` twice per `bun run verify` pass. Reuse verbatim; do not add a second spawnSync call for the same purpose (`V-INT-02`). | `scripts/verify.ts` lines 367–375 |
| Build-output drift pattern matching | `BUILD_OUTPUT_PATTERNS` already includes `.agents/build/` and `plugins/` prefixes; `detectBuildOutputDrift` already prefix-matches porcelain lines against them — proven for `plugins/blackhole/plugin.json` by the existing "parity" test. Do not add new patterns or a new drift-detection function. | `scripts/verify.ts` lines 713–741; `scripts/verify.build.test.ts` lines 35–41 |
| Pure-function / orchestration split | `evaluateBuildCheck` and `detectBuildOutputDrift` are pure, exported, unit-tested; `checkBuild`/`checkGeminiBuild`/`checkCodexBuildExec` are impure orchestration wrappers that spawn processes and are not exported/unit-tested directly. Keep this fix inside the orchestration wrapper (`checkBuild`) only — do not smuggle spawnSync calls or process-dependent logic into the pure functions. | `scripts/verify.ts` (whole file); `scripts/verify.build.test.ts` (whole file) |
| Regression-test naming/style | Tests documenting a specific historical gap use a `// regression: #<issue>` style comment and a scenario description, e.g. `test('regression: #57 stale plugin manifest version scenario is detected', ...)`. Follow this convention for the new test. | `scripts/verify.build.test.ts` lines 24–33 |
| Ground-truth doc-sync | `src/references/ground-truth.md`'s Verify checks table carries one row per check ID description, kept in sync with `scripts/verify.ts` by hand (not generated) — the file's own header warns "Do not edit counts manually without updating the corresponding source files." Edit only the affected row's description text; `verify_check_count` changes **only** when a check ID is added or removed. | `src/references/ground-truth.md` lines 43–70 |

## Database/API Schema Changes

**None.** `CheckResult` shape (`{id, ok, detail?}`) is unchanged. `evaluateBuildCheck`'s exported
signature and its `V-BUILD-01` id are unchanged — verified against `scripts/verify.build.test.ts`'s
existing 5 `evaluateBuildCheck` test cases, none of which need edits (the function's contract
doesn't change, only what feeds `afterPorcelain` into it does). `ground-truth.md`'s
`verify_check_count` stays 19 — no check ID is added or removed, so `results.length` in
`main()` (line 810) still matches without edit.

## Execution Strategy & Stop Conditions

- If `bun run build --gemini` (via `runGeminiBuild()`) produces **any** porcelain diff on a clean
  checkout of this plan's base commit before the fix is applied — **STOP**. That would mean
  latent pre-existing drift unrelated to this fix. (Verified during planning: zero diff on
  `c1a5331`.) If drift appears at implementation time, it signals drift introduced by an
  intervening commit; do not silently fold "fixing" it into this PR's scope — flag it and confirm
  with the reviewer whether to include the regenerated files here or split into a separate PR.
- If the historical `cleanDir('.claude')` full-wipe bug (documented in
  `documentation/milestones/_active/blackhole-scoped-extraction/milestone-2.md`, 2026-07-07) has
  regressed — i.e. `scripts/build.ts`'s `cleanDir` calls near lines 374–378 are no longer scoped
  to `.claude/agents`, `.claude/rules`, `.claude/skills` individually — **STOP** before wiring
  `checkBuild()` to the fuller build; that bug would make the extended `checkBuild()` spuriously
  wipe tracked maintainer state (`.claude/initiatives/*.json`, `.claude/progress.md`) and report
  false-positive drift. (Verified during planning: currently correctly scoped — re-verify at
  implementation time since this is a live-edited file.)
- Do not touch `checkCodexBuildExec()`'s separate, unmemoized `bun run build` call — see Decision
  Record 1. Consolidating it further reduces the "3 hidden spawnSync calls" finding in
  `documentation/architecture/retrospective-blackhole.md` §1.3, but is a related, separate
  concern outside this issue's declared Touch-Paths.
- Do not add a new V-code or a new check function (e.g. `V-BUILD-02`/`V-GEMINI-03`) — see
  Decision Record 1.
- If making this work requires changing `evaluateBuildCheck` or `detectBuildOutputDrift`'s
  behavior — **STOP**. That would mean the existing pure-function contract is insufficient,
  contradicting this plan's premise (verified correct via the existing "parity" test). Re-
  investigate rather than expanding scope into those functions.

### Decision Records (Hard Choice Protocol)

**Decision Record 1 — Extend `checkBuild()` vs. add a new dedicated check**
- Context: the issue explicitly offers both options — "`checkBuild()` (or a new dedicated
  check)".
- Alternatives: (a) extend `checkBuild()` to source its build invocation from the existing,
  shared `runGeminiBuild()` helper; (b) add a new check (e.g. `V-BUILD-02`) that independently
  runs a full build and diffs porcelain, alongside the unmodified existing `checkBuild()`.
- Choice: (a).
- Rationale: `BUILD_OUTPUT_PATTERNS` and `detectBuildOutputDrift` already correctly recognize
  `.agents/build/` and `plugins/` paths (proven by the existing parity regression test for
  `plugins/blackhole/plugin.json`) — the gap is purely that no build invocation feeding
  `checkBuild()`'s porcelain snapshot ever touches those directories. Extending `checkBuild()` to
  reuse the already-existing, already-memoized `runGeminiBuild()` helper closes the gap with a
  single, minimal wiring change: it doesn't duplicate shape-check logic that V-GEMINI-01/02
  already own, doesn't need a new V-code (keeps `ground-truth.md`'s `verify_check_count` stable
  at 19, avoiding a cascade of downstream doc updates across 8 generated mirror copies), and as a
  side effect *reduces* one of the three "hidden spawnSync" coupling channels the project's own
  architecture retrospective (§1.3) already flagged as a code smell — option (b) would add a
  fourth such channel instead of collapsing one.
- Confidence: High.

**Decision Record 2 — Keep the `--gemini` flag (do not switch to `--all`) in `runGeminiBuild()`**
- Context: the issue title says "`--gemini`/`--all` mirrors." `scripts/build.ts`'s flag parsing
  (`buildAll = args.has('--all')`; `buildGemini = buildAll || args.has('--gemini')`; `buildCodex
  = !args.has('--no-codex')`) makes `--gemini` and `--all` produce byte-identical output today,
  because `buildCodex` — the only build stage `--all` could uniquely add beyond `--gemini` — is
  `true` by default regardless, and no call site in `verify.ts` ever passes `--no-codex`.
- Alternatives: (a) leave `runGeminiBuild()`'s invocation as `['run', 'build', '--gemini']`
  (already used, already exercised by V-GEMINI-01/02's passing test suite); (b) change it to
  `['run', 'build', '--all']` for literal alignment with the issue title and defensive future-
  proofing against `buildCodex`'s default ever flipping.
- Choice: (a), plus a one-line code comment at `runGeminiBuild()` recording the `--gemini` ==
  `--all` equivalence under current flag semantics, so a future change to `buildCodex`'s default
  doesn't silently reopen this exact gap for codex mirrors without a maintainer noticing why.
- Rationale: switching the literal flag produces no behavior difference today and touches a call
  three sites now depend on (`checkGeminiBuild`, `checkGeminiDistributionBundle`, and — after
  this fix — `checkBuild`) for no functional gain. Documenting the equivalence explicitly is
  cheaper and more honest than a flag swap that implies a behavior change that doesn't exist.
- Confidence: Medium — reasonable for a reviewer to prefer (b) instead, as a defensive/self-
  documenting choice; flagged as a low-cost bikeshed, not a correctness matter.

## Task Breakdown

- [ ] **TDD Baseline Verification**: `bun test && bun run verify` on `c1a5331` (this plan's base
      commit) — confirm both fully green (19/19 checks). Re-confirm `bun run build --gemini` on
      clean HEAD produces zero porcelain diff (dry-run verified during planning; re-verify at
      implementation time since HEAD may have moved).
- [ ] **Write Failing Test(s) FIRST**:
  1. Add a regression test to `scripts/verify.build.test.ts`'s `detectBuildOutputDrift` describe
     block asserting `.agents/build/` porcelain lines are flagged, e.g.
     `' M .agents/build/agents/coordinator.md\n'` → flagged (currently untested pattern, even
     though the existing prefix-match implementation already covers it — a regression-lock test
     matching the file's established per-pattern coverage convention, `V-TEST-05` meaningful
     assertion, not an existence check).
  2. No RED phase exists for `detectBuildOutputDrift` itself (already correct — this is a lock,
     not a fix). The actual RED evidence for this issue is procedural, not unit-testable, since
     `checkBuild()` is an unexported, side-effecting orchestration function: before the fix,
     `rm -rf .agents/build && bun run build && ls .agents/build` shows the directory is **not**
     regenerated by plain `bun run build` — demonstrating the gap directly. Record this
     before/after evidence in the PR description (see Sprint Contract).
- [ ] **Implement Minimal Logic** — `scripts/verify.ts` `checkBuild()`:
  - Replace its own `spawnSync('bun', ['run', 'build'], ...)` + immediate porcelain read with a
    call to the existing `runGeminiBuild()` helper, mapping its `{ok, output}` return to the
    existing `buildOk`/`buildOutput` locals.
  - Preserve the `VERIFY_SKIP_BUILD === '1'` skip guard exactly as-is — short-circuit before
    calling `runGeminiBuild()`, keeping skip semantics identical across `checkBuild`,
    `checkGeminiBuild`, and `checkGeminiDistributionBundle`.
  - Keep the subsequent `git status --porcelain` capture and `evaluateBuildCheck(...)` call
    unchanged.
  - Add the `--gemini`==`--all` equivalence comment near `runGeminiBuild()` per Decision
    Record 2.
- [ ] **Update `src/references/ground-truth.md`**: edit only the `V-BUILD-01` description row to
      state it now builds and validates the fuller target set, e.g.: "Build (full target set:
      cursor/claude/skills/codex + gemini/antigravity mirrors) produces clean git diff (opt out
      via VERIFY_SKIP_BUILD=1)". Do **not** change `verify_check_count` (stays 19).
- [ ] **`bun run build`**: regenerate all derived per-target mirrors of `ground-truth.md`; commit
      the generated diff alongside the source edit (`V-BUILD-01` — now extended by this very
      PR — will catch it if missed).
- [ ] **Verify Integrity**: `bun run verify` green (19/19, `results.length` still matches
      `verify_check_count`); `bun test` green including the new `detectBuildOutputDrift` test
      and all pre-existing `verify.build.test.ts` cases passing unmodified.
- [ ] **Manual drift-detection regression drill** (this is literally AC1 — "checkBuild() ...
      verifies --gemini and --all mirror output matches committed state"): after the fix lands,
      hand-edit one byte in a tracked file under `.agents/build/` (e.g. append a trailing space
      to `.agents/build/agents/coordinator.md`) without rebuilding, run `bun run verify`, confirm
      `V-BUILD-01` now **fails** with a detail line naming that exact path. Then `git checkout --
      .agents/build/agents/coordinator.md` to restore, re-run `bun run verify`, confirm it passes
      again. Repeat once for a tracked file under `plugins/blackhole/`. Paste both before/after
      outputs into the PR description as acceptance evidence.
- [ ] **File a follow-up issue** (do not implement here): consolidate `checkCodexBuildExec()`'s
      still-separate, unmemoized `bun run build` call into the shared helper, reducing
      retrospective §1.3's "3 hidden spawnSync calls" finding to 1. Out of this issue's declared
      Touch-Paths — per protocol, file the discovery rather than folding it in.
- [ ] **PR**: branch `blackhole/issue-138` (`V-BRANCH-03`); body includes `Closes #138`
      (`V-GIT-01`); confirm diff is restricted to `scripts/verify.ts`,
      `scripts/verify.build.test.ts`, `src/references/ground-truth.md` + their generated
      build-output mirrors (`V-SCOPE-02`).

## Sprint Contract

Done when:
- `bun run build && bun run verify` both exit 0, 19/19 checks passed, no drift left uncommitted
  (`V-BUILD-01`).
- `bun test` exits 0, including the new `.agents/build/` pattern regression test in
  `verify.build.test.ts` and all pre-existing tests unmodified and passing.
- The manual drift-detection drill demonstrates `V-BUILD-01` fails on a hand-introduced
  `.agents/build/` / `plugins/blackhole/` mutation and passes again after revert — pasted into
  the PR description as AC1 evidence.
- `src/references/ground-truth.md`'s `V-BUILD-01` description row updated to reflect the fuller
  target set; `verify_check_count` unchanged at 19.
- No new V-code introduced; `V-GEMINI-01`/`V-GEMINI-02` untouched — shape-checking remains their
  exclusive concern, drift-checking remains `V-BUILD-01`'s.
- PR links `Closes #138`, branch named `blackhole/issue-138`.
