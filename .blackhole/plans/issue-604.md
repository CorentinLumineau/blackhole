---
issue: 604
track: quick
task_type: bugfix
threat_screen_passed: true
plan_base_commit: c26fa70f619d06a68ed76e423fc5ed41c654c99d
---

# Plan: Issue #604 — Hook-event log has no explicit test-isolation sink

## Objective

Give `recordEvent()` (`templates/hooks/pretooluse/utils/hook-event-log.js`) an explicit,
inspectable output-directory override (`BLACKHOLE_HOOK_EVENT_DIR`) so the durable
`.blackhole/hook-events/` write path is no longer *implicit* in `cwd`-derived git resolution,
and add a dedicated test proving the override takes precedence. Fail-closed behaviour of both
PreToolUse validators is untouched — this changes only where a non-allow decision's record is
written, never whether the call is denied.

## Root-Cause Verification (Hard Choice Protocol, V-FIX-01)

**The issue's stated mechanism does not match what the code does today — verified, not assumed.**

The issue claims `scripts/hooks-validate-bash.test.ts` spawns the real hook binary with a cwd
inside the main clone, so `bun run verify` writes one event file per denial-asserting test case.
Checked against the actual code:

- Every test in `scripts/hooks-validate-bash.test.ts` (44 `test(` blocks) and
  `scripts/hooks-validate-file.test.ts` (24 `test(` blocks) invokes the hook subprocess through
  `withTempGitRepo` / `withLinkedWorktree` / `withRemoteTrackedWorktree`
  (`scripts/lib/test-fixtures.ts:106-190`) — each of which `git init`s a **fresh temp
  directory**, passes that temp directory as the subprocess `cwd`, and `fs.rmSync`s it in a
  `finally` block once the test settles (async-safe — `withTempDir` is documented as unsafe for
  this exact reason and is never used for hook spawns).
- `recordEvent()` (`hook-event-log.js:198-225`) resolves its destination via
  `mainCloneRoot(cwd)` → `git rev-parse --git-common-dir` **at that same cwd**. For a
  `withTempGitRepo`-created dir this resolves inside the temp dir itself; for a
  `withLinkedWorktree`/`withRemoteTrackedWorktree` pair it resolves to the temp **main repo**
  (still inside the removed temp tree, never the real project). Every test-suite code path
  therefore already writes into a directory that gets deleted at test end — not into
  `<project>/.blackhole/hook-events/`.
- The one `Bun.spawn` the issue cites by line number (`hooks-validate-bash.test.ts:124`) is
  itself inside a `withTempGitRepo(..., async (repo) => { ... cwd: repo ... })` block — the exact
  isolation the issue says is absent.

**Actual root cause, confirmed from the archived evidence itself**
(`.blackhole/archive/hook-events-turn8/`, 147 files): every `rm-rf-root`/heredoc-fixture event's
`worktree` field is `/home/clumineau@e-xpertsolutions.lan/Documents/Git/perso/blackhole` — the
real main clone, not a temp path. Cross-referencing `detail` text against three untracked,
gitignored (`.gitignore:2` → `.blackhole/`) Python probe scripts still sitting in `.blackhole/`
(`probe517.py`, `probe517b.py`, `probe541.py`) shows a verbatim match: each script builds the
hook-shaped JSON payload itself and sets `"cwd": "/home/.../blackhole"` (or, in `probe541.py`,
a self-built temp repo — consistent with that script's cases *not* appearing among the polluting
set) and shells out to the hook binary directly via `subprocess.run`, bypassing the test harness
and its isolation entirely. These were ad hoc manual verification runs during #517/#532
development, not `bun run verify` output. The 68 "real" events counted in the issue are genuine
PreToolUse refusals from live orchestrator/worker sessions (confirmed: sampled `outside-worktree`
events carry real scratchpad/worktree paths, matching live session activity, not fixture text).

