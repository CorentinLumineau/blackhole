---
issue: 472
plan_base_commit: b2e764a
track: standard
task_type: null
threat_screen_passed: true
ui_gate: null
rulings_checked_at: 4
---

# Implementation Plan — Issue #472

## Objective

Close the gap the approved design (`.blackhole/plans/issue-472-design.md`, Option C) identified:
`compileClaudeNativeTarget()` ships nothing under `.claude/hooks/` and never wires
`.claude/settings.json`, so this repo's own campaign — the highest-hours-per-week unattended
worker surface blackhole has — runs with **zero PreToolUse interception** even though both
consumer-facing plugin bundles (`plugins/blackhole/`, `plugins/blackhole-claude/`) have carried
the gate since #470. Ship AND wire:

1. Copy `templates/hooks/pretooluse/` into `.claude/hooks/` (`copyHooksDir`, reused verbatim).
2. Add an idempotent, read-modify-write merge that registers `hooks.PreToolUse` in
   `.claude/settings.json`, using a command template resolvable without `${CLAUDE_PLUGIN_ROOT}`
   (project-native hooks have no plugin-install context to resolve that variable against).
3. Specify and test the **third outcome** beyond allow/deny — the validator process itself
   failing to execute — as a deliberate **degraded-with-record** behavior, not a silent fail-open
   and not an unconditional fail-closed (see § Threat Model, Denial of Service row).

