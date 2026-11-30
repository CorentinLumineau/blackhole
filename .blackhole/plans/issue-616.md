---
issue: #616
plan_base_commit: 651ba7e350f3eafe794bc5ae24bf23b5207e8e18
track: quick
task_type: bugfix
threat_screen_passed: true
ui_gate: null
---

# Plan - Issue #616

## Objective

Fix `clauseTailFrom` in the worktree-removal guard so trailing shell redirects (`2>&1`, `>/dev/null`, `2>/dev/null`, `&>file`) no longer truncate the clause at the bare `&` inside `2>&1`. A literal single-target `git worktree remove <path> …redirect` must resolve its path and be evaluated on unpushed-commit merits (allow / unverifiable / unpushed), not refused as `worktree-remove-unresolvable-path`. Genuine multi-clause or dynamic-target commands must remain fail-closed.

Root cause (issue body): `clauseTailFrom` uses `/[;&|\n]/` to find the clause boundary; the `&` in `2>&1` matches that class, truncating before the redirect completes and leaving `2>` as a spurious second positional argument.

## Touch-Paths

- `templates/hooks/pretooluse/utils/worktree-removal-guard.js`
- `scripts/hooks-validate-bash.test.ts`

Hooks under `templates/hooks/pretooluse/` are verbatim-copied into consumer dist trees by `copyHooksDir` (`scripts/lib/build/trees.ts` → `.claude/hooks/`, `plugins/blackhole/hooks/`, `plugins/blackhole-claude/hooks/`, `.agents/build/hooks/` per `scripts/lib/build/targets.ts`). After editing the template, run `bun run build` once (serial, MemAvailable ≥ 2000MB) so generated hook copies match — this is propagation, not a Touch-Paths widen.

## Documentation Impact

Stale companion docs — **out of scope for this issue** (spawn Touch-Paths + issue "Explicitly not this issue" do not include protocol prose):

- `src/references/blackhole-protocol.md` § Branch & Worktree Hygiene still documents "no trailing redirect" and the `2>&1` false-positive as current behaviour (#551). Built copies (`.cursor/rules/blackhole-protocol.mdc`, etc.) inherit that text until a separate doc-sync issue lands.

No documentation edits in this PR. File a follow-up `[Docs]` issue if the owner wants #551 protocol text updated in the same release window.

## Threat screen (STRIDE-lite, `route.security_review_required: true`)

| Question | Answer |
|---|---|
| Touches auth/authz? | No — PreToolUse bash-command parser only |
| Reads/writes user data? | No — reads git state in a worktree path already present in the command |
| Adds/modifies an endpoint? | No |

All three "no" → Quick track retained; `threat_screen_passed: true`.

## Task Breakdown

- [ ] **TDD baseline — MemAvailable gate**: Before any heavy command, confirm `MemAvailable ≥ 2000MB` (`grep MemAvailable /proc/meminfo`). Then run the existing worktree-removal suite only (serial):

  ```bash
  bun test scripts/hooks-validate-bash.test.ts --test-name-pattern 'worktree-removal'
  ```

  Quote pass count in completion evidence. All tests must be green before edits.

- [ ] **Flip #551 pinning test + add redirect coverage (red)**: In `scripts/hooks-validate-bash.test.ts`:

  1. **Replace** the test at ~L854 (`deny: … trailing 2>&1 … unresolvable — documented limitation`) with fixed-behaviour expectations:
     - Command: `git worktree remove ${target} 2>&1` against a nonexistent literal path in a temp repo.
     - Expect **deny** with `pattern_id: 'worktree-remove-unverifiable'` (path resolved, HEAD unresolvable) — **not** `worktree-remove-unresolvable-path`.
     - Drop the `/no trailing redirect/i` reason assertion; assert `/verify/i` instead.
     - Rename test title to reference #616 fixed behaviour.

  2. **Add** parametrized or sibling tests for the other AC1 redirect forms on a **fully pushed, clean** worktree (expect allow, exit 0, no hook events):
     - `` `git worktree remove ${worktree} >/dev/null` ``
     - `` `git worktree remove ${worktree} 2>/dev/null` ``
     - `` `git worktree remove ${worktree} &>${path.join(repo, 'wt.log')}` `` (literal file path, no globs)

  3. **Add** one negative control: `` `git worktree remove ${a} && git worktree remove ${b} 2>&1` `` still denies (chained multi-invocation — existing BLOCK 2 pattern must not regress).

  Run the same filtered test command; new/updated tests must **fail** on current `clauseTailFrom` before implementation.

- [ ] **Fix `clauseTailFrom` (green)**: In `templates/hooks/pretooluse/utils/worktree-removal-guard.js`:

  1. Replace the naive `/[;&|\n]/` slice in `clauseTailFrom` with a character scan that treats `&` as a clause separator **only** when it is not part of a shell redirect:
     - Skip `&` when immediately preceded by `>` (covers `2>&1`, `>&`, `>>&`).
     - Skip `&` when immediately followed by `>` (covers `&>file`, `&>>file`).
     - Treat `&&` as a separator at the first `&` (unchanged fail-closed for chained removals).
     - Treat bare `&` (background) as a separator when not in either redirect form above.
     - Keep `;`, `|`, and `\n` as unconditional separators.

  2. Update the `worktree-remove-unresolvable-path` remedy string (~L241–245): remove the "no trailing redirect — a bare & inside 2>&1…" guidance; redirects are now allowed on standalone literal-path removals.

  3. Do **not** export new helpers unless needed for testability — keep the fix localized to `clauseTailFrom` (+ message tweak). No changes to `parseWorktreeRemoveArgs`, `checkUnpushedCommits`, or multi-invocation walk logic.

  Re-run filtered tests → green.

- [ ] **Regression guard — existing suites unchanged**: Re-run the full worktree-removal describe blocks (both `#532` describes, ~L739 and ~L897) unfiltered within the file. Confirm:
  - Variable path → still `worktree-remove-unresolvable-path`
  - `remove A && remove B` with mixed safety → still denies
  - Global-option and multi-invocation BLOCK tests → unchanged outcomes

- [ ] **Build + verify (serial)**: MemAvailable ≥ 2000MB, then:

  ```bash
  bun run build
  bun test scripts/hooks-validate-bash.test.ts
  ```

  Quote final pass count. If CI verify is run locally, use serial execution only (campaign resource policy).

## Acceptance mapping (issue AC → plan tasks)

| AC | Covered by |
|---|---|
| AC1 — trailing redirects resolve and evaluate on merits | Redirect allow tests (clean worktree) + flipped 2>&1 unverifiable test |
| AC2 — genuine multi-clause / dynamic still refuse | Existing variable-path + chained `&&` tests + new negative control |
| AC3 — #551 pinning test documents fixed behaviour | Flip test at ~L854 |
| AC4 — fail-closed default preserved | No relaxation of `parseWorktreeRemoveArgs` / literal-path / multi-positional rules; separator scan only narrows false positives |

## Sprint Contract

1. Baseline worktree-removal tests green before edits.
2. Pinning test and new redirect tests fail pre-fix, pass post-fix.
3. `git worktree remove <literal> 2>&1` yields `worktree-remove-unverifiable` (not unresolvable-path) when HEAD cannot be resolved.
4. `git worktree remove <literal> {redirect}` on a clean pushed worktree allows silently for `2>&1`, `>/dev/null`, `2>/dev/null`, `&>file`.
5. Chained `remove A && remove B` and `$VAR` paths still deny fail-closed.
6. `bun run build` run; full `hooks-validate-bash.test.ts` green.