**Disposition**: `bun run verify` on a clean tree already does not write into the real
`.blackhole/hook-events/` — AC1 is structurally satisfied by the existing `withTempGitRepo`
isolation and is not this fix's job to create. This was verified by static trace of the spawn/cwd
chain (workstation resource-frugal-testing policy and the spawning instruction both rule out
running the full suite from this planning pass); the implementer should confirm with a **scoped**
run of only the new test plus 2-3 pre-existing `hooks-validate-bash.test.ts` cases (never the
full suite) per `resource-frugal-testing.md`.

The issue's proposed remedy (explicit env-var override + a test proving it) is still worth
building, for reasons independent of the corrected root cause:

1. It literally satisfies AC3 ("explicit and inspectable... rather than a `NODE_ENV`-style
   implicit mode") and AC4 (a test asserting the redirection holds) as written.
2. It is a genuine defense-in-depth improvement: today's isolation is *correct* but *implicit*
   (derived from `cwd` git resolution with no way to force it) — an override makes the
   isolation guarantee independently verifiable and gives any future harness (CI, a sandboxed
   probe script that opts in) an explicit lever instead of having to fake a git context.
3. It does **not** touch, weaken, or relax either validator's block/warn/allow decision logic —
   scoped entirely to the recording sink, per the issue's own constraint.

**Alternative considered and rejected**: doing nothing (closing as "already isolated"). Rejected
because AC3/AC4 ask for an inspectable mechanism as a first-class deliverable, not merely for the
already-true zero-pollution outcome — and the override is small, additive, and testable in
isolation.

## Touch-Paths

Declared here supersede `queue.json`'s filing-time estimate (`hooks-validate-file.test.ts` was
listed there but is not touched — see rationale below; `scripts/lib/test-fixtures.ts` was
omitted there but is required — see rationale below).

- `templates/hooks/pretooluse/utils/hook-event-log.js` (source) — plus all generated dist trees
  per `scripts/lib/build/targets.ts` (verified present today at `.claude/hooks/utils/`,
  `.agents/build/hooks/utils/`, `plugins/blackhole/hooks/utils/`,
  `plugins/blackhole-claude/hooks/utils/`; regenerated by `bun run build`, never hand-edited)
- `scripts/lib/test-fixtures.ts` — shared hook-subprocess spawn helper (`runPreToolUseHook`)
  gains one optional parameter; this file is not itself compiled to a dist tree (test-only)
- `scripts/hooks-validate-bash.test.ts` — new AC4 test, added near the existing bash-tier tests

**Explicitly not touched**: `scripts/hooks-validate-file.test.ts` — it consumes
`runPreToolUseHook` unmodified (the new parameter is optional and defaults to today's exact
behavior), and none of its existing assertions change. `templates/hooks/pretooluse/validate-bash-command.js`
and `validate-file-changes.js` — both only call `denyAndRecord`/`warnAndRecord`, which already
funnel through the one `recordEvent()` this fix changes; no call-site edits needed there.

## Documentation Impact

`docs_governance.enabled: true` in `.blackhole/config.json`, so this section is required.
`grep -rl "recordEvent\|hook-events" documentation/` returns no matches — no file under
`documentation/` describes this write path today.

**None** — the only new surface is the `BLACKHOLE_HOOK_EVENT_DIR` env var, which is
test-harness-internal (declared in this plan's API/Schema Baseline below, not a
campaign-operator-facing config key), and `docs_impact: false` was already the router's
confidence-90+ classification for this issue.

## API / Schema Baseline

New environment variable, read only by `recordEvent()`:

| Key | Type | Default | Read by | Effect when set |
|---|---|---|---|---|
| `BLACKHOLE_HOOK_EVENT_DIR` | string (absolute or relative directory path) | unset | `templates/hooks/pretooluse/utils/hook-event-log.js` `recordEvent()` | When a non-empty string, `recordEvent()` writes the event JSON file directly under this directory (creating it via `fs.mkdirSync(..., { recursive: true })` exactly as today) and **skips** the `mainCloneRoot(cwd)` git resolution entirely — no git context is required. When unset or empty, behavior is byte-for-byte identical to today: resolve `mainCloneRoot(event.cwd \|\| process.cwd())`, write under `<destRoot>/.blackhole/hook-events/`, or `console.error` and skip recording if no git context is found. |

