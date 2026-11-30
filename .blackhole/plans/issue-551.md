---
issue: 551
track: quick
task_type: null
plan_base_commit: 2a11d6cd933b102743c05964553040e7d3cb0570
---

# Plan: Issue #551 — Worktree-guard's fail-closed condition is undocumented

## Objective

Make the worktree-removal guard's (#532) two fail-closed conditions learnable *before* an agent
is denied, instead of only by being denied: (1) document the literal-absolute-path/
standalone-command requirement at every site that prescribes `git worktree remove`, (2) make
both denial messages name the remedy, not just the pattern id, (3) record a decision on whether
`rm -rf <worktree>` needs the same treatment. **No change touches the guard's decision logic** —
every one of the 11 recorded denials this turn was correct, and this plan keeps it that way.

**Size-label finding**: filed `size:xs`. Evidence gathered for this plan (11 hook-event
denials across two archived batches, 3 agent roles — orchestrator, `planner-578`, a PR-608
reviewer worktree) shows this is a cross-cutting protocol-documentation gap, not a single-file
tweak. The actual change stays small (5 files, mechanical), so `track: quick` is still correct,
but recommend the orchestrator relabel the issue `size:s` for backlog visibility — the `xs` label
undersells how many sites and roles this touched.

## Findings (verified against the guard's source and real hook-event evidence, not assumed)

Read `templates/hooks/pretooluse/utils/worktree-removal-guard.js` in full and reproduced both
fail-closed conditions directly against `evaluateWorktreeRemoval`/`checkUnpushedCommits`
(sandboxed, no live hook denial hit — see Out of Scope for how the local sandboxing itself
dodged two *other* guard denials while investigating this one). Also pulled the 32 real
`worktree-remove-*` hook-event records from `.blackhole/archive/hook-events-turn8{,-wave5}/` —
the truncated `detail` field in the ledger's own `F-00149` entry (300-char cap, `hook-event-log.js`
`MAX_DETAIL_CHARS`) doesn't show the actual denied command, so the archived per-event JSON files
were the only way to get the real text.

**1. `worktree-remove-unresolvable-path` — the dominant real-world trigger is `2>&1`, not command
chaining.** The issue's own text and the brief describe this as "compound command… multiple
arguments in the call." Checked against the actual 11 recorded instances: most carry a trailing
`2>&1` (or `--force … 2>&1`) directly after an otherwise-perfectly-literal single-path target.
Root cause: `clauseTailFrom` finds the *first* `[;&|\n]` character after the `git` word to bound
the clause it tokenizes — and the bare `&` inside `2>&1` matches that same character class. The
clause gets truncated mid-redirect, leaving a stray `2>` token that `parseWorktreeRemoveArgs`
counts as a second positional argument, and 2 positional arguments is exactly the
`!pathArg`-equivalent "cannot resolve" case. Reproduced directly:

```
git worktree remove --force /tmp/some/wt-1        → worktree-remove-unverifiable (path resolves; ENOENT since it doesn't exist in the sandbox)
git worktree remove --force /tmp/some/wt-1 2>&1    → worktree-remove-unresolvable-path (same path, only the trailing redirect differs)
```

This is a real parser imprecision (it over-refuses a manifestly literal single-target removal),
but fixing the tokenizer is a logic change to a safety-relevant hook — squarely outside this
issue's documentation/message-quality scope. **Recommend a follow-up issue** to stop
`clauseTailFrom` from treating a bare `&` inside an `N>&M` fd-duplication as a clause separator.
Filing it is the orchestrator's call, not this plan's (scope boundary: plan only). Meanwhile, the
denial message and the docs below tell agents the accurate, verified workaround: don't append a
trailing redirect to the removal call at all.