Rejected alternatives (do not drift back toward these): **A** (copy-only, no settings.json wiring
— silent no-op, looks like a fix and is not one) and **B** (hoist `copyHooksDir` into every
`compile*Target` — contradicts #447 Design Decision 1's deliberate isolation and still leaves
`.claude/`'s wiring problem unsolved). Full rationale: design § 2.

## Touch-Paths

- `scripts/lib/build/paths.ts` — add `CLAUDE_NATIVE_ROOT = '.claude'` constant (parallels
  `DISTRIBUTION_ROOT` / `CLAUDE_DISTRIBUTION_ROOT`).
- `scripts/lib/build/trees.ts` — no signature change to `copyHooksDir`; called from a new site.
- `scripts/lib/build/targets.ts` — `compileClaudeNativeTarget()` gains two calls: `copyHooksDir`
  and the new `mergeClaudeSettingsHooks`.
- `scripts/lib/build/claude-native-settings.ts` (**new**) — the settings.json merge logic.
- `scripts/lib/build/claude-native-settings.test.ts` (**new**) — unit tests (idempotency,
  unrelated-key survival, exit-code discrimination).
- `scripts/lib/build/clean.ts` — `cleanBuildDirectories()` gains `cleanDir('.claude/hooks')`
  (unconditional, alongside the existing narrowed `.claude/*` cleans); `.claude/settings.json`
  is explicitly **never** passed to `cleanDir` — read-modify-write only.
- `scripts/checks/hooks.check.ts` — extend `HOOK_BUNDLE_ROOTS` to include `CLAUDE_NATIVE_ROOT`;
  update its doc comment (no longer "consumer install surfaces" only).
- `scripts/checks/claude-native-settings.check.ts` (**new**) — the settings.json wiring check.
- `scripts/verify.claude-native-settings.test.ts` (**new**) — integration test, mirrors
  `scripts/verify.hooks.test.ts`.
- `scripts/lib/build/facts.ts` — `EXPECTED_CHECK_COUNT` bump (derive live, see Task 6).
- Generated/committed output of `bun run build` — **do not hand-edit, regenerate via build**:
  `.claude/hooks/**`, `.claude/settings.json`. These join `.claude/agents/`, `.claude/rules/`,
  `.claude/skills/` as build-generated content this repo commits directly (confirmed: no
  `.gitignore` entry excludes `.claude/hooks` or `.claude/settings.json`, and the three sibling
  dirs are already tracked in `git ls-tree origin/main -- .claude/`).

No `src/**` sources are touched by this issue — `scripts/lib/build/targets.ts` is itself part of
the build pipeline, not build-source-generated content, so the "plus all generated dist trees"
citation convention does not apply here; the touch-paths above are the complete, explicit list
(`V-SCOPE-02`).

## Critical Files

- `scripts/lib/build/claude-native-settings.ts` — writes to a file (`.claude/settings.json`) that
  may carry maintainer-set `permissions`/`env`/`skillOverrides`. A bug here is data loss on the
  maintainer's own machine, not a test failure — treat with the same care as an auth-config file.
- `templates/hooks/pretooluse/utils/hook-event-log.js` — **read-only** reference for this issue;
  its `redact()`/`recordEvent()` contract must stay unchanged and is reused, not duplicated, by
  the new degraded-with-record fallback (§ Design Decisions).
- `scripts/lib/build/clean.ts` — `cleanBuildDirectories()` already carries a documented, narrow
  exception for `.claude/` (initiatives/, progress.md must survive a rebuild); this plan adds to
  that narrowed set and must not regress it.

## Codebase Conventions

| Touchpoint | Convention | Source |
|---|---|---|
| File-copy into a bundle's `hooks/` subtree | `copyHooksDir(destRoot)` — call it, do not reimplement | `scripts/lib/build/trees.ts:22-32` (V-INT-02) |
| Atomic JSON write (tmp + rename) | write to `<target>.tmp`, `fs.writeFileSync`, then `fs.renameSync` to the real path | `scripts/campaign-resume-signal.ts:219-221` (`writeResumeRequestAtomic`) — reused idiom, generalized for `.claude/settings.json` |
| Bundle-root constants | centralized in `scripts/lib/build/paths.ts` (`DISTRIBUTION_ROOT`, `CLAUDE_DISTRIBUTION_ROOT`, …) — never inline a literal path at a call site | `scripts/lib/build/paths.ts` |
| Check/test file pairing | `scripts/checks/{domain}.check.ts` exports `runChecks(): CheckResult[]`; paired `scripts/verify.{domain}.test.ts` asserts on real `bun run build` output via `runFullBuildOnce()` | `scripts/checks/hooks.check.ts` / `scripts/verify.hooks.test.ts` |
| Temp-dir test fixture | `withTempDir(prefix, fn)` — reused, never hand-rolled `fs.mkdtempSync`/`fs.rmSync` pairs | `scripts/lib/test-fixtures.ts` |
| Secret redaction before durable write | `redact()` in `hook-event-log.js` — reused unchanged for the two "process ran" decision paths; the new degraded-fallback path deliberately carries **no** command/user content (see § Design Decisions) rather than re-implementing `redact()` in shell (V-INT-02) | `templates/hooks/pretooluse/utils/hook-event-log.js` |
| `.claude/` rebuild narrowing | `cleanBuildDirectories()` cleans only the subdirs build.ts fully regenerates under `.claude/`; `initiatives/`, `progress.md`, and (as of this plan) `settings.json` are explicitly excluded | `scripts/lib/build/clean.ts` |

## Database/API Schema Changes — `.claude/settings.json` merge contract

No database changes. The "schema" here is the merge contract for `.claude/settings.json`, the
file this plan's highest-severity risk (Tampering/Elevation of Privilege, § Threat Model) centers
on.

**Read-modify-write scope**: the merge touches **exactly one** key path —
`hooks.PreToolUse` — and nothing else. Every other top-level key (`env`, `permissions`,
`attribution`, `skillOverrides`, any other `hooks.*` event type, and any `hooks.PreToolUse` entry
not carrying a blackhole fingerprint) passes through byte-for-byte untouched.

**Idempotency via fingerprint replace-not-append**: each blackhole-owned `PreToolUse` entry is
identified by a stable substring in its `hooks[0].command` (`validate-bash-command.js` for the
`Bash` matcher, `validate-file-changes.js` for the `Write|Edit` matcher). On merge: if an entry
with a matching fingerprint already exists in the array, replace it in place (same index); if not,
append. Running the merge twice on identical input is required to produce byte-identical output
the second time.

**Command template — the ERROR-outcome contract**. Per-matcher command (illustrative; exact shell
escaping is Task 4's job, this is the binding *behavior* contract):

```
bun run "$CLAUDE_PROJECT_DIR/.claude/hooks/validate-bash-command.js"
code=$?
if [ "$code" = "0" ] || [ "$code" = "2" ]; then exit "$code"; fi
# any other exit code = the validator process itself could not run to completion
# (bad path, missing binary, crash before it reaches its own failClosed()) — degraded-with-record:
# log a minimal, content-free event, then allow, so an infra hiccup can never stall the
# orchestrator's own session (see § Threat Model, Denial of Service).
mkdir -p "$CLAUDE_PROJECT_DIR/.blackhole/hook-events" 2>/dev/null
printf '{"version":1,"recorded_at":"%s","hook":"validate-bash-command","decision":"allow","tier":"error","pattern_id":"hook-exec-failure","reason":"validator process exited %s before producing a decision"}\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$code" > "$CLAUDE_PROJECT_DIR/.blackhole/hook-events/hook-exec-error-$(date +%s%N).json" 2>/dev/null
exit 0
```

Same shape for the `Write|Edit` matcher against `validate-file-changes.js`.

**Why 0/2 pass through verbatim, not a blanket `||` fallback**: exit 2 is the validator's own
deliberate *deny*. A naive `command1 || fallback-that-exits-0` would convert every legitimate deny
into an allow — a CRITICAL security regression, not a robustness improvement. The explicit
`code=$?` capture and branch is what this plan requires reviewed and tested (Task 4, AC-4d) —
it is the single most load-bearing line in this contract.

**Path variable**: `$CLAUDE_PROJECT_DIR` is the working hypothesis (Assumption 1, design § 7,
carried forward — not yet confirmed by live execution). Task 1 below is a go/no-go checkpoint
that must resolve before Task 4 writes the final command string.

## Task Breakdown

1. **Confirm `$CLAUDE_PROJECT_DIR` resolution for a project-level hook (go/no-go checkpoint).**
   Add a throwaway project-level `.claude/settings.json` `PreToolUse` entry that only echoes
   `$CLAUDE_PROJECT_DIR` to a scratch file and always exits 0; trigger a real tool call in this
   repo's own live session; read the scratch file back; remove the throwaway entry.
   — **AC**: the scratch file contains the correct absolute repo root, confirmed by direct
   read-back in this session's evidence gate (quote the actual file contents) — OR, if resolution
   fails, an alternative resolvable-path strategy is identified and substituted, with the same
   confirmation, before Task 4 proceeds. This is a hard gate — Task 4 may not write a final
   command string against an unconfirmed path variable.

2. **Add `CLAUDE_NATIVE_ROOT` and extend `HOOK_BUNDLE_ROOTS`.** In `scripts/lib/build/paths.ts`,
   add `export const CLAUDE_NATIVE_ROOT = '.claude';`. In `scripts/checks/hooks.check.ts`, add it
   to `HOOK_BUNDLE_ROOTS` (`[DISTRIBUTION_ROOT, CLAUDE_DISTRIBUTION_ROOT, CLAUDE_NATIVE_ROOT]`) and
   update the array's doc comment to reflect that one entry is the maintainer-only native target,
   not a consumer install surface.
   — **AC**: `scripts/verify.hooks.test.ts` (unmodified — it already parameterizes over
   `HOOK_BUNDLE_ROOTS`) fails against current `origin/main` (no `.claude/hooks/` exists yet) and
   passes once Task 3 ships the copy — i.e. this task alone makes the existing suite red, proving
   the extension is wired to something real, not a no-op.

3. **Wire the file copy.** In `compileClaudeNativeTarget()` (`scripts/lib/build/targets.ts`), add
   `copyHooksDir(path.join(root, CLAUDE_NATIVE_ROOT));`. In `cleanBuildDirectories()`
   (`scripts/lib/build/clean.ts`), add `cleanDir(path.join(root, '.claude', 'hooks'));`
   unconditionally, alongside the existing `.claude/agents` / `.claude/rules` /
   `.claude/skills/blackhole` cleans, with a one-line comment noting `hooks/` is 100%
   template-generated (safe to wipe-and-recopy) unlike `settings.json`.
   — **AC**: after `bun run build`, `.claude/hooks/{hooks.json,validate-bash-command.js,
   validate-file-changes.js,patterns/bash-patterns.json,patterns/file-patterns.json,utils/*.js}`
   exist on disk and are byte-identical to `templates/hooks/pretooluse/`'s source tree (Task 2's
   test now passes). Separately: place a stray file inside `.claude/hooks/`, rerun `bun run
   build`, assert the stray file is gone (proves clean-then-recopy) — a new assertion in
   `scripts/verify.claude-native-settings.test.ts` or `scripts/verify.hooks.test.ts`.

4. **Implement the settings.json merge.** New `scripts/lib/build/claude-native-settings.ts`:
   `computeMergedSettings(existing: unknown): object` (pure — fingerprint replace-not-append per
   § Database/API Schema Changes) and `mergeClaudeSettingsHooks(claudeRoot: string): void`
   (reads existing `.claude/settings.json` or `{}`, computes the merge, writes atomically via
   `<path>.tmp` + `fs.renameSync`, mirroring `writeResumeRequestAtomic`). Command strings use the
   `$CLAUDE_PROJECT_DIR`-based, exit-code-discriminating template from § Database/API Schema
   Changes, using the path confirmed in Task 1.
   — **AC-4a** (idempotency): merge run twice via `withTempDir` on identical input produces
   byte-identical `.claude/settings.json` on both runs.
   — **AC-4b** (no clobbering): a synthetic `{"permissions": {"foo": "bar"}}` written before the
   merge survives byte-for-byte after it.
   — **AC-4c** (no clobbering of foreign hooks): a synthetic non-blackhole `PreToolUse` entry
   (e.g. `matcher: "Grep"`) survives the merge untouched, and array position of unrelated entries
   is preserved.
   — **AC-4d** (CRITICAL — exit-code discrimination): a stub script standing in for
   `validate-bash-command.js` that exits 0, 2, 1, and 127 in turn is invoked through the generated
   wrapper command (via `Bun.spawnSync`, same harness style as `scripts/hooks-validate-bash.test.ts`);
   the wrapper's own exit code equals the stub's for 0 and 2, and equals 0 (not the stub's code)
   for 1 and 127.
   — **AC-4e** (degraded-with-record): for the exit-1 and exit-127 cases in AC-4d, exactly one new
   JSON file appears under `.blackhole/hook-events/` matching
   `{tier: "error", decision: "allow", pattern_id: "hook-exec-failure"}`.

5. **New check: `.claude/settings.json` wiring.** `scripts/checks/claude-native-settings.check.ts`
   — `evaluateClaudeSettingsHooksWiring(claudeRoot): string[]` (post-build: `.claude/settings.json`
   exists, parses, `hooks.PreToolUse` contains one entry per required matcher (`Bash`,
   `Write|Edit`) fingerprinted to `.claude/hooks/validate-*.js`, and no entry's command contains
   the literal string `${CLAUDE_PLUGIN_ROOT}`) and `runChecks(): CheckResult[]` returning exactly
   `[checkClaudeSettingsHooksWiring()]` (id `V-CLAUDESETTINGS-01`). Paired
   `scripts/verify.claude-native-settings.test.ts`, mirroring `scripts/verify.hooks.test.ts`'s
   `runFullBuildOnce()` pattern.
   — **AC**: `bun run scripts/verify.ts` after a full build prints `✓ V-CLAUDESETTINGS-01`; a
   mutation test (corrupt `.claude/settings.json`'s `hooks.PreToolUse` to drop the `Bash` matcher,
   rerun the check function directly against that fixture) returns a non-empty error list.

6. **Bump `EXPECTED_CHECK_COUNT` — derive live, do not hardcode from this plan.** Current baseline
   on `origin/main`: `EXPECTED_CHECK_COUNT = 39` (`scripts/lib/build/facts.ts:117`). Task 5 is
   expected to add exactly one new `CheckResult` (39 → 40), but this plan's number is a prediction,
   not a fact — two PRs already collided on this exact constant this campaign. The implementer
   MUST run `bun run scripts/verify.ts` immediately before editing this constant and read the
   actual `results.length` (or the "expected N checks, ran M" warning line if already mismatched)
   rather than trusting this plan's arithmetic.
   — **AC**: `bun run scripts/verify.ts` prints no "Warning: expected N checks, ran M checks"
   mismatch line after the bump.

7. **Live interception verification on this repo's own worktree — the design's non-negotiable AC
   item 4.** Scoped safely per design § 7 Assumption 5: invoke the built
   `.claude/hooks/validate-bash-command.js` directly via `Bun.spawn` with synthetic stdin, the same
   subprocess-harness pattern `scripts/hooks-validate-bash.test.ts` already uses — **not** a live
   destructive Bash call inside the orchestrator's real session.
   — **AC (a)**: a BLOCK-tier command (e.g. `rm -rf /`) piped as `tool_input.command` exits 2,
   with a deny decision recorded under `.blackhole/hook-events/` — quote the real stdout/stderr
   and exit code.
   — **AC (b)**: a benign command (e.g. `ls`) piped the same way exits 0 with no block recorded —
   confirms normal operation is not degraded, not only that BLOCK-tier works.

8. **Commit the generated `.claude/` output.** After Tasks 1-7 land, run `bun run build` once and
   stage `.claude/hooks/` and `.claude/settings.json` — consistent with the already-committed
   `.claude/agents/`, `.claude/rules/`, `.claude/skills/` convention (no `.gitignore` exclusion
   applies to either new path).
   — **AC**: `git status --porcelain -- .claude/hooks .claude/settings.json` is clean after commit
   (nothing untracked or modified remains).

## Dependency Blast-Radius

Below the 3-consumer threshold for a mandatory section (`planner.md` § Standard Track), included
here because the human-provided Output Format for this plan explicitly requested it. Reuses the
design's own grep-based scan (§ 6), extended for this plan's two new/changed interfaces:

| Consumer (file:line) | Classification | Note |
|---|---|---|
| `scripts/verify.hooks.test.ts` (loops `HOOK_BUNDLE_ROOTS`) | TRANSPARENT | Automatically gains `.claude` coverage from Task 2's array extension — no test-file edit needed, confirmed by grep (`HOOK_BUNDLE_ROOTS[0]` references are index-pinned to `DISTRIBUTION_ROOT`, unaffected by an append) |
| `scripts/build.test.ts` (`CLAUDE_DISTRIBUTION_ROOT` assertions) | TRANSPARENT | Asserts a different constant (`CLAUDE_DISTRIBUTION_ROOT`, not the new `CLAUDE_NATIVE_ROOT`) — untouched |
| `scripts/lib/build/clean.ts` callers (`scripts/build.ts` or equivalent entrypoint) | TRANSPARENT | `cleanBuildDirectories()` signature unchanged; new internal `cleanDir` call only |
| Any maintainer's local `.claude/settings.json` (this repo only) | BREAKING if the merge is wrong, TRANSPARENT if correct | Single file, single checkout — this is the entire point of Task 4's AC-4a/4b/4c |

Only one consumer carries real behavior-change risk (`.claude/settings.json` itself), matching the
design's own count.

## Threat Model

`security_review_required: TRUE @ 92` (route R-00011) — all six STRIDE categories evaluated.

| Category | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| **Spoofing** | A worker already holding unattended Write access edits `.claude/settings.json` itself to strip or neuter the `hooks.PreToolUse` block, disabling the gate that would otherwise constrain it | Medium | Structurally identical to the pre-existing accepted risk for consumer-repo `hooks.json` (#447) — exploiting it requires the worker already having passed the gate on a prior call, so it is second-order, not a new capability this issue grants. Closing it needs file-integrity monitoring outside a build script's scope (V-YAGNI-01 boundary) | Accepted Risk |
| **Tampering** | The merge corrupts or clobbers unrelated maintainer config (`permissions`, `env`, `skillOverrides`, foreign `hooks.*` entries) on rebuild | High | Read-modify-write discipline scoped to exactly `hooks.PreToolUse`; atomic tmp+rename write; AC-4b/4c regression tests assert byte-for-byte survival of unrelated keys and foreign entries | Mitigated |
| **Tampering** | A naive `command1 \|\| fallback` wrapper silently converts a legitimate deny (exit 2) into an allow | Critical | Explicit `code=$?` capture with 0/2 pass-through before any fallback logic runs; AC-4d unit test asserts exit 2 propagates verbatim through the wrapper | Mitigated |
| **Repudiation** | A hook decision (deny/warn/error) occurs with no durable record, so nobody can later confirm whether interception happened | Medium | Existing `recordEvent`/`denyAndRecord`/`warnAndRecord` reused unchanged for the two "process ran" paths; new degraded-with-record fallback (AC-4e) covers the "process could not run" path. Residual: total shell-interpreter unavailability is out of scope — the harness's own hook execution fails regardless of anything blackhole does | Mitigated (for the paths this issue controls) |
| **Information Disclosure** | The degraded-with-record fallback leaks command arguments or secrets into `.blackhole/hook-events/*.json` | High | The fallback record is deliberately content-free (hook name, exit code, timestamp only) — no stdin/command data is echoed, avoiding a shell re-implementation of `redact()` (V-INT-02). The two "process ran" paths reuse `redact()` unchanged | Mitigated |
| **Denial of Service** | A BLOCK-tier deny, or an infrastructure hiccup misclassified as a deny, stalls the orchestrator's own live session with no human watching | High | The exit-code-discrimination contract (Tampering/Critical row above) is the same mechanism that prevents this: only a genuine validator-produced deny (exit 2) blocks; any execution failure degrades to allow. A false BLOCK-tier match against the orchestrator's own benign call remains possible (same pattern-matching risk every consumer repo already accepts) — Task 7 AC (b) explicitly verifies a benign command is not degraded before merge | Mitigated |
| **Elevation of Privilege** | The merge accidentally widens `permissions` or another unrelated key while merging hooks, granting a worker more capability than before | Critical | `computeMergedSettings` is SRP-scoped — no code path reads or writes any key other than `hooks.PreToolUse`; AC-4b is the direct regression proof | Mitigated |

## Design Decisions

- **Ship + Wire (Option C)**, per the approved design's full trade-off analysis
  (`.blackhole/plans/issue-472-design.md` §§ 2-3) — not restated here. This plan's Task Breakdown
  is that design's follow-on implementation, executing the go/no-go checkpoint (Assumption 1) the
  design explicitly deferred to it.
- **ERROR-outcome resolution (owner's binding requirement)**: **degraded-with-record**, not a bare
  fail-open and not an unconditional fail-closed. Rationale: an unconditional fail-closed on any
  non-zero exit would let an infrastructure hiccup (missing `bun`, a transient path issue) stall
  the orchestrator's own session — strictly worse than the current zero-interception state, per
  the design's own Adversarial Evaluation (§ 3, row 4). A bare fail-open (do nothing on failure)
  silently restores the exact gap this issue exists to close. Degraded-with-record threads the
  needle: the tool call proceeds (no deadlock risk), but the failure is durably recorded under
  `.blackhole/hook-events/` with a distinguishing `tier: "error"`, so Triage (per
  `hook-event-log.js`'s own module doc comment) surfaces it rather than it vanishing unnoticed.
  This is layered on top of, not a replacement for, the harness's own platform-level exit-code
  contract (only exit 2 blocks — confirmed by `hook-event-log.js`'s own comment on `denyAndRecord`).
- **`.claude/hooks/` and `.claude/settings.json` are committed, generated content** — the same
  convention already applied to `.claude/agents/`, `.claude/rules/`, `.claude/skills/`. This
  resolves the approved design's Assumption Audit item 2 (flagged `~ Contestable`, pending
  `git check-ignore` re-confirmation): confirmed this session — no `.gitignore` entry excludes
  either path, and the three sibling `.claude/*` dirs are already tracked. `.claude/settings.json`
  specifically is never deleted by `cleanBuildDirectories()` (Task 3) — unlike `hooks/`, which is
  fully regenerated on every build, `settings.json` is read-modify-write only, forever.

## References

- Approved design: `.blackhole/plans/issue-472-design.md` (Option C chosen; § 2 trade-off matrix,
  § 3 adversarial evaluation, § 7 assumption audit — Assumption 1 is this plan's Task 1).
- Steelmanned precedent this issue closes the gap on: `.blackhole/plans/issue-447.md` § Design
  Decisions, item 1.
- Codebase Conventions reused: `scripts/lib/build/trees.ts:22-32` (`copyHooksDir`, V-INT-02);
  `scripts/campaign-resume-signal.ts:219-221` (atomic tmp+rename write idiom); `scripts/checks/
  hooks.check.ts` + `scripts/verify.hooks.test.ts` (check/test pairing pattern); `scripts/lib/
  test-fixtures.ts:withTempDir`; `templates/hooks/pretooluse/utils/hook-event-log.js` (`redact`,
  `recordEvent`, reused unchanged).
- Direct evidence gathered this session (origin/main@`b2e764a`, `8de7f7f` merged): `compileClaude
  NativeTarget()` (`scripts/lib/build/targets.ts:103-136`) has no `copyHooksDir` call and no
  settings.json handling; `templates/hooks/pretooluse/hooks.json`'s command strings use
  `${CLAUDE_PLUGIN_ROOT}` (plugin-install-context only); `.gitignore` excludes neither
  `.claude/hooks` nor `.claude/settings.json`, and `.claude/{agents,rules,skills}` are already
  tracked; `scripts/lib/build/clean.ts`'s `cleanBuildDirectories()` already documents a narrow,
  deliberate exception for `.claude/` maintainer state.
- Rulings: `documentation/reference/product-principles.md`, `rulings_revision: 4` — R-001, R-002,
  R-003 read; no conflicts (`ruling_conflicts: []`).