This is the first `BLACKHOLE_*`-prefixed environment variable in the codebase (confirmed: no
existing `process.env.BLACKHOLE_*` reads in `scripts/`, `templates/`, or `src/`) — it establishes
rather than follows a naming precedent; the `BLACKHOLE_<COMPONENT>_<PURPOSE>` shape mirrors the
project's own name-prefixing convention used elsewhere for tool config (e.g. mercure's
`CLAUDE_CODE_MAX_*` vars in `mercure-agent-delegation.md`).

**Fail-closed behavior is unchanged in both branches**: an unwritable sink (override or resolved)
still hits the existing `catch { console.error(...) }` in `recordEvent()` and never throws;
`denyAndRecord`'s block decision (exit 2, stderr reason) happens unconditionally before
`recordEvent` is even called, so a recording failure can never convert a refusal into an allow.

## Task Steps

1. **`scripts/lib/test-fixtures.ts` — add optional `eventDir` parameter to `runPreToolUseHook`.**
   Change the signature to
   `runPreToolUseHook(script, payload, cwd, hooksDir = PRETOOLUSE_HOOKS_DIR, eventDir?: string)`.
   When `eventDir` is provided, pass `env: { ...process.env, BLACKHOLE_HOOK_EVENT_DIR: eventDir }`
   to the `Bun.spawn` call; when omitted, build the `Bun.spawn` options object exactly as today
   (no `env` key added) — this is the mechanism that keeps all 65 existing call sites across both
   `hooks-validate-*.test.ts` files behaviorally unchanged with zero edits to those call sites.
   **AC**: `grep -c "runPreToolUseHook(" scripts/hooks-validate-bash.test.ts scripts/hooks-validate-file.test.ts`
   still returns the same call counts as today (44 within bash file across its describe blocks,
   23 in file-changes) with no call site needing a new argument to keep compiling/passing.

