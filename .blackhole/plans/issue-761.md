---
issue: #761
plan_base_commit: 89541dc7
track: quick
task_type: bugfix
threat_screen_passed: true
ui_gate: null
---

# Plan - Issue #761

## Objective

**Root cause (V-FIX-01)**: `checkUnpushedCommits` in
`templates/hooks/pretooluse/utils/worktree-removal-guard.js:219-252` asks *"does this branch have
commits its upstream lacks?"* — a question with no answer when there is no branch at all.
`git rev-parse --abbrev-ref HEAD` returns the literal string `HEAD` on a detached checkout
(line 222), and the function immediately gives up (`:226-228`, `status: 'unknown'`) rather than
asking the question it actually needs answered: *"is this worktree's HEAD reachable from some ref
that survives the worktree's deletion?"* — a question that has nothing to do with branch names and
is answerable for a detached HEAD by construction. Because `phase-review.md`'s audit worktree is
*always* detached (`git worktree add --no-track origin/<branch>` is rejected outright by git, so
`--detach` is the only way to check out a PR head), this is not an edge case — it is the routine
shape of every review worktree, and the guard fails closed on all of them. The symptom fix (catch
the detached case and refuse more quietly) would leave the routine case broken; the root-cause fix
is to give the detached path an actual verification method instead of an immediate refusal.

A second, coupled defect: the generic `'unknown'`-status refusal message (`:283-296`) tells the
caller to "fetch its head into the tracking ref this check falls back to... under a local name
that doesn't match its own remote branch name" — remedy language that presupposes a named branch.
A detached HEAD has no local name to mismatch; a worker that hits this message on a detached
worktree is being told to fix a problem it doesn't have. This was observed directly this turn: an
agent read the message, tried the named-branch remedy, and still could not proceed — it worked
only after checking out onto a free branch name purely to give `@{u}` something to resolve, which
is not a generally available escape (the branch name has to be free).

**Fix — both legs, not one (see Design Decisions below)**:
1. Add a reachability rung to the ladder: when HEAD is detached, resolve HEAD's SHA and check
   `git for-each-ref --contains <sha> refs/remotes/` — non-empty output means the commit is
   already known to this repo as pushed somewhere, so it is safe to allow. Empty output means
   fail-closed exactly as today.
2. Give the detached-and-unreachable refusal its own message and `pattern_id`
   (`worktree-remove-detached-unreachable`), whose remedy talks about fetching the commit into a
   remote-tracking ref (no branch name required) instead of the named-branch mismatch scenario.

## Design Decisions

**1. Widen the ladder, or fix the message, or both?** — **Both.** Message-only would make the
false refusal on every ordinary review worktree (the common case — HEAD reachable from a pushed
PR-head ref) politer but still wrong; it does not stop the guard from blocking removals it should
allow. Ladder-only would leave the one case this issue's own report reproduced — a worker reading
the refusal and trying a remedy that cannot apply to a detached HEAD — unfixed, and the observed
consequence (a worker inventing its own branch-attachment workaround) is a message problem as much
as a logic problem. Both changes are small, independent, and required.

**2. Fail-closed must survive.** A detached HEAD at a commit reachable from **no** remote-tracking
ref must still refuse — the exact "branch never pushed anywhere" case the guard exists to catch,
just reached via a different path (no branch name at all, instead of a named branch with no
upstream). Proven by Task 2's test below: a detached worktree with a local-only, never-pushed
commit is denied with the new `pattern_id`, and the refusal reason names the commit as unreachable
— not silently allowed, and not describing a remedy that doesn't apply to it.

**3. `refs/remotes/` only, not `refs/remotes/` + `refs/heads/`.** The issue's own suggested fix
greps both. This plan deliberately narrows to `refs/remotes/` alone, for consistency with the
*existing* named-branch ladder immediately above it in the same function: `checkUnpushedCommits`'s
happy path already only ever treats a remote-tracking ref (`@{u}` or `refs/remotes/origin/<branch>`)
as proof of "pushed" — it does not, and never has, treated "some other local branch also points
here" as sufficient safety for a *named* branch. If the detached path accepted `refs/heads/`
containment as sufficient, a detached worktree would be *more* permissive than a named-branch
worktree in the exact same repo state (HEAD only reachable from another local branch, never
pushed) — an inconsistency in the guard's own safety bar, not a generalization of it. `refs/remotes/`
alone keeps both paths asking the identical question: "is this commit known-pushed?"

