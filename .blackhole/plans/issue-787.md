---
issue: #787
plan_base_commit: e7d1ee74acd5062e22a227d89a3861233345703f
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
---

# Plan - Issue #787

## Objective
`V-TEST-09` (coverage-regression on changed files, BLOCK) is structurally unmeasurable for any
file under `templates/hooks/**` — those modules execute only inside a subprocess spawned by
`runPreToolUseHook` (`scripts/hooks-validate-file.test.ts`), so `bun test --coverage` never
instruments them. The gate does not fail loudly on this — it produces no coverage delta at all —
and a worker that doesn't check carefully can report `V-TEST-09: pass`, a false assurance on a
BLOCK-severity gate. This plan closes the reporting-accuracy gap end-to-end, without touching the
instrumentation problem itself:

1. `implementer.md`'s Coverage-regression gate step must state the carve-out and require
   `unmeasurable` (never `pass`) when the diff's only changed source is under `templates/hooks/**`.
2. `reviewer.md` gains a judgment audit: a worker/PR claim of `V-TEST-09: pass` on a
   hooks-only diff is itself a `BLOCK` finding.
3. An `unmeasurable` report must carry real evidence (e.g. end-to-end behavioral test-case count
   before/after), never an empty field.
4. A new advisory (WARN, never blocking) mechanical check backstops the judgment audit.
5. Instrumenting `templates/hooks/**` itself stays explicitly out of scope — logged, not built.