**2. `worktree-remove-unverifiable` — the PR-head-ref fetch remedy is mechanically confirmed.**
Reproduced the exact shape from hook events `2026-08-11T14-02-40`/`...44`/`...48` (a reviewer
worktree checked out a PR under a local branch name — e.g. `pr-608-review` — that doesn't match
the PR's own remote branch name, so `refs/remotes/origin/<local-name>` never existed): built a
disposable bare-origin sandbox reproducing that exact shape, ran `checkUnpushedCommits` directly
— `status: "unknown"` (`refs/remotes/origin/pr-608-review does not exist`). Then ran
`git fetch origin <remote-branch>:refs/remotes/origin/pr-608-review` (the mechanical equivalent
of `git fetch origin refs/pull/<PR>/head:refs/remotes/origin/<branch>` for a real GitHub PR) and
re-ran the same check — `status: "clean"`. The fix is real and non-destructive, confirmed by
direct function call, not by trusting the brief.

**3. Durable-record truncation is a pre-existing, orthogonal concern — not touched.**
`hook-event-log.js`'s `redact()` (shared by `reason` and `detail`) truncates at 300 chars
(`MAX_DETAIL_CHARS`). This only affects the **archived** JSON record used later by orchestrator
Triage — the **live** `permissionDecisionReason` an agent actually reads at denial time is built
from the untruncated `event.reason` in `denyAndRecord`, so the longer remedy text below reaches
the agent in the moment uncut. The archive may truncate a long reason; that's a shared,
pre-existing constant affecting every hook event, not specific to this guard, and out of scope.

## Touch-Paths

Declared here as the authoritative list — supersedes `queue.json`'s filing-time estimate, which
omits `blackhole-state.md` (the issue's own Remedy step 1 names it explicitly) and uses an
overbroad `templates/hooks/pretooluse/**` glob (only one file under that tree needs a change).

- `templates/hooks/pretooluse/utils/worktree-removal-guard.js` (source) — plus all generated dist
  trees per `scripts/lib/build/targets.ts` (present today at `.claude/hooks/utils/`,
  `.agents/build/hooks/utils/`, `plugins/blackhole/hooks/utils/`,
  `plugins/blackhole-claude/hooks/utils/`; regenerated by `bun run build`, never hand-edited)
- `scripts/hooks-validate-bash.test.ts` — extend 2 existing tests, add 1 new test
- `src/references/blackhole-protocol.md` — plus all generated dist trees per
  `scripts/lib/build/targets.ts` (present today at `.claude/rules/`, `references/` (repo-root
  bare copy), `skills/blackhole/references/`, `.claude/skills/blackhole/references/`,
  `.cursor/skills/blackhole/references/`, `codex-skills/blackhole/references/`,
  `.agents/build/rules/`, `.agents/build/skills/blackhole/references/`,
  `plugins/blackhole/rules/`, `plugins/blackhole/skills/blackhole/references/`,
  `plugins/blackhole-claude/rules/`, `plugins/blackhole-claude/skills/blackhole/references/`)
- `src/references/recovery-protocol.md` — same dist-tree convention as above. **Contention with
  #612**: also touched by #612 (§10.2 accuracy fix, filed this turn). Disjoint sections — this
  plan touches §4 and §6(c); #612 touches §10.2, an unrelated section about dropped-worker-return
  recovery. Low line-overlap risk, but both PRs touch the same file — **serialize the merges**
  (whichever lands second rebases past the first) rather than dispatching both worktrees in the
  same wave.
- `src/references/blackhole-state.md` — same dist-tree convention as above

**Not touched**: `documentation/reference/product-principles.md` (read-only, see Rulings Check),
`src/references/hook-schemas.md` (grepped — does not document these two pattern ids' reason
strings, nothing to update), `src/references/blackhole-vcodes.md` (issue explicitly says no new
V-code — `V-HOOK-01` already covers this; unchanged).

## Documentation Impact

`docs_governance.enabled: true` in `.blackhole/config.json`, so this section is required.

**None** — every Touch-Path is a protocol-rule source file (`src/references/*.md`, compiled to
`.claude/rules/*.md` and sibling dist trees) or a hook-message source file; none live under
`documentation/`. `grep -rl "worktree-removal-guard\|worktree-remove-unresolvable\|worktree-remove-unverifiable\|#532\|F-00117" documentation/`
returns no matches — no `documentation/` file describes this guard today, so nothing there goes
stale.

## API / Schema Baseline

None. No config keys, env vars, or public interfaces added or changed — only prose in 3 protocol
docs and two string literals (the `reason` fields) in one hook module, plus their test coverage.

## Task Steps

1. **`worktree-removal-guard.js` — add the remedy to both denial reasons.** Edit only the `reason`
   string literals inside `evaluateOneInvocation` (currently lines 240-241 for
   `worktree-remove-unresolvable-path`, line 261 for `worktree-remove-unverifiable`). Do not touch
   any `if`/return branch predicate, `parseWorktreeRemoveArgs`, `isLiteralPathArg`, or
   `checkUnpushedCommits` — the fail-closed decision logic must be byte-identical before and after.

   New `worktree-remove-unresolvable-path` reason (replaces the existing string at lines 240-241):
   ```
   'git worktree remove target could not be resolved statically (missing, dynamic, or multiple ' +
     'arguments) — cannot verify unpushed commits before removal. Remedy: re-run as a standalone ' +
     'command with exactly one literal absolute path (no shell variable, no glob, no chained ' +
     '&&/; call) and no trailing redirect — a bare & inside 2>&1 or similar is parsed as a second ' +
     'argument.'
   ```

   New `worktree-remove-unverifiable` reason (replaces the template literal at line 261):
   ```
   `Could not verify ${resolvedPath} has no unpushed commits (${result.detail}) — refusing rather ` +
     `than risk silent data loss. Remedy: if this is a pushed PR branch this worktree checked out ` +
     `under a local name that doesn't match its own remote branch name, fetch its head into the ` +
     `tracking ref this check falls back to, then retry: git fetch origin refs/pull/<PR>/head:` +
     `refs/remotes/origin/<branch> (GitHub retains PR head refs permanently, so this gives a true ` +
     `answer instead of bypassing the check). A branch that was genuinely never pushed anywhere ` +
     `has no non-destructive fix — push it first.`
   ```
   (Exact line-wrapping/quoting is the implementer's call — keep it valid JS and keep the existing
   `${resolvedPath}`/`${result.detail}` interpolations; the content above is what must be present,
   not a literal diff to paste unmodified.)
   **AC**: `git diff` for this file shows only the two `reason` value(s) changed inside
   `evaluateOneInvocation` (plus, optionally, a short comment at that site per Comment Discipline —
   canonical home for "why the remedy text exists," no issue-number archaeology in the code
   comment itself) — no other line in the file differs.

2. **`scripts/hooks-validate-bash.test.ts` — extend the two existing denial tests to assert the
   remedy text is present.**
   - Extend `deny: a branch that was never pushed at all is refused (unverifiable, not silently
     allowed)` (currently ~line 740): after the existing `expect(permissionReason(result.stdout)).toMatch(/verify/i);`,
     add `expect(permissionReason(result.stdout)).toMatch(/refs\/pull/i);`.
   - Extend `deny: an unresolvable (variable) path argument cannot be verified, so it is refused`
     (currently ~line 831): add `expect(permissionReason(result.stdout)).toMatch(/literal absolute path/i);`.
   **AC**: both extended tests fail if Task 1's remedy text is reverted or reworded away from
   these substrings (proves the assertions actually exercise the new text, not just pre-existing
   behavior).

3. **Same file — pin the `2>&1` false positive as a documented, tested limitation** (Finding 1
   above). Add one new test in the same `describe('validate-bash-command.js — worktree-removal
   guard (#532)', ...)` block, near the existing unresolvable-path test:
   ```js
   test('deny: a literal path followed by a trailing 2>&1 redirect is denied as unresolvable — documented limitation, remedy in the message', async () => {
     await withTempGitRepo('blackhole-hook-wt-', async (repo) => {
       const target = path.join(repo, 'nonexistent-target');
       const result = await runPreToolUseHook(
         SCRIPT,
         bashPayload(`git worktree remove ${target} 2>&1`),
         repo,
       );

       expect(result.exitCode).toBe(2);
       expect(permissionDecision(result.stdout)).toBe('deny');
       expect(permissionReason(result.stdout)).toMatch(/no trailing redirect/i);

       const events = readHookEvents(repo);
       expect(events).toHaveLength(1);
       expect(events[0]).toMatchObject({
         decision: 'deny',
         tier: 'block',
         pattern_id: 'worktree-remove-unresolvable-path',
       });
     });
   });
   ```
   **AC**: this test passes on the current (pre-fix) tokenizer — it pins today's documented
   behavior, it does not require the follow-up tokenizer fix to land. If a future fix (the
   recommended follow-up issue) changes this behavior, this test is the one that must be
   consciously updated, not silently broken.

4. **`src/references/blackhole-protocol.md` § Branch & Worktree Hygiene — add the static-resolvability
   requirement and the `rm -rf` decision.** Insert two new bullets immediately after the existing
   "Removal safety refusal" bullet (line 84), before the `## Merge & Linkage Gate` heading:
   - A "Static resolvability requirement" bullet stating: issue `git worktree remove
     <literal-absolute-path>` (`--force` if needed) as its own standalone command — one positional
     argument, no shell variable, no glob, no chained `&&`/`;` call, no trailing redirect (the
     `2>&1` parsing artifact from Finding 1); and, for `worktree-remove-unverifiable` on a pushed
     PR branch, fetch its head into the tracking ref first — `git fetch origin
     refs/pull/<PR>/head:refs/remotes/origin/<branch>` (Finding 2) — with no non-destructive fix
     for a branch that was genuinely never pushed.
   - An "`rm -rf` on a worktree directory — decision recorded" bullet: not guarded by this issue.
     Telling a worktree directory apart from any other path needs the same dynamic `git worktree
     list` resolution `checkUnpushedCommits` already performs — a static `bash-patterns.json`
     regex can't do it. Extending the guard to intercept `rm -rf <worktree>` the same way is real,
     scoped work (still `V-HOOK-01`, no new V-code per the issue) — deferred to a follow-up issue.
   **AC**: both bullets present; `grep -c "worktree-remove" src/references/blackhole-protocol.md`
   increases from the current count (confirms new content landed, not just a rename).

5. **`src/references/recovery-protocol.md` — extend §6(c), point §4 at it.**
   - In §6(c), insert one short paragraph after the existing hook-mechanization paragraph (after
     line 132, before "Check first:") pointing to `blackhole-protocol.md` § Branch & Worktree
     Hygiene for the full static-resolvability requirement and the unverifiable-branch remedy —
     one clause, not a restatement (Comment Discipline: canonical explanation lives in
     `blackhole-protocol.md`, this file references it plus states only "the example below already
     satisfies it").
   - In the §4 table's "Abort" row (line 59), append a short parenthetical after `` `git worktree
     remove --force` `` pointing to §6(c) for the exact standalone/literal-path form.
   **AC**: §6(c)'s new paragraph contains the string `blackhole-protocol.md`; §4's Abort row
   contains `§6(c)`.

6. **`src/references/blackhole-state.md` § Worktree & Branch obligations — close the loop.**
   Extend the existing "Before removing a worktree…" bullet (lines 251-254) to add, after "check
   `git -C <worktree> log @{u}..HEAD` is empty", the clause "then issue the removal itself as a
   standalone command with a literal absolute path (no variable, no chained call, no trailing
   redirect)" — before the existing "Full guard, rationale, and procedure: …" cross-reference
   sentence, which stays as the pointer to the canonical explanation.
   **AC**: the bullet contains the phrase "literal absolute path".

7. **Build + verify.** Run `bun run build` to regenerate the 4 hook dist copies and the ~12
   protocol-doc dist copies. Confirm sync: `diff templates/hooks/pretooluse/utils/worktree-removal-guard.js .claude/hooks/utils/worktree-removal-guard.js`
   (and spot-check one more dist tree) returns no diff; same spot-check for one `blackhole-protocol.md`
   dist copy. Run `bun run verify` (static checks, not the test suite — safe to run in full per
   `resource-frugal-testing.md`, it globs `scripts/checks/*.check.ts` rather than spawning
   processes). Then, per `resource-frugal-testing.md` (never the full suite for this change), a
   **scoped** run: `bun test scripts/hooks-validate-bash.test.ts` through `with-test-lock` after
   checking the pre-flight memory/load gates.
   **AC**: `bun run verify` reports 0 failures; `bun test scripts/hooks-validate-bash.test.ts`
   reports all pre-existing tests plus the 3 changed/added ones passing (2 extended + 1 new), 0
   failing; the two `diff` spot-checks are empty.

## Acceptance Criteria (mapped to the issue's own 4, plus this plan's verification)

1. "Every site prescribing `git worktree remove` states the literal-absolute-path requirement" —
   delivered by Tasks 4-6 (`blackhole-protocol.md`, `recovery-protocol.md` §4/§6(c),
   `blackhole-state.md`).
2. "The denial message names the remedy, not just the cause" — delivered by Task 1, verified live
   (not just in the archived record — Finding 3) by Tasks 2-3's assertions on
   `permissionReason(result.stdout)`.
3. "A decision is recorded on whether `rm -rf <worktree>` needs the same treatment" — delivered by
   Task 4's second bullet: decision is **not now, deferred to a follow-up issue**, with the
   rationale recorded in the doc itself.
4. "No change loosens the guard's fail-closed behaviour" — verified by Task 1's AC (diff shows
   only the two `reason` values changed, no branch predicate touched) and by Task 3's pinning test
   passing against the **unmodified** tokenizer (proves this plan didn't quietly alter parsing
   behavior while adding the remedy text).

## Rulings Check (owner-ruling ledger)

`documentation/reference/product-principles.md` read (`rulings_revision: 4`). Three active
rulings (R-001 documentation floor, R-002 merge-mode-no-default, R-003 decision-gate executive
summaries) — none constrain a protocol-doc + hook-message clarity fix with no `documentation/`
surface, no `merge_mode` interaction, and no owner-facing `AskQuestion` gate. No conflicts.

```
rulings_checked_at: 4
ruling_conflicts: []
```

## Out of Scope

- **Fixing the `worktree-removal-guard.js` tokenizer's `2>&1`-as-separator bug** (Finding 1) — a
  logic change to a safety-relevant hook, not a documentation/message-quality change. Recommended
  as a follow-up issue; not filed by this plan (scope boundary: plan only, no `gh issue create`).
- **The `#506` masker-precision class** — "documenting a dangerous command is indistinguishable
  from running one," recurring for non-heredoc quoting forms (e.g. `bun -e '...git worktree
  remove...'`, hit directly while investigating this plan). `#506` itself (heredoc quoted-delimiter
  masking) is **closed**; this recurrence is a broader, related masker-precision concern the
  comment thread references but does not ask #551 to absorb. Explicitly scoped out per the brief
  — worth a fast-follow issue if it keeps recurring, not folded into these Touch-Paths.
- **Guarding `rm -rf <worktree>`** — decision recorded (Task 4), implementation deferred.
- **The scratchpad-vs-worktree-containment friction** (Instance 5 in the issue's comment thread —
  the harness's designated scratchpad sits outside the campaign's worktree-root allow-list) — a
  distinct `#512`-family containment concern, not a `git worktree remove` fail-closed condition;
  out of this issue's framing.
- **`#612`** (`recovery-protocol.md` §10.2 accuracy fix) — same file, disjoint section; see Touch-Paths
  contention note.