**4. Separate PR from #774, not merged.** #774 (priority 64, not yet dispatched) fixes a different
defect in the same file — `isCommandWordStart`/`findGitWordIndices`/`GIT_WORD_RE` fail to
recognize a path-qualified `git` invocation (`/usr/bin/git worktree remove ...`), so the guard
never fires at all for those commands. That is a **command-matching** gap (does the guard see the
invocation?); this issue is a **verification-logic** gap (once seen, can the guard decide?) inside
`checkUnpushedCommits`/`evaluateOneInvocation`. The two fixes touch disjoint functions with no
call-graph overlap, and this campaign's own issue-per-PR discipline (`blackhole-protocol.md`,
already applied to the #737/#757 verdict-computation pair) favors independent, independently
revertable PRs over a merged one whose blast radius conflates two unrelated defects. Recommend
**separate**. The only real interaction is line-adjacency in `scripts/hooks-validate-bash.test.ts`
(both PRs append new `describe`/`test` blocks near the existing worktree-removal-guard suite) —
sequencing #761 first (as already planned) and letting #774's implementer rebase and append after
this PR's tests land avoids the conflict without merging the changes themselves. #774 must not
touch `checkUnpushedCommits`, `checkDetachedReachability`, or `evaluateOneInvocation` — this
plan's Touch-Paths own that region.

## Touch-Paths
- `templates/hooks/pretooluse/utils/worktree-removal-guard.js` — the canonical source; the
  regenerated copies (`.claude/hooks/utils/worktree-removal-guard.js`,
  `.agents/build/hooks/utils/worktree-removal-guard.js`,
  `plugins/blackhole/hooks/utils/worktree-removal-guard.js`,
  `plugins/blackhole-claude/hooks/utils/worktree-removal-guard.js`) are produced by `bun run
  build` (`scripts/build.ts`) and must never be hand-edited — the Verify Integrity task runs the
  build and diffs the result to confirm parity.
- `scripts/hooks-validate-bash.test.ts` — new tests only, appended to the existing
  `describe('validate-bash-command.js — worktree-removal guard (#532)', ...)` block; no existing
  test in that block is modified (every current pattern_id and message stays reachable exactly as
  today for the named-branch path).

The router-supplied touch-path `hooks/worktree-removal-guard.js` (queue.json) is an abbreviated
form of the canonical source path above — same file, corrected here to the real path
(`templates/hooks/pretooluse/utils/worktree-removal-guard.js`) so the implementer edits the
source, not a generated copy (`V-INT-01`).

No `docs_governance` companion-doc impact: `route.docs_impact` is `false`, and this is an internal
hook-logic bugfix with no public-facing documentation describing the guard's message text.

## Threat Escalation Check (route.security_review_required: true)

Per `planner.md`'s Quick Track STRIDE-lite screen, run before finalizing this track:

1. Does this change touch auth/authz? **No** — this is a local, unauthenticated git-safety check
   run by a PreToolUse hook against the developer's own working tree; no identity or permission
   boundary is involved.
2. Does it read or write user data? **No** — it reads git ref metadata (`rev-parse`,
   `for-each-ref`) in a local repository; no application or user data is touched.
3. Does it add or modify an endpoint? **No** — there is no network-facing endpoint anywhere in
   this file; it is a synchronous, local `execFileSync` wrapper.

