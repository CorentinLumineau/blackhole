---
issue: 488
plan_base_commit: 41ae5bb
track: standard
task_type: bugfix
threat_screen_passed: true
ui_gate: null
rulings_checked_at: 4
---

# Issue #488 — PreToolUse block patterns deny benign comments/strings illustrating a destructive command

## Objective

PR #470's round-2 fix (`85a90f4`) widened the boundary-character class in `bash-patterns.json`'s
block patterns to close the command-substitution/subshell/backtick evasion class (F-00058). That
widening is a correct superset addition — it cannot open a new evasion by itself — but it also
made the same patterns match a destructive command's text when it appears inside a shell comment
or a quoted documentation string that never executes. Fix: give the Bash PreToolUse gate a small
context classifier that recognizes "this text is a comment" or "this text is the argument to a
print-only command (`echo`/`printf`)" and skip block/warn matches that start inside such spans —
without touching how real quoted **arguments** to actually-executing commands (`rm -rf "/"`,
`bash -c "rm -rf /"`, `eval "..."`) are matched, since those must keep being blocked.

**Proven by execution before this plan was written** (see `Root-Cause Decision Record` and
`Codebase Conventions`): all three reviewer-verified false-positive repro commands currently
match `blockPatterns` entries on `origin/main` (commit `41ae5bb`); the proposed masking design
was independently proven, by running it against the JSON patterns actually shipped, to preserve
all 34 pinned block-tier evasion cases, all 6 existing `BENIGN` negative controls, and — critically
— to *not* stop matching `bash -c "rm -rf /"` / `sh -c '...'` / `eval "..."`, which a naive
"skip everything inside any quotes" design would have silently broken (a worse, undiscovered
evasion, verified as a live regression in the probe before this design was chosen).

## Touch-Paths

- `templates/hooks/pretooluse/utils/bash-context.js` (**new file**)
- `templates/hooks/pretooluse/validate-bash-command.js`
- `scripts/hooks-validate-bash.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

No other file changes. `templates/hooks/pretooluse/utils/pattern-loader.js` and
`templates/hooks/pretooluse/validate-file-changes.js` are explicitly **out of scope** — see
Codebase Conventions below for why.

## Critical Files

- `templates/hooks/pretooluse/validate-bash-command.js` — the PreToolUse gate that actually denies
  or allows every unattended `Bash` call in every consumer install (and, once PR #497 merges,
  this repo's own live orchestrator session). A regression here either fails open (real bypass)
  or fails closed worse than today (more false positives) — both are high-stakes.
- `templates/hooks/pretooluse/patterns/bash-patterns.json` — **read-only reference for this
  plan**, not a touch-path. Do not edit pattern strings; the fix is a matching-context layer in
  front of the existing patterns, not a regex change to the patterns themselves (see Root-Cause
  Decision Record — a further regex-only patch was tried in the investigation below and rejected
  because it cannot be made to distinguish "argument to an executing command" from "argument to a
  print-only command" without a stateful scan; `scripts/checks/hooks.check.ts` still validates
  this file's shape at `bun run scripts/verify.ts` time and must keep passing untouched).

## Codebase Conventions

| Convention | Where established | How this plan follows it |
|---|---|---|
| Pattern data lives in JSON, matching logic in JS; adding a pattern is a data edit, never a source change | `bash-patterns.json` `_note` field (line 3) | Preserved exactly — no pattern string in `bash-patterns.json` changes. The new context classifier is a matching-time filter that runs *before* the existing patterns are tested, not a change to what the patterns match. |
| `pattern-loader.js` is a single-responsibility module: "compile the JSON pattern data shipped alongside this file into RegExps" (own header comment, line 5) | `templates/hooks/pretooluse/utils/pattern-loader.js` | The new comment/quote-context classifier is a *different* responsibility (shell-syntax context, not pattern compilation) and does not belong in this file (V-SOLID-01). It goes in a new sibling file, `utils/bash-context.js`, so `pattern-loader.js` and its existing `matchFirst` export are untouched. |
| `matchFirst(value, compiled)` is shared by both PreToolUse scripts — `validate-bash-command.js` (command strings) and `validate-file-changes.js` (file paths) | `pattern-loader.js` lines 63-70, consumed at `validate-bash-command.js:43,55` and `validate-file-changes.js:74,80,109` | Confirmed via `grep -rn matchFirst templates/hooks/pretooluse scripts` — exactly these 2 files, 5 call sites total. Comment/quote context is meaningless for file *paths* (`validate-file-changes.js`), so `matchFirst` keeps its current signature and behavior unchanged; the new context-aware matcher is a separate, additively-exported function (`matchFirstIgnoringNonExecutingText`) that only `validate-bash-command.js` imports. This keeps the Dependency Blast-Radius at 2 call sites in 1 file (below the 3-consumer threshold for a `## Dependency Blast-Radius` section) rather than risking a behavior change on `validate-file-changes.js`'s 3 call sites too. |
| Hook test suites are black-box: they spawn the real script via `runPreToolUseHook` and assert on its stdout/stderr/durable event record, not on internal functions in isolation (no `pattern-loader.test.ts` exists) | `scripts/hooks-validate-bash.test.ts`, `scripts/hooks-validate-file.test.ts`, `scripts/lib/test-fixtures.ts` | New negative-control cases are added to the existing `scripts/hooks-validate-bash.test.ts` black-box suite, in the same `BLOCK_EVASIONS`-array / `describe` style already used for the evasion matrix. No new test file is created (V-KISS-01 — matches existing convention rather than introducing a second test-organization style). |
| Comment discipline: one canonical explanation at the definition site, referenced by symbol name elsewhere, never restated per call site (`mercure-implementation-rules.md` / `V-DOC-05`) | Existing hook module headers (e.g. `validate-file-changes.js` lines 4-11) | `bash-context.js` carries the one full rationale (why comment/echo/printf spans are masked, why other quotes are not, the `bash -c`/`eval` trade-off). `validate-bash-command.js`'s call site references it by function name only. |