No new V-code — this is a reporting-accuracy fix to the existing `V-TEST-09`. Precedent: this
campaign's own implementer already self-reported informally this way on PR #816/issue #729
("Coverage-regression gate: `bun test --coverage` does not instrument
`templates/hooks/pretooluse/*.js` ... no-runner degradation, logged here rather than silently
treated as a pass") — this plan formalizes that pattern rather than inventing a new one.

## Touch-Paths
- `src/agents/implementer.md` plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/agents/reviewer.md` plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/blackhole-vcodes.md` plus all generated dist trees per `scripts/lib/build/targets.ts`
- `scripts/checks/coverage-regression.check.ts`
- `scripts/verify.coverage-regression.test.ts`
- `scripts/checks/v-test09-hooks-claim.check.ts` (new)
- `scripts/v-test09-hooks-claim.ts` (new)
- `scripts/verify.v-test09-hooks-claim.test.ts` (new)

## Documentation Impact
`src/references/blackhole-vcodes.md`'s `V-TEST-09` row's "Primary enforcement site" column gains
a citation to the new `reviewer.md` §30 audit — that file is already in Touch-Paths above, so
this is not a new file. No `documentation/` tree file needs updating: this is an internal
agent-behavior / reporting-accuracy fix, not a change to a public API, schema, or user-facing
surface (`V-API-01` is not implicated — nothing in `worker-schemas.md` defines a structured
`coverage_regression` enum field to update; the gate is reported as prose in the implementer's
completion note / PR body today and stays that way). AC5 (instrumenting the hooks) is out of
scope and must be surfaced by the implementer as a `new_findings` entry in its return so the
orchestrator can log it in `findings-ledger.json` as a deferred concern — the planner does not
touch ledger/queue state (scope boundary for this planning pass).

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run `bun test` and `bun run verify` before any edit. — **AC**:
  baseline pass/fail counts quoted in the completion evidence (both green, or pre-existing
  failures named and excluded from this diff's scope).
- [ ] **[AC1] implementer.md carve-out**: In `src/agents/implementer.md`'s Coverage-regression
  gate bullet (§6, currently ending "...and the completion note must say plainly that no runner
  was found."), add a new sentence/paragraph stating: coverage is unmeasurable for
  `templates/hooks/**` files (subprocess-executed via `runPreToolUseHook`, never instrumented by
  `bun test --coverage`), and this MUST be reported as `unmeasurable`, never `pass`, when the
  diff's only changed source lives under that path. — **AC**: `grep -n "unmeasurable" src/agents/implementer.md`
  finds the new text inside the Coverage-regression gate bullet; the existing BLOCK/no-runner-
  degradation sentences are unchanged (diff-scoped addition only, `V-SCOPE-01`).
- [ ] **[AC3] Evidence requirement**: In the same bullet/paragraph, require that an `unmeasurable`
  report states what was verified instead — e.g. the end-to-end behavioral test-case count for
  the affected hook before and after the change (citing that hook's own test file, e.g.
  `scripts/hooks-validate-file.test.ts`) — not an empty field. — **AC**: the new sentence
  explicitly requires a non-empty evidence citation; a `grep` for the phrase confirms it sits in
  the same gate paragraph as AC1's carve-out (not a disconnected note elsewhere in the file).
- [ ] **[AC1/AC3 grounding sync] Extend the coverage-regression grounding check**: In
  `scripts/checks/coverage-regression.check.ts`, add 2-3 new distinctive substrings to
  `IMPLEMENTER_COVERAGE_GATE_REQUIRED_MARKERS` matching the new implementer.md language (e.g.
  `` 'unmeasurable' ``, `` '`templates/hooks/**`' ``, `` 'never `pass`' ``). Update
  `IMPLEMENTER_FIXTURE_FIXED` in `scripts/verify.coverage-regression.test.ts` to include the new
  carve-out text so the existing marker-present assertion still passes, and confirm
  `IMPLEMENTER_FIXTURE_STALE` (unchanged) is still missing all markers. — **AC**:
  `bun test scripts/verify.coverage-regression.test.ts` passes.
- [ ] **[AC2] reviewer.md §30 — V-TEST-09 Hooks-Claim Audit (judgment half)**: Add a new `### 30.`
  section to `src/agents/reviewer.md` (after existing §29, before `## Output Format`) stating: a
  worker return or PR body reporting the Coverage-regression gate as `pass` — rather than
  `unmeasurable` — on a diff whose only changed source is under `templates/hooks/**` is itself a
  `BLOCK` finding (`V-TEST-09`, no new code). An `unmeasurable` report with no evidence field
  (AC3) is the same finding. — **AC**: `grep -n "V-TEST-09 Hooks-Claim Audit" src/agents/reviewer.md`
  finds the new heading; the section body contains `BLOCK` and `templates/hooks/\*\*`.
- [ ] **[AC4] New mechanical advisory check module**: Create `scripts/checks/v-test09-hooks-claim.check.ts`
  exporting: `isDiffEntirelyUnderHooks(files: string[]): boolean` (true iff `files` is non-empty
  and every entry starts with `templates/hooks/`); `claimsCoverageRegressionPass(text: string): boolean`
  (case-insensitive match on a `V-TEST-09`/"Coverage-regression gate" mention near a `pass`/
  `passed`/`passing` token, within ~40 chars); `checkHooksOnlyClaimAdvisory(files, claimText): CheckResult`
  returning `{ id: 'V-TEST-09', ok: true, ...(flagged ? { detail: <explanation citing templates/hooks/** and pointing to the unmeasurable requirement> } : {}) }`
  — `ok` is **always `true`** (non-blocking, per AC4). Also export a static grounding check,
  `checkReviewerHooksClaimAuditGrounding()`, verifying `src/agents/reviewer.md` carries the §30
  section's required markers (mirrors `coverage-regression.check.ts`'s existing grounding
  pattern), and wire it into this module's `runChecks()` so `verify.ts`'s glob-discovery is
  satisfied without needing PR-scoped input. — **AC**: `bun run verify` picks up the new module
  with no "missing runChecks() export" error.
- [ ] **[AC4] CLI wrapper**: Create `scripts/v-test09-hooks-claim.ts` (mirrors the
  `scripts/plan-quality-gate.ts` CLI-over-pure-detectors split): reads `--files-file <path>`
  (newline-delimited changed-file list, e.g. from `git diff --name-only <base>...<head>`) and
  `--claim-file <path>` (the PR body or worker-return text), calls `checkHooksOnlyClaimAdvisory`,
  and prints the `CheckResult` as JSON. Wire this invocation into reviewer.md §30 as the
  "Mechanical backstop" bullet, explicit that a `WARN`/flagged result never downgrades a `BLOCK`
  verdict the judgment audit above already reached. — **AC**: `bun run scripts/v-test09-hooks-claim.ts
  --files-file <fixture-all-hooks-file> --claim-file <fixture-claiming-pass>` prints
  `"ok": true` with a non-empty `detail`.
- [ ] **Tests for the new module**: `scripts/verify.v-test09-hooks-claim.test.ts` covering:
  `isDiffEntirelyUnderHooks` (all-hooks list → true; mixed list → false; empty list → false);
  `claimsCoverageRegressionPass` (matches `"V-TEST-09: pass"`, `"V-TEST-09 passed"`,
  `"Coverage-regression gate: PASS"`; does not match `"V-TEST-09: unmeasurable"`);
  `checkHooksOnlyClaimAdvisory` (flagged → `ok: true` + `detail`; unflagged → `ok: true`, no
  `detail`; assert `ok` is never `false` for any input — structurally advisory-only per AC4); and
  the grounding check against the live `reviewer.md`. — **AC**:
  `bun test scripts/verify.v-test09-hooks-claim.test.ts` green.
- [ ] **blackhole-vcodes.md citation**: Append `; reporting-accuracy backstop: reviewer.md §30
  (Hooks-Claim Audit)` to the `V-TEST-09` row's "Primary enforcement site" cell in
  `src/references/blackhole-vcodes.md`, without altering the substring
  `VCODES_TEST09_REQUIRED_MARKERS` already matches (that substring ends at `| BLOCK`, before the
  enforcement-site column — confirm by re-reading `coverage-regression.check.ts`'s constant
  before editing). — **AC**: `bun test scripts/verify.coverage-regression.test.ts` still passes
  (unaffected); `grep -n "reviewer.md §30" src/references/blackhole-vcodes.md` finds the
  appended citation.
- [ ] **[AC5] Out-of-scope statement**: Ensure the PR body / worker completion note states
  plainly that instrumenting `templates/hooks/**` (running hooks in-process instead of as a
  subprocess) is explicitly out of scope for this issue, and include a `new_findings` entry in
  the implementer's return so the orchestrator logs it in `findings-ledger.json` as a deferred
  concern (per this plan's Documentation Impact note — no new code for this task). — **AC**: the
  PR description contains the phrase "out of scope" adjacent to a `templates/hooks/**`
  instrumentation mention.
- [ ] **Full verification**: `bun run build` (regenerates dist trees for the two touched
  `src/agents/*.md` sources — commit source + regenerated output together per `phase-implement.md`
  § Quality gate build→commit→verify ordering, `V-BUILD-01`), then `bun run verify` and the full
  `bun test` suite. — **AC**: quoted pass counts; `bun run verify` reports all checks passing,
  including `coverage-regression.check.ts` and the new `v-test09-hooks-claim.check.ts`.