All three "no" — Quick Track stands, `threat_screen_passed: true` stamped above (`V-THREAT-01`).
`route.security_review_required: true` was very likely raised by this issue's own security-shaped
vocabulary ("silent data loss", "guard", "bypass") rather than an actual auth/data/endpoint
surface — the screen exists precisely to catch that over-trigger without silently skipping the
check.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test scripts/hooks-validate-bash.test.ts` on
  `plan_base_commit` to confirm the existing worktree-removal-guard suite passes before any edit.
  — **AC**: command output quoted showing every existing test in
  `describe('validate-bash-command.js — worktree-removal guard (#532)', ...)` passing, 0 failing.

- [ ] **Write Failing Tests (V-TEST-01/02)**: Add two tests to the existing
  `describe('validate-bash-command.js — worktree-removal guard (#532)', ...)` block in
  `scripts/hooks-validate-bash.test.ts`, both built directly on `withTempGitRepo` (already
  imported) plus manual `runGit`/`spawnSync` calls (the file's own established pattern — see the
  chained-command tests around line 1050 for the style to mirror), so no change to
  `scripts/lib/test-fixtures.ts` is needed:

  1. `'allow: a detached HEAD reachable from a remote-tracking ref is removed silently — the
     review-worktree case (#761)'` — build a bare `origin` remote on a fresh `mainRepo`; create a
     commit on a throwaway local branch, push it to `origin` as `refs/heads/pr-9`, delete the
     local throwaway branch, then `git fetch origin refs/heads/pr-9:refs/remotes/origin/pr-9` so
     the commit is reachable **only** via the remote-tracking ref, never a local branch (this is
     what makes the test prove the `refs/remotes/`-only design decision, not just "is reachable
     from anything"). Create a worktree with `git worktree add --detach <path> <that-sha>`
     (mirroring `phase-review.md`'s real construction). Run the hook against
     `git worktree remove <path>` and assert `exitCode === 0`, empty stdout, and
     `readHookEvents(mainRepo)` is `[]` (the existing "allow" test shape used throughout this
     file). Clean up the worktree and bare remote dir in a `finally`.
  2. `'deny: a genuinely unreachable detached HEAD is refused, with a detached-specific remedy'` —
     a fresh `mainRepo`, no remote at all; `git worktree add --detach <path> HEAD`, then one local
     commit inside the worktree that is never pushed anywhere. Run the hook and assert
     `exitCode === 2`, `permissionDecision === 'deny'`,
     `permissionReason` matches `/detached/i` and `/reachable/i`, and — the regression this test
     exists to catch — `permissionReason` does **not** match
     `/doesn't match its own remote branch name/i` (the named-branch-only remedy text that must
     not appear here). Assert the durable event's `pattern_id` is
     `'worktree-remove-detached-unreachable'` (a new, distinct value from the existing
     `'worktree-remove-unverifiable'`).

  — **AC**: `bun test scripts/hooks-validate-bash.test.ts` run again; both new tests present and
  **failing** — test 1 fails because today's code returns `'unknown'` for every detached HEAD
  unconditionally (never reaches a reachability check), test 2 fails because today's message
  contains exactly the branch-name-mismatch remedy text it must not contain. Quote both failures.

- [ ] **Implement Minimal Fix**: In
  `templates/hooks/pretooluse/utils/worktree-removal-guard.js`:
  1. Add a new function `checkDetachedReachability(worktreePath)` next to `checkUnpushedCommits`:
     resolve `git -C <worktreePath> rev-parse HEAD` (catch → `status: 'unknown'`, generic detail,
     same shape as the existing HEAD-resolution catch at `:223-224`); then run
     `git -C <worktreePath> for-each-ref --contains <sha> --format=%(refname) refs/remotes/`
     (catch → `status: 'unknown', detached: true`, detail naming the failure). Non-empty output →
     `{ status: 'clean' }`. Empty output → `{ status: 'unknown', detached: true, detail: ... }`.
     Add a docstring recording the `refs/remotes/`-only scope decision (Design Decision 3 above) —
     this is the one place that reasoning needs to live in source, since a future editor adding
     `refs/heads/` back in would silently reintroduce the named/detached asymmetry.
  2. In `checkUnpushedCommits`, replace the immediate `return { status: 'unknown', detail:
     \`${worktreePath} is in detached HEAD state\` }` at `:226-228` with
     `return checkDetachedReachability(worktreePath);` — the named-branch logic below it (`:230-252`)
     is untouched.
  3. In `evaluateOneInvocation`'s `result.status === 'unknown'` branch (`:283-296`), branch on
     `result.detached`: when true, return `pattern_id: 'worktree-remove-detached-unreachable'`
     with a message stating the SHA is detached and not reachable from any known remote-tracking
     ref, and a remedy that fetches a ref containing the commit (e.g. a PR head) — no branch-name
     wording. When false (the existing named-branch/bad-path cases), keep the current
     `'worktree-remove-unverifiable'` pattern_id and message verbatim — this is the one branch
     that must not change, since regression tests for it already exist and must keep passing
     unmodified.
  4. Export `checkDetachedReachability` alongside the existing `checkUnpushedCommits` in
     `module.exports` (`:322-330`) — matches the file's existing convention of exporting every
     testable unit, even though this plan's own tests exercise it only through the subprocess
     hook path (behavioral parity with `checkUnpushedCommits`'s own export).
  — **AC**: both new tests from the previous task now pass; no existing test's assertions change.

- [ ] **Regenerate Distribution Copies**: Run `bun run build` (per `CLAUDE.md`/`scripts/build.ts`)
  so `.claude/hooks/utils/worktree-removal-guard.js`,
  `.agents/build/hooks/utils/worktree-removal-guard.js`,
  `plugins/blackhole/hooks/utils/worktree-removal-guard.js`, and
  `plugins/blackhole-claude/hooks/utils/worktree-removal-guard.js` match the edited source.
  — **AC**: `git diff --stat` shows each of the four generated copies changed identically to the
  source edit; `bun run verify`'s dist-parity check (if present) passes.

- [ ] **Verify Integrity**: Run `bun test scripts/hooks-validate-bash.test.ts` (scoped — per the
  resource-frugal testing policy, do not run the full repo suite from this plan; the implementer's
  own gates own the broader verification pass) and confirm every test in the
  worktree-removal-guard describe block passes, including the two new tests and all pre-existing
  ones (named-branch never-pushed, named-branch advanced-past-push, `--force`, clean/pushed allow,
  unresolvable path, `2>&1`/`>/dev/null` redirect variants, global-option variants, chained-command
  variants).
  — **AC**: `bun test scripts/hooks-validate-bash.test.ts` output quoted showing the full file's
  pass count with 0 failing.

## Sprint Contract
- TDD Baseline Verification — AC: existing worktree-removal-guard suite passes pre-change.
- Write Failing Tests — AC: both new tests present and failing, for the documented reasons, before
  the fix lands.
- Implement Minimal Fix — AC: both new tests pass; no existing test's assertions change; the
  named-branch `'worktree-remove-unverifiable'` path is untouched.
- Regenerate Distribution Copies — AC: all 4 generated copies match the source edit.
- Verify Integrity — AC: full `scripts/hooks-validate-bash.test.ts` run, 0 failing.

Every task above carries a machine-verifiable AC; no task is judged by prose alone.

## Execution Strategy & Stop Conditions
- If either new test **passes without modification** at `plan_base_commit` (the bug does not
  reproduce as described) — halt implementation, do not touch
  `worktree-removal-guard.js`, and report back with the exact `checkUnpushedCommits` behavior
  observed at that line range, quoted from the live file.
- If the fix causes any existing test in the worktree-removal-guard describe block to fail —
  abort and re-inspect before proceeding: every existing test exercises the **named-branch** path
  (`branch` resolves to something other than `HEAD`), which this fix does not modify; a failure
  there means the detached-branch early-return was changed in a way that also altered the
  named-branch branch, which is out of scope and must be reverted, not worked around.
- Touch-Paths are exactly the two files listed above (plus their build-generated copies via `bun
  run build`, never hand-edited) — no edit to `isCommandWordStart`, `findGitWordIndices`,
  `GIT_WORD_RE`, or `skipGitGlobalOptions` under any circumstance; those are #774's declared scope
  (Design Decision 4). If the implementer finds a reason to touch any of them, stop and escalate
  rather than widening scope (`V-SCOPE-02`).
- If `bun run build` reports no change to any generated copy after the source edit, stop and
  verify the build target list (`scripts/lib/build/targets.ts`) still includes all four
  distribution trees before concluding the build is simply idempotent-safe — a silent build-step
  no-op on a real source change would mean the shipped hook still runs the old logic.

## Hot-File Warning
None. This plan's touch-paths do not include `scripts/lib/build/facts.ts` or
`src/references/blackhole-vcodes.md` (or its consumer-repo copy `.claude/rules/blackhole-vcodes.md`)
— no wave-lock sequencing is needed for this issue. Note for the orchestrator's sequencing only
(not a wave-lock): `scripts/hooks-validate-bash.test.ts` is also #774's declared touch-path
(currently undispatched) — sequence #761 to merge first, per Design Decision 4 above.

## Quality Gate Results
This is a Quick Track plan; `ac_mapping`/`critical_files_exist`/`mitigation_concrete` are
Standard-track checks gated on section presence, not track name (Step 8, "Section-presence
gating, not track-gating"). This plan emits `## Task Breakdown` and `## Execution Strategy & Stop
Conditions`, so both activate automatically; `## Critical Files` is not emitted (no pre-existing
sensitive touchpoint beyond the Touch-Paths file itself, which is already the subject of this
change, not a side-touchpoint), so `critical_files_exist` stays inert.

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS — no schema/API/database change |
| `ac_mapping` | PASS — every `## Task Breakdown` item carries a measurable `— **AC**:` |
| `critical_files_exist` | N/A — `## Critical Files` not emitted |
| `mitigation_concrete` | PASS — every `## Execution Strategy & Stop Conditions` bullet pairs a
concrete trigger with a concrete abort/halt/escalate action; no bare "monitor"/"be careful"/"watch"
language |