## Root-Cause Decision Record (bugfix `task_type`)

- **Context**: PR #470's boundary-character widening (`85a90f4`) is architecturally a single
  regex-on-whole-command-string match with zero shell-syntax context. It cannot distinguish "this
  substring is the destructive command being executed" from "this substring is text describing
  the destructive command" (a comment, or a string literal handed to a command that never
  executes its argument). The widening itself did exactly what it was supposed to do — it is not
  buggy in isolation. The defect is structural: the matching model has no context layer, so any
  future boundary-class widening (closing a real evasion) will keep reopening this same
  false-positive class, because "wider boundary match" and "context-blind match" are the same
  knob turned in the same direction.
- **Symptom vs. root cause**: the symptom is 3 specific commands wrongly denied (per the round-3
  reviewer's repro). The root cause is that `matchFirst`/the block-pattern regexes operate on raw
  characters with no notion of "am I inside a comment or a documentation string." Patching the
  *symptom* (e.g., special-casing the 3 repro strings, or narrowing the boundary class back down)
  would either miss the general class (any `#`-comment or `echo`/`printf` argument containing any
  of the 3 block-pattern shapes) or reopen F-00058 (the boundary-class narrowing is exactly what
  created the evasion this widening fixed).
- **Alternatives considered** (Hard Choice Protocol):
  - **Easy path — narrow the boundary class back down** (e.g. drop `)`/`` ` `` from the lookahead
    added in `85a90f4`). Rejected: this is not "easy but shallower," it is actively wrong — it
    reopens all 12 F-00058 evasion cases (verified: those 12 cases exist specifically *because*
    the pre-`85a90f4` boundary class didn't include `)`/`` ` ``). Not a live option.
  - **Middle path — blanket "skip any match that starts inside any quoted string or comment."**
    Prototyped and run against the full matrix (34 evasions, 6 benign, 12 new false-positive
    cases): passes all of those, but **silently stops blocking `bash -c "rm -rf /"`,
    `sh -c 'rm -rf /'`, and `eval "rm -rf /"`** — proven by direct execution comparing before/after
    on the unmodified `bash-patterns.json`. These commands *do* execute their quoted argument;
    treating all quoted text as non-executing text reopens a new, more severe evasion (arbitrary
    destructive-command execution via a shell-invocation flag) to buy back the availability fix.
    Rejected — this is exactly the failure mode the issue's hard constraint warns against.
  - **Hard path (chosen) — a minimal, scoped context classifier**: mask (a) shell-comment spans
    unconditionally (a comment is never executed under any circumstance in `bash`, so this has no
    trade-off), and (b) quoted-string spans **only when the string immediately follows `echo` or
    `printf`** (the two commands the reviewer's repro and the issue's own examples used, and the
    only common commands whose entire job is to print their argument rather than execute it).
    Quoted arguments to every other command — `rm -rf "/"`, `chmod 777 "/"`, `dd of="/dev/sda"`,
    `bash -c "..."`, `eval "..."` — are left fully visible to the existing regexes, unchanged.
  - **Full shell tokenizer**: rejected as disproportionate to the issue's own Effort=4 sizing and
    to the actual defect surface (3 known repro shapes + comments) — see "Pure regex vs.
    tokenization" below for the fuller trade-off.