2. **`templates/hooks/pretooluse/utils/hook-event-log.js` — honor `BLACKHOLE_HOOK_EVENT_DIR` in
   `recordEvent()`.** At the top of `recordEvent(event)`, read
   `const override = process.env.BLACKHOLE_HOOK_EVENT_DIR;`. When `override` is a non-empty
   string, set `dir = override` directly and skip the `destRoot`/`mainCloneRoot` block entirely
   (still building the same `payload` object beforehand — `worktree: worktreeRoot(cwd)` may
   legitimately be `null` when there's no git context reachable, which is fine and already
   handled by `worktreeRoot`'s own try/catch). Otherwise, fall back to the exact existing
   `destRoot = mainCloneRoot(cwd); if (!destRoot) { console.error(...); return; } dir = path.join(destRoot, '.blackhole', 'hook-events');`
   logic, unchanged. The `mkdirSync`/`writeFileSync` try/catch stays a single shared block
   after `dir` is resolved, covering both branches identically.
   Add one short comment at this site (canonical home for the rationale, per Comment Discipline —
   no issue number, no incident archaeology) explaining that the override exists to make the sink
   explicit/inspectable rather than solely inferred from `cwd`'s git context.
   **AC**: reading the function, the override branch never calls `mainCloneRoot`/`git`, and the
   fallback branch is textually identical to the current implementation (verifiable by diff).

3. **`scripts/hooks-validate-bash.test.ts` — add the AC4 test.** Add a new test (co-located with
   the other durable-record tests near the top of the `describe('validate-bash-command.js', ...)`
   block) that:
   - Creates an isolated temp git repo via `withTempGitRepo`.
   - Creates a **separate** temp directory via `makeTempDir` (imported from `./lib/fs.ts`) as the
     override sink, wrapped in its own `try { ... } finally { fs.rmSync(sinkDir, { recursive: true, force: true }); }`
     (not `withTempDir` from `test-fixtures.ts` — that helper's `finally` fires before an async
     callback settles, per its own documented caveat, and would delete the sink before the
     subprocess writes to it).
   - Calls `runPreToolUseHook(SCRIPT, bashPayload('rm -rf /'), repo, PRETOOLUSE_HOOKS_DIR, sinkDir)`.
   - Asserts `result.exitCode === 2` (the block decision is unaffected by the sink change).
   - Asserts `readHookEvents(repo)` is `[]` — the cwd-resolvable location received nothing.
   - Asserts exactly one file exists directly under `sinkDir` (`fs.readdirSync(sinkDir)`), and
     that its parsed JSON matches `{ tier: 'block', pattern_id: 'rm-rf-root' }`.
   **AC**: this test fails if step 2 is reverted (override ignored → event lands under
   `repo/.blackhole/hook-events` instead of `sinkDir`, so `readHookEvents(repo)` would be
   non-empty and `sinkDir` would be empty) — i.e. it actually exercises the new branch, not just
   the pre-existing default path.

4. **Verify, scoped.** Per `resource-frugal-testing.md`, run only the touched test file narrowly
   (e.g. `bun test scripts/hooks-validate-bash.test.ts`) through `with-test-lock`, one process at
   a time, after checking the pre-flight memory/load gates — never the full `bun run verify` /
   full suite for this change. Confirm: the new test passes, and the pre-existing 44 tests in the
   same file still pass unmodified (regression baseline — proves the optional-parameter default
   truly preserves existing behavior).
   **AC**: `bun test scripts/hooks-validate-bash.test.ts` reports 45 passing test cases (44
   existing + 1 new), 0 failing.

## Acceptance Criteria (mapped to the issue's own 5, plus this plan's root-cause correction)

1. `bun run verify` on a clean tree adds zero files to `<mainClone>/.blackhole/hook-events/` —
   **already true** on the current codebase per the Root-Cause Verification above; this plan adds
   no behavior change that could regress it (Task 1's default-preserving parameter), and Task 4's
   scoped run is the implementer's confirmation step.
2. Real refusals are still recorded unchanged when invoked by the harness — guaranteed by Task 2's
   fallback branch being byte-identical to today's logic when `BLACKHOLE_HOOK_EVENT_DIR` is unset
   (the harness never sets it).
3. The redirection is explicit and inspectable via `BLACKHOLE_HOOK_EVENT_DIR`, read by
   `recordEvent` — delivered by Task 2; fail-closed behavior unchanged (documented in API/Schema
   Baseline above).
4. A test asserts the redirection holds — delivered by Task 3.
5. The 78 synthetic events are archived, not deleted — **already done** (turn 8; verified present
   at `.blackhole/archive/hook-events-turn8/`, 147 files, `.blackhole/hook-events/` currently
   empty). No action needed from this plan.

## Rulings Check (owner-ruling ledger)

`documentation/reference/product-principles.md` read (`rulings_revision: 4`). Three active
rulings (R-001 documentation floor, R-002 merge-mode-no-default, R-003 decision-gate executive
summaries) — none constrain a test-harness/observability fix with no `documentation/` surface, no
`merge_mode` interaction, and no owner-facing `AskQuestion` gate. No conflicts.

## Out of Scope (per the issue's own framing, unchanged)

- The heredoc false-positive class the probe scripts and test fixtures exercise (#506).
- Hook error-tier classification (#598).
- Guard fail-closed documentation (#551).
- Cleaning up the untracked, gitignored `.blackhole/probe517.py` / `probe517b.py` / `probe541.py`
  / `locks.py` scratch files — they are not committed source, do not affect `bun run verify`, and
  are outside this plan's declared Touch-Paths. Left as-is; noted here only because they were the
  evidence trail for the corrected root cause above.
