---
issue: #580
plan_base_commit: 63d170f
track: standard
task_type: bugfix
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #580

## Objective

`validate-bash-command.js` and `validate-file-changes.js` (the campaign's only two mechanical
PreToolUse gates) fail OPEN whenever the validator process exits with anything other than `0`
(allow) or `2` (deliberate deny) — this is the harness's own documented PreToolUse contract, not a
bug the wrapper introduced. Two concrete, execution-confirmed code paths (one per validator) throw
an uncaught `TypeError` on a non-string `cwd`/`file_path`, outside any existing `try/catch`, which
is exactly this condition. Fix: give each validator's `main()` a top-level catch-all that routes
*any* uncaught exception through the existing `failClosed()` helper (deny, exit 2) — closing the
defect **class**, not just the two known instances — and document the resulting three-tier failure
split (plus the one residual, still-deliberate fail-open tier) in `hook-schemas.md`.

## Claims Verified

Per the task brief's explicit instruction not to trust any path/line/claim without opening the
file — turn-6 retrospective (issue #575) found 5 of 8 prior briefs carried factual errors no gate
caught.

| # | Claim | Status | Evidence |
|---|---|---|---|
| 1 | Only exit code 2 blocks a call; the wrapper converts any other non-0 exit to allow | **CONFIRMED** | `scripts/lib/build/claude-native-settings.ts:49` — `if [ "$code" = "0" ] || [ "$code" = "2" ]; then exit "$code"; fi`, followed by an unconditional `exit 0` at line 53 for every other code |
| 2 | `validate-file-changes.js:86-89` records the fail-open design rationale for its own containment sub-check | **CONFIRMED** (line numbers refined to 86-91) | The "Alternatives considered" comment block runs `templates/hooks/pretooluse/validate-file-changes.js:86-98`; the "risks stalling a worker" phrase is at line 88 |
| 3 | `hook-schemas.md:120` documents only the two failure modes (pattern-load fail-closed, containment 2-step degrade) | **CONFIRMED** | `src/references/hook-schemas.md:120` — the "Failure split" paragraph names exactly those two; no mention of process-exit fail-open anywhere in the file |
| 4 | Tested at `claude-native-settings.test.ts:228,243` | **CONFIRMED** | `scripts/lib/build/claude-native-settings.test.ts:228` and `:243` — both assert `pattern_id: 'hook-exec-failure'` for stub exits 1 and 127 respectively |
| 5 | Three records fired, two hooks, two days | **PARTIALLY REFUTED — now four** | `.blackhole/hook-events/hook-exec-error-*.json` (4 files): `2026-08-10T16:24:22Z` (file-changes), `2026-08-11T06:25:38Z` + `06:26:00Z` (bash-command, 22s apart), **and a 4th at `2026-08-11T08:51:30Z`** (bash-command) not mentioned in the issue body — fired after filing, all `exit code 1`. All four are content-free per the wrapper's design (no `worktree`/`tool`/`detail` fields), confirming claim 8 below independently |
| 6 | "The two known `path.resolve` crash sites are instances of the defect, not the defect itself" | **CONFIRMED, and already root-caused by execution** | `.blackhole/plans/issue-580-investigation.md` (an `investigator` `investigate` sub-mode note already on disk, `confidence: 75`) directly executed both validators with crafted stdin against the **live installed** `.claude/hooks/` copy (confirmed byte-identical to `templates/hooks/pretooluse/` via `diff -q`, re-verified below) and captured real stack traces. Site A: `worktree-removal-guard.js:245` (`path.resolve(cwd, pathArg)`, reached via `evaluateWorktreeRemoval` from `validate-bash-command.js:64`) on non-string `cwd`. Site B: `hook-event-log.js:96` (`resolveExistingAncestor`'s `path.resolve(p)`, reached via `isUnderRoot`←`isInsideAnyRoot` from `validate-file-changes.js:101`) on non-string `filePath`. Both line numbers independently re-verified in this planning pass via `grep -n` |
| 7 | `file_path` is a "credible non-string input"; `cwd` is harness-owned, lower-risk | **CONFIRMED as a static/isolated-execution fact; reachability via a genuine Claude Code tool call is UNDETERMINED** | The investigation note's own "Reachability caveat": the `Bash` tool schema has no `cwd` parameter at all (harness-populated, not model-authored — supports treating `cwd` as robustness insurance), while `Write`/`Edit` schemas declare `file_path: type: string`. Whether Claude Code enforces that schema before PreToolUse fires is outside this repo's visibility. The fix below is justified as defense-in-depth regardless of that open question, per the brief's own framing |
| 8 | `templates/hooks/pretooluse/validate-file-changes.js` is the V-SEC-11 (BLOCK) enforcement site | **CONFIRMED** | `.claude/rules/blackhole-vcodes.md` V-SEC-11 row cites `reviewer.md §4` as the audit site and describes "a path matching the shared file-write pattern set… reached `git add`" — the gate this issue's crash bypasses |
| 9 | (New finding, not in the brief) `hook-exec-error-*.json` cannot be correctly ingested by Triage today even if globbed | **CONFIRMED** | The wrapper's fallback record (`claude-native-settings.ts:51`) omits `tool`, `worktree`, and `detail` — three of the ten fields `hook-schemas.md`'s schema table (lines 126-137) marks `required: yes`. Triage's documented resolution path (`hook-schemas.md:141`) matches `worktree` against `queue.json`'s in-flight paths — absent that field, `issue_ref` cannot resolve. Separately, `tier: "error"` maps to neither `V-HOOK-01` (block) nor `V-HOOK-02` (warn) — no V-code exists for this tier at all. This directly answers AC item 7 ("confirm the step-1b triage path actually ingests it") — see § Recommended Follow-Up |

## Touch-Paths
- `templates/hooks/pretooluse/validate-bash-command.js`
- `templates/hooks/pretooluse/validate-file-changes.js`
- `scripts/lib/build/claude-native-settings.ts`
- `src/references/hook-schemas.md`
- `scripts/hooks-validate-bash.test.ts`
- `scripts/hooks-validate-file.test.ts`
- `scripts/lib/build/claude-native-settings.test.ts`

## Documentation Impact
None — Touch-Paths modify a skill reference file (`src/references/hook-schemas.md`, compiled into
skill bundles, not the `documentation/` tree) and hook implementation/test code. No file under
`documentation/` is affected; no `ARCHITECTURE.md`/`DESIGN.md`/`documentation/decisions/INDEX.md`
touchpoint applies to a hook-validator crash-handling bugfix.

## Critical Files
- `templates/hooks/pretooluse/validate-bash-command.js` — the campaign's only mechanical guard on destructive Bash (protected-branch pushes, `rm -rf`, force pushes, unsafe `git worktree remove`); the bypass class this issue closes is the same class PR #517 closed for a different vector
- `templates/hooks/pretooluse/validate-file-changes.js` — the `V-SEC-11` (BLOCK) enforcement site for sensitive-filename writes and worktree/system-path containment
- `scripts/lib/build/claude-native-settings.ts` — writes the live `.claude/settings.json` for this self-hosted repo; a mistake here can silently disable or corrupt the actual running gate, not just a template

## Codebase Conventions

| Concern | Convention | Touchpoint |
|---|---|---|
| Fail-closed denial | Always route through `hook-event-log.js`'s `failClosed()`/`denyAndRecord()` — never a bespoke `process.exit(2)` | Both validator files' new top-level catch |
| `pattern_id` enum | Every value used by the validators must appear in `hook-schemas.md`'s schema table (line 134) | `src/references/hook-schemas.md` |
| Redaction/truncation | `detail`/`reason` fields pass through `redact()`'s 300-char truncation automatically via `recordEvent` — never hand-truncate | N/A (inherited for free via `failClosed`) |
| Wrapper shell script | `buildCommand`'s array-of-lines `.join('\n')` idiom — extend by inserting array elements, never restructure the join | `scripts/lib/build/claude-native-settings.ts` |
| Test harness | Colocated `scripts/**/*.test.ts`, real-subprocess invocation via `runPreToolUseHook`/`Bun.spawn(Sync)`, `withTempGitRepo` fixture from `scripts/lib/test-fixtures.ts` — reuse verbatim, no new subprocess harness (`V-INT-02`) | All three test files |

## Database/API Schema Changes

The `.blackhole/hook-events/<event-id>.json` schema (`hook-schemas.md` lines 126-137) gains one
additive `pattern_id` enum value. No field is added, removed, or renamed; no existing consumer's
parsing breaks.

| Field | Before | After |
|---|---|---|
| `pattern_id` enum | `<matched entry id>` \| `outside-worktree` \| `outside-cwd-fallback` \| `cwd-fallback-too-broad` \| `pattern-load-failure` \| `hook-input-parse-failure` | adds `uncaught-validator-error` |

The wrapper-level `hook-exec-error-*.json` shape (`claude-native-settings.ts:51`, `tier: "error"`)
is unchanged by this plan — see § Recommended Follow-Up for why closing that schema gap is
deferred rather than half-done here.

## Threat Model

Trigger: `route.security_review_required: true` (queue.json). All six STRIDE categories evaluated;
severity uses the four-tier vocabulary (`Critical`/`High`/`Medium`/`Low`).

| Category | Threat | Severity | Mitigation status |
|---|---|---|---|
| Spoofing | N/A — the hook trusts the harness-supplied payload's `tool_name`; no identity-spoofing surface exists inside validator decision logic itself | Low | Mitigated (out of scope, no change needed) |
| Tampering | A crafted `tool_input.file_path`/`cwd` (non-string) crashes the validator before any pattern check runs, so a Write/Edit that should be denied (system path, traversal, outside-worktree) is silently allowed instead — file-tampering via gate bypass | High | Mitigated — top-level catch converts the crash to `denyAndRecord` (exit 2) before any content is written |
| Repudiation | Pre-fix: the wrapper's fallback record for this exact case carries no `worktree`/`tool`/`detail`, so the specific call and its target cannot be reconstructed after the fact | Medium | Mitigated for the JS-exception class this issue targets — post-fix, the record now comes from *inside* the validator via `denyAndRecord`→`recordEvent`, which has real `cwd`/`tool` context and includes `error.message` in `detail`. Residual gap for process-level crashes (binary missing, OOM/timeout kill) is Accepted Risk — see § Recommended Follow-Up |
| Information Disclosure | `error.message`/`error.stack` written to stderr/record could leak path info | Low | Mitigated — `detail` passes through the existing `redact()` + 300-char truncation pipeline unchanged; the message content is a JS-native `TypeError` about argument types, not secret data |
| Denial of Service | Could a caller weaponize the fix to force excessive self-denials? | Low | Mitigated — the change only makes MORE calls fail closed (deny) instead of silently allowed; a caller gains nothing by triggering a deny of their own call, and no other caller's calls are affected (each hook invocation is independent, no shared state) |
| Elevation of Privilege | Fail-open on crash is effectively an unconditional allow with zero validation — the same severity class as the `<<\EOF` bypass closed in PR #517 (destructive-Bash gate) and a direct `V-SEC-11` bypass (sensitive-file gate) | High | Mitigated — the fix closes the crash-to-allow path structurally (any current or future uncaught exception in `main()`'s synchronous call graph now fails closed), independent of whether the specific `file_path`/`cwd` vector is reachable through a genuine (schema-conformant) Claude Code tool call |

## Execution Strategy & Stop Conditions

- If wrapping `main()` in `try/catch` causes ANY currently-passing test in
  `scripts/hooks-validate-bash.test.ts` or `scripts/hooks-validate-file.test.ts` to start failing,
  **stop and investigate before adjusting the test** — `process.exit()` inside the try block
  terminates the process immediately without unwinding to the catch, so a regression here means the
  catch is miscoded (e.g., catching something structurally different from an uncaught exception),
  not that the test's expectation was wrong.
- If the new stderr fail-open notice in `claude-native-settings.ts`'s `buildCommand` fires on the
  legitimate exit-0 or exit-2 branches (verified by the existing AC-4d/4e wrapper tests plus a new
  stderr assertion), **stop and fix line placement** before proceeding — the notice must appear only
  in the non-0/2 fallback branch.
- If `bun run scripts/checks/hooks.check.ts` (pattern-file schema validator) fails after any edit,
  **stop** — that check gates the fail-closed-on-pattern-load-failure trade-off's own safety
  precondition; a failure there is never safe to bypass.
- If the `templates/hooks/pretooluse/` and `.claude/hooks/` copies diverge after this change (they
  are byte-identical today, confirmed via `diff -q`), **stop** — that divergence would mean the fix
  landed in the template but not the live installed gate, or vice versa; check how `.claude/hooks/`
  is populated (build step vs. manual copy) before merging.

## Root-Cause Decision Record

- **Context**: Both validators already have a fail-closed convention (`readHookInput`/
  `loadBashPatterns`/`loadFilePatterns` wrapped in `try/catch` → `failClosed`), but two later-added
  code paths (`worktree-removal-guard.js:245`, `hook-event-log.js:96`, both reached from
  unprotected sections of `main()`) throw uncaught on non-string input, falling through to the
  wrapper's (and Claude Code's own native) exit-code-based fail-open.
- **Alternatives**:
  - *Easy path*: add narrow `typeof cwd !== 'string'` / `typeof filePath !== 'string'` /
    `typeof command !== 'string'` guards at exactly the two confirmed crash sites (this is what the
    prior investigation note's own "next experiment" suggested). Cheapest, directly closes the two
    demonstrated repros.
  - *Hard path*: wrap each validator's top-level `main()` invocation in a catch-all
    `try/catch` that routes any uncaught exception through the existing `failClosed()` helper.
- **Choice**: Hard path.
- **Rationale**: The narrow fix only protects the exact two lines an investigator happened to find
  today. `main()`'s call graph spans four utility modules
  (`bash-context.js`, `pattern-loader.js`, `worktree-removal-guard.js`, `hook-event-log.js`) whose
  own docstrings cite a long history of edge cases found by review (`#488`, `#506`, `#510`, `#512`,
  `#532`) — this class of code keeps growing. A generic catch-all converts "any future uncaught
  exception in this call graph" from silent-bypass to fail-closed-with-a-recorded-reason by
  construction, reusing the file's already-imported `failClosed` helper (`V-INT-02` — no new
  denial mechanism). Short-term cost: the top-level catch's default `pattern_id` is less specific
  than a hand-written guard's message per site — mitigated by preserving `error.stack`/
  `error.message` in the stderr notice and the recorded `detail` field. Long-term benefit: the
  defect *class* is closed, not an incomplete enumeration of "known bad inputs" that the next
  utility module addition can silently reopen.
- **Confidence**: High — reuses fully-audited existing machinery (`failClosed`), both validators'
  `main()` bodies are entirely synchronous (no `await`, no unhandled-promise-rejection gap), and
  both currently-known crash sites are demonstrated (with captured stack traces) to throw inside
  that synchronous call graph, before any `process.exit()` call.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test scripts/hooks-validate-bash.test.ts scripts/hooks-validate-file.test.ts scripts/lib/build/claude-native-settings.test.ts` to confirm the pre-existing suite is green before touching any file. — **AC**: baseline run completes, pass/fail counts quoted in the completion evidence, zero pre-existing failures.
- [ ] **Write Failing Tests — validator-level regressions**: In `scripts/hooks-validate-bash.test.ts`, add a test that sends `{"tool_name":"Bash","tool_input":{"command":"git worktree remove foo"},"cwd":12345}` (the investigation note's exact confirmed repro) and asserts `exitCode === 2`, `permissionDecision === 'deny'`, and a recorded event with `pattern_id: 'uncaught-validator-error'`. In `scripts/hooks-validate-file.test.ts`, add the equivalent for `{"tool_name":"Write","tool_input":{"file_path":12345,"content":"x"}}`. Extend each with a loop over `[12345, ['a'], {}, true]` for the relevant field to prove the fix closes the class, not one type. — **AC**: both new tests exist and fail against current code with `exitCode === 1` observed (not 2) — the exact pre-fix behavior the investigation note captured.
- [ ] **Write Failing Tests — wrapper stderr notice**: In `scripts/lib/build/claude-native-settings.test.ts`, extend `runWrapperWithStubExit` to also return `stderr` (Bun.spawnSync's `stdout`/`stderr` are already piped, only the return object needs `stderr: proc.stderr.toString()` added), then add an assertion to the existing stub-exit-1 and stub-exit-127 tests that `stderr` contains a fail-open notice (e.g. matches `/fail-open/i`), plus a new assertion on the existing stub-exit-0/exit-2 tests that stderr does NOT contain that notice. — **AC**: new/extended assertions fail against current code (stderr is currently empty for the fallback branch).
- [ ] **Implement — validate-bash-command.js**: Replace the trailing `main();` with a `try { main(); } catch (error) { console.error(...error.stack...); failClosed({ hook: HOOK, tool: 'Bash', error, patternId: 'uncaught-validator-error', label: 'validator logic' }); }` block, reusing the already-imported `failClosed`. — **AC**: the new regression test(s) in `hooks-validate-bash.test.ts` now pass (exit 2, correct `pattern_id`).
- [ ] **Implement — validate-file-changes.js**: Same shape, `tool: 'Write'`. — **AC**: the new regression test(s) in `hooks-validate-file.test.ts` now pass.
- [ ] **Implement — claude-native-settings.ts wrapper stderr notice**: Insert one `echo "[blackhole-hook] ${hookName}: validator process exited $code before producing a decision — call allowed (fail-open); see .blackhole/hook-events/" >&2` line into `buildCommand`'s array, immediately before the existing `'exit 0'` entry (i.e., inside the non-0/2 fallback branch only). — **AC**: the new/extended wrapper tests pass; existing AC-4d/4e assertions remain green (exit-code behavior unchanged, only stderr output added).
- [ ] **Update hook-schemas.md § Failure split**: Add a third sentence describing the new fail-closed-on-uncaught-exception behavior (citing `uncaught-validator-error`), and a fourth clause documenting the still-real, still-deliberate residual fail-open tier (process-level failure: missing `bun` binary, OOM kill, hook-timeout kill — none of which the validator's own JS-level catch can intercept). Add `uncaught-validator-error` to the `pattern_id` enum in the schema table (line 134). Add one sentence noting the `hook-exec-error-*.json` schema gap (no `tool`/`worktree`/`detail`, `tier: "error"` unclassified by Triage) as a known, deferred gap — see § Recommended Follow-Up. — **AC**: the updated section names all four failure classes; `bun run scripts/checks/hooks.check.ts` (if it validates doc/pattern consistency) still passes.
- [ ] **Verify Integrity**: Run the full targeted suite (`bun test scripts/hooks-validate-bash.test.ts scripts/hooks-validate-file.test.ts scripts/lib/build/claude-native-settings.test.ts`) plus lint on touched files. — **AC**: full targeted suite green, lint clean, both quoted in the completion evidence.

## Sprint Contract

| Task | AC |
|---|---|
| TDD Baseline Verification | Baseline suite run, pass/fail counts quoted, zero pre-existing failures |
| Write Failing Tests — validator regressions | New tests exist, fail pre-fix with `exitCode === 1` observed |
| Write Failing Tests — wrapper stderr | New/extended assertions exist, fail pre-fix (stderr empty) |
| Implement validate-bash-command.js | Bash-side regression test(s) pass: exit 2, `pattern_id: 'uncaught-validator-error'` |
| Implement validate-file-changes.js | File-side regression test(s) pass: exit 2, `pattern_id: 'uncaught-validator-error'` |
| Implement wrapper stderr notice | Wrapper stderr assertions pass; AC-4d/4e exit-code assertions unaffected |
| Update hook-schemas.md | All four failure classes documented; pattern_id enum updated; doc-consistency check (if any) passes |
| Verify Integrity | Full targeted suite green, lint clean |

Tasks with no narrower AC than "all tests and linters pass" — none; every task above has a
measurable, test-backed condition.

## Recommended Follow-Up (out of this plan's Touch-Paths)

Three of the issue's seven acceptance-criteria items require touching files outside the declared
Touch-Paths (`.claude/rules/blackhole-vcodes.md` for a new V-code, `src/references/
orchestrator-runtime.md` for Triage wiring) and are interdependent with each other — minting a
V-code with no consumer, or enriching the wrapper's record schema with no classifier to read it, is
speculative half-work (`V-YAGNI-01`). Recommend filing a single fast-follow issue bundling:

1. Enrich `claude-native-settings.ts`'s fallback record (`claude-native-settings.ts:51`) to include
   `worktree` (resolvable via a `git -C ... rev-parse --show-toplevel` call in the shell script)
   and `tool`, matching the standard event schema.
2. Mint a new V-code (e.g. `V-HOOK-03`) in `.claude/rules/blackhole-vcodes.md` for "the gate itself
   failed and defaulted to allow" — today `V-HOOK-01` (denied) and `V-HOOK-02` (risky-but-allowed,
   flagged) cover neither case.
3. Wire `orchestrator-runtime.md` § Triage step 1b to recognize `tier: "error"` events and append
   the new V-code row, closing the gap this plan's Claims Verified #9 confirms exists today.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