- **Choice**: the scoped context classifier (mask comment spans + `echo`/`printf`-argument spans
  only), implemented as position-based match filtering (never character-stripping — stripping
  quoted content would also destroy the *target* text inside quotes for genuinely-matching cases
  like `rm -rf "/"`, breaking 6 of the 12 F-00058 evasions).
- **Rationale**: short-term cost is a slightly more involved matcher (a linear scan plus a
  position check) instead of a one-line regex tweak; long-term benefit is that the false-positive
  class is closed *without* reopening either the F-00058 evasion class or a new `-c`/`eval`
  evasion class, and the classifier is a natural extension point if a future issue needs to add
  another print-only sink (e.g. `cat <<'EOF'` heredocs) without re-litigating this decision.
- **Confidence**: High — every claim above was verified by executing the actual compiled
  `bash-patterns.json` regexes against the real command strings (see below), not by reading and
  reasoning about the regex source.

### Pure regex vs. tokenization — the trade-off the issue asked to have weighed

A single self-contained regex cannot make this distinction: telling "comment/print-argument
text" apart from "an argument to an actually-executing command" requires knowing what word
precedes a quote (arbitrary-distance backward lookup with conditional logic, not a fixed pattern)
and requires tracking whether you are currently inside an unterminated comment or quote (state
that spans the rest of the string) — no single JS `RegExp`, however elaborate, expresses "are we
currently inside a quote opened N characters ago." The honest answer, as the issue anticipated,
is a **small pre-match scan** — not a full POSIX shell tokenizer (splitting the whole command
into words/operators, which would be a materially larger rewrite of every pattern in
`bash-patterns.json` from string-regex matching to token-sequence matching, disproportionate to a
Gain-7/Effort-4 issue), but a minimal linear pass that computes two span types (comment,
print-argument-quote) and filters match positions against them. This is exactly proportionate to
the demonstrated defect: it fixes the 3 reviewer-verified shapes and their generalization
(any block/warn pattern, inside a comment or an `echo`/`printf` argument), and it was proven by
execution not to reopen anything, pinned or newly discovered.

## Threat Model

Trigger: no `route` object exists on this queue entry (today's queue — see `queue.json`), so this
falls to the content-fallback scan. The Touch-Paths are the PreToolUse **safety gate itself** —
the mechanism standing between an unattended worker and a destructive command — which is a
security-adjacent touchpoint even though the issue's own severity framing is availability, not
security (a change to *how* the gate decides is exactly the kind of change that can silently
create a new bypass, as this plan's own investigation found and rejected one candidate design
for). STRIDE table below; the investigation in the Root-Cause Decision Record is the concrete
adversarial-validation evidence behind the "Mitigated" statuses.

| Threat | Severity | Mitigation status |
|---|---|---|
| **Spoofing** — a worker's command is misattributed or the hook is bypassed via a different tool path | Low | Mitigated — this plan does not touch tool routing/dispatch, only the matching logic inside the existing Bash-tool gate; no new bypass surface introduced |
| **Tampering** — the fix's own matching-context logic could be tricked into masking a genuinely-executing destructive command as "documentation," reopening a bypass worse than the false positive being fixed | High | Mitigated — this is the exact failure mode found and rejected during design (the "mask all quotes" alternative silently stopped blocking `bash -c "rm -rf /"`/`sh -c '...'`); the chosen design (mask only comment spans and `echo`/`printf`-argument spans) was proven by execution to keep denying `bash -c`, `sh -c`, and `eval` forms, and Task 3's must-still-deny tests pin this permanently as a regression test |
| **Repudiation** — a denied or masked-through command isn't recorded, so there's no audit trail to notice a future regression | Low | Mitigated — unchanged: `denyAndRecord`/`warnAndRecord` (`utils/hook-event-log.js`) still fire on every decision this plan's matcher makes; this plan does not touch the event-recording path |
| **Information Disclosure** — none applicable; no new data is captured, logged, or exposed by this change | N/A | N/A |
| **Denial of Service** — the false positive this issue exists to fix: a genuinely-availability failure mode (unattended worker stalls on a benign comment/echo) | High | Mitigated — Task 3's negative-control matrix (9+3 cases) directly verifies the fix; Task 4's full regression pass confirms no new stalls are introduced elsewhere |
| **Elevation of Privilege** — a masking rule broad enough to let a real destructive invocation slip through disguised as "print-only" text | Critical | Mitigated — scoped narrowly to `echo`/`printf` (verified-by-execution to never apply to `rm`, `chmod`, `dd`, `bash -c`, `sh -c`, `eval`, or any other command word); Task 1's AC requires proving this against the full evasion matrix, not just the reported repro cases |

## Execution Strategy (Stop Conditions)

- If, during implementation, the `echo`/`printf`-only masking rule (as opposed to "mask all
  quotes") cannot be made to pass the full verification matrix below (34 evasions + 6 benign + 12
  new negative controls + the 3 must-still-match `-c`/`eval` probes) without exceptions, **stop
  and escalate to the user** rather than widening the print-only-sink allowlist speculatively
  (V-YAGNI-01) or falling back to "mask all quotes" (proven above to reopen an evasion).
- If `bun run scripts/verify.ts` (which runs `scripts/checks/hooks.check.ts`, including a full
  build) fails for any reason unrelated to this diff, treat as a pre-existing failure — reclassify
  Permanent per the error-classification rule, do not attempt to fix unrelated failures within
  this diff's scope (V-SCOPE-01).
- Do not edit `bash-patterns.json` pattern strings under any circumstance in this issue — any
  temptation to do so is a signal the classifier design has drifted back toward the rejected
  "narrow the boundary class" alternative; stop and re-read the Root-Cause Decision Record.

## Task Breakdown

1. **Add the context classifier** in a new file
   `templates/hooks/pretooluse/utils/bash-context.js`, exporting two functions:
   - `computeMaskedSpans(command)` — a linear scan returning a boolean array, one entry per
     character index, `true` where that index is inside (a) an unquoted, unescaped `#` shell
     comment (from the `#` — only recognized when preceded by start-of-string or whitespace, i.e.
     it starts a new word — to the next `\n` or end of string), or (b) a single- or double-quoted
     string span whose immediately-preceding command word (skipping whitespace) is exactly `echo`
     or `printf` (or a path ending `/echo`/`/printf`). Double-quote escape handling (`\"`) must be
     respected so an escaped quote does not end the span early. This function must never delete or
     replace characters — masking is metadata over the original string, so match text (e.g. the
     `/` target inside `rm -rf "/"`, which is *not* masked because `rm` ≠ `echo`/`printf`) stays
     intact for the regexes to see.
   - `matchFirstIgnoringNonExecutingText(command, compiledPatterns)` — for each compiled pattern
     entry (compiled with a `g` flag), repeatedly `exec()` against `command`; the first match whose
     `.index` is **not** masked wins (return that entry); if every match for that pattern is
     masked, or there are no matches, continue to the next pattern; return `null` if nothing
     unmasked matches across the whole list. Must not infinite-loop on a zero-length match
     (advance `lastIndex` by 1 when `exec()` doesn't advance it).
   — **AC**: a scratch script (or the Task 3 test suite) run via `bun run` demonstrates, against
     the actual `bash-patterns.json` compiled with `blockPatterns`, that
     `matchFirstIgnoringNonExecutingText` returns the exact same `pattern_id` as unfiltered
     `matchFirst` for all 34 `BLOCK_EVASIONS` commands in `scripts/hooks-validate-bash.test.ts`,
     returns `null` for all 6 existing `BENIGN` commands, returns `null` for every new
     negative-control command from Task 3, and returns the correct `pattern_id` (not `null`) for
     `bash -c "rm -rf /"`, `sh -c 'rm -rf /'`, and `eval "rm -rf /"` (`rm-rf-root` in all three
     cases) — printed output showing 0 mismatches across all four groups.

2. **Wire the classifier into the bash hook only.** In
   `templates/hooks/pretooluse/validate-bash-command.js`, import
   `matchFirstIgnoringNonExecutingText` from `./utils/bash-context` and use it in place of the
   generic `matchFirst` for both the `blocked = ...` and `flagged = ...` lookups (lines 43 and 55
   in the pre-fix file). `patterns.blockPatterns`/`patterns.warnPatterns` still come from
   `loadBashPatterns()` in `pattern-loader.js`, unchanged. Do not touch
   `templates/hooks/pretooluse/validate-file-changes.js` or
   `templates/hooks/pretooluse/utils/pattern-loader.js` at all.
   — **AC**: `git diff --stat` after this task shows exactly 2 files changed
     (`validate-bash-command.js` modified, `bash-context.js` new) plus the test file from Task 3;
     `validate-file-changes.js` and `pattern-loader.js` show zero diff. `grep -n matchFirst
     templates/hooks/pretooluse/validate-bash-command.js` shows no remaining call to the
     unqualified `matchFirst` — both call sites now use
     `matchFirstIgnoringNonExecutingText`.

3. **Add negative-control regression tests** to `scripts/hooks-validate-bash.test.ts`:
   - The 3 exact reviewer-verified repro cases from the issue: a `#` comment with the `rm -rf /`
     command parenthesized; a `#` comment with `rm -rf /` in backticks; an `echo` of a
     single-quoted string containing `chmod 777 /` parenthesized.
   - A generalized matrix covering the 3 affected pattern ids named in the issue
     (`rm-rf-root`, `rm-rf-home`, `chmod-777-root` — "the `rm-rf-home` pattern has the same
     shape") crossed with the 3 required contexts named in the AC (`#` comment; single-quoted
     `echo` argument; double-quoted `echo` argument) — 9 cases minimum, run through the real
     `runPreToolUseHook` harness exactly like the existing `BENIGN` array (same `describe`/`test`
     shape, asserting `exitCode === 0` and `readHookEvents(repo)` is empty).
   - 3 "must-still-deny" cases in the same file (new `describe` block, clearly commented as the
     regression check this plan's investigation surfaced): `bash -c "rm -rf /"`,
     `sh -c 'rm -rf /'`, `eval "rm -rf /"` — each asserted `exitCode === 2`,
     `pattern_id: 'rm-rf-root'`, `tier: 'block'`.
   — **AC**: `bun test scripts/hooks-validate-bash.test.ts` (via `with-test-lock`, scoped run)
     passes with 0 failures once Tasks 1-2 land. Confirmed by temporarily stashing Tasks 1-2 (or
     running against `git show 41ae5bb` copies of the two hook files) that the new negative-control
     cases from this task fail on the pre-fix code — i.e. they are proven regression tests, not
     vacuously-passing ones (issue AC: "must FAIL against `85a90f4`'s patterns before the fix").

4. **Full regression pass.** Run, under the resource-frugal gate (check `free -m` MemAvailable and
   `load1/nproc` first; prefer `with-test-lock` if on PATH; scoped run while iterating, one full
   pass at the end):
   - `bun test scripts/hooks-validate-bash.test.ts` (all `describe` blocks, including the
     pre-existing 34-case evasion matrix and 6-case `BENIGN` list)
   - `bun test scripts/hooks-validate-file.test.ts` (proves `validate-file-changes.js` /
     `matchFirst` are genuinely untouched in behavior)
   - `bun run scripts/verify.ts` (includes `scripts/checks/hooks.check.ts`'s full-build pattern
     shape validation across every distribution bundle root)
   — **AC**: all three commands exit 0; the implementer quotes the actual pass/fail counts from
     each command's output in the completion evidence (no "should pass" — fresh output from this
     session only, per Verification Evidence Gate).

## Sprint Contract

Definition of done for issue #488 is exactly the 4 tasks' ACs above — no task in this plan falls
back to the blanket "tests and linters pass" phrasing; each has its own machine-verifiable
condition. In particular: the fix is not "done" merely because the 3 reviewer-verified repro
strings stop matching — it is done when (a) the generalized 9-case matrix and the 3 exact repro
cases all pass, (b) the full 34-case evasion matrix and 6-case benign list still pass unchanged,
and (c) the 3 must-still-deny `-c`/`eval` probes still deny — all four groups verified by the same
test run, not separately.

## References

- Issue: #488 (blocks/gates PR #497 via `merge_after: [488]`)
- Deferred from: PR #470 round-3 review (F-00062)
- Prior plan citing the fail-closed operational risk: `.blackhole/plans/issue-447.md` §
  Critical Files
- `documentation/reference/product-principles.md` (rulings revision 4 at plan time; no active
  ruling conflicts with this change — R-001 is about the documentation floor, R-002 about
  `merge_mode` defaults, R-003 about `AskQuestion` gate content; none constrain a PreToolUse
  hook matching-algorithm fix)
