---
issue: 580
sub_mode: investigate
confidence: 75
computed_at_revision: 0
---

## Symptoms

`.blackhole/hook-events/` holds three records with `decision: "allow"`, `tier: "error"`,
`pattern_id: "hook-exec-failure"`, reason `"validator process exited 1 before producing a
decision"`:

| Hook | Recorded at |
|------|-------------|
| `validate-bash-command` | 2026-08-11T06:25:38Z |
| `validate-bash-command` | 2026-08-11T06:26:00Z |
| `validate-file-changes` | 2026-08-10T16:24:22Z |

The record is deliberately content-free by design (`claude-native-settings.ts:40-43`: "no
stdin/command data") — hook name, exit code, timestamp only. No payload, no command, no file
path survives for any of the three. `.agents/` (the ephemeral session-handoff tree) currently
holds only `build/` — no worker session transcripts from either window remain to correlate
against. `git log --all` in both windows (`2026-08-11 06:00–07:00`, `2026-08-10 16:00–17:00`)
returns zero commits on any ref, which neither confirms nor refutes concurrent agent activity
(agents can run long without committing).

The question this note answers: is the crash reachable from a payload a caller controls, or is
it purely environmental (resource pressure, process-spawn failure)?

## Hypotheses

Ranked cheapest-to-test first.

### H1 — Type confusion on a `tool_input` field reaches an unguarded `path.*` call (unguarded operation on caller-supplied data)

**Evidence for:** Both validators do `const x = input.something || fallback` then pass `x`
straight into `path.resolve`/`path.isAbsolute`/`fs.realpathSync`-family calls with no `typeof`
guard, several call sites removed from the JSON-parse `try/catch` that already protects against
malformed JSON. `readHookInput()`'s catch only guards *unparseable* stdin, not *parseable-but-
wrong-shaped* stdin.

**Evidence against:** none found before testing — this was the cheapest hypothesis to test by
direct execution, so it was tested first rather than argued from reading alone.

**Test performed (execution, not reasoning):** Invoked both validator scripts directly via
`bun run <script>` with crafted JSON on stdin, from a cwd inside a real worktree of this repo
(the realistic operating condition — `git worktree list` resolves normally). Confirmed against
**both** `templates/hooks/pretooluse/` (source) and the live installed `.claude/hooks/` copy —
`diff -q` shows the two trees are byte-identical, so results transfer directly to the running
gate.

**Result: CONFIRMED.** Two independent crash sites, both throwing an uncaught `TypeError`
(bun's default uncaught-exception exit is 1 — exactly the wrapper's fallback condition):

1. `validate-bash-command.js` / `worktree-removal-guard.js:245` —
   `path.resolve(cwd, pathArg)` where `cwd` (`input.cwd`, threaded in from `main()` unchanged)
   is any truthy non-string (number, array, object, boolean). Reached whenever the command
   contains a `git worktree remove <relative-path>` invocation — the crash fires from `cwd`
   type confusion alone; the path argument does not need to reference a real worktree. Repro
   payload: `{"tool_input": {"command": "git worktree remove foo"}, "cwd": 12345}`.
   ```
   TypeError: The "paths[0]" property must be of type string, got number
     at evaluateOneInvocation (utils/worktree-removal-guard.js:245:66)
     at evaluateWorktreeRemoval (utils/worktree-removal-guard.js:283:22)
     at main (validate-bash-command.js:64:27)
   ```
2. `validate-file-changes.js` / `hook-event-log.js:96` (`resolveExistingAncestor`) —
   `path.resolve(p)` where `p` is `filePath` (`tool_input.file_path` or `tool_input.path`) as
   any truthy non-string. Reached via `isUnderRoot` from the worktree-containment check
   (`main()` line 101), which only runs when `allWorktreeRoots(cwd)` resolves a git context —
   i.e. the *normal*, not the degraded, operating case. Repro payload:
   `{"tool_input": {"file_path": 12345}}` (or array/object/boolean — all four tested).
   ```
   TypeError: The "paths[0]" property must be of type string, got number
     at resolveExistingAncestor (utils/hook-event-log.js:96:22)
     at isUnderRoot (utils/hook-event-log.js:112:25)
     at main (validate-file-changes.js:101:22)
   ```

Both are demonstrated, not inferred: exit code captured directly (`echo $?` after each run),
stack trace captured verbatim, byte-identical reproduction against the live `.claude/hooks/`
copy.

**Adjacent surfaces tested and found NOT to crash** (same hypothesis family, enumerated rather
than stopping at the first two hits — the branch of H1 that failed to reproduce is reported,
not omitted): `tool_input` entirely absent, `tool_input: null`, `command`/`file_path` as `null`,
number, array, or object *without* a `git worktree remove` clause or *without* a valid git
containment path both degrade gracefully (falsy/empty-string fallbacks, or `matchFirst`'s
`!value` guard, or `RegExp.test()`'s implicit `ToString` coercion) — these do not crash. NUL
byte in `command` does not crash (it reached `rm-rf-root` and was correctly denied). A JSON
string containing an escaped lone surrogate (`\ud800`) does not crash. 5000-level-deep JSON
nesting in an unrelated field does not crash (bun's JSON parser handled it, or `readHookInput`'s
catch would have converted a stack overflow there into a `failClosed` deny rather than an exit-1
crash — either way, safe). A 500,000-character adversarial `command` string built from
alternating backslash/quote pairs, chosen to stress `computeMaskedSpans`'s manual char-by-char
scan, completed in 0.1s with no crash — no catastrophic-backtracking or quadratic-blowup
behavior found in the code paths tested. `bash-patterns.json` / `file-patterns.json` regexes
were read for nested-quantifier shapes (`(a+)+`-style); none of the 15 entries have that shape —
lookaheads are bounded by `[^|;&\n]*` character classes, not nested repetition groups.

### H2 — Resource pressure (memory/spawn failure) under concurrent agents is the real trigger for the three recorded incidents

**Evidence for:** the task brief states five concurrent agents were running when the two
`validate-bash-command` exits landed 22 seconds apart; this box has a documented history of
memory-exhaustion crashes (`resource-frugal-testing.md`), and `bun run <script>` forking a new
process under memory/CPU pressure is a plausible source of a non-zero, non-2 exit that has
nothing to do with payload shape.

**Evidence against:** none available to weigh — the event record is deliberately content-free
(by design, so it cannot help here), `.agents/` holds no surviving session transcripts for
either window, and `git log --all` shows no commits in either window on any ref (silent, not
necessarily idle). This hypothesis is untestable from repo-local evidence alone; it was not
refuted, only found unconfirmable.

**Result: UNDETERMINED for the three specific historical incidents.** H1 and H2 are not mutually
exclusive — H1 establishes that a crash of this exact shape (exit 1, pre-decision) is inducible
by a caller-supplied payload today, which answers the routing question the task asks. It does
not establish that payload confusion, rather than resource pressure, is what actually produced
the three already-recorded incidents; the record was designed to not carry the information
needed to distinguish the two after the fact.

### H3 — Timeout truncation before the wrapper's `code=$?` capture runs

**Evidence for:** the live wrapper (`.claude/settings.json`, confirmed identical to
`claude-native-settings.ts:44-55`) sets `timeout: 5` seconds on the whole hook command, not just
the inner `bun run`. If the harness kills the wrapper's own shell process tree on timeout before
`code=$?` executes, the wrapper's fallback logic never runs at all — a different degradation
path than the one this note demonstrates.

**Evidence against:** none — this is reasoned about, not executed. Confirming or refuting it
requires knowledge of Claude Code's own PreToolUse timeout semantics (does timeout kill the full
process group, or just the leaf process?), which is harness-internal and out of this repo's
static analysis reach.

**Result: NOT TESTED — reasoned about only.** Flagged as the most valuable next experiment (see
below) rather than asserted either way.

## Root Cause

**Confirmed, by execution:** `validate-bash-command.js` and `validate-file-changes.js` each
contain at least one code path — outside the `readHookInput`/`loadBashPatterns`/
`loadFilePatterns` `try/catch` blocks that already convert malformed-JSON and pattern-load
failures into a `failClosed` deny — where a syntactically valid but wrong-typed `tool_input`
field (or the top-level `cwd` field) reaches a `path.*` call with no `typeof` guard, throws an
uncaught `TypeError`, and exits 1. The live wrapper (`claude-native-settings.ts:44-55`,
confirmed byte-identical in `.claude/settings.json`) treats any exit other than 0 or 2 as
"validator could not run to completion" and **converts it to an allow**, recording only
`{hook, exit_code, timestamp}` — this is the exact mechanism by which a crash becomes a silent
bypass of whatever the validator would otherwise have denied or warned on.

This is a genuine gap relative to the documented contract: `hook-schemas.md:120` and
`pattern-loader.js`'s docstring describe *fail-closed on pattern-load failure* as the safety
property, and the two `try/catch` blocks in `main()` deliver exactly that for JSON-parse and
pattern-load failures. Nothing in either file's structure suggests the fail-closed guarantee was
ever intended to stop at those two failure classes — the type-confusion crashes found here look
like an oversight (a `typeof` check never added when `cwd`/`file_path` were threaded through),
not a second deliberate design decision alongside the documented process-exit fail-open.

**Not established:** that this specific type-confusion path is what produced the three
already-recorded `hook-exec-failure` events (H2, resource pressure, remains equally plausible
and unrefuted for those three). The routing question — "is a bypass of this class inducible at
all" — is answered independently of that attribution: yes, demonstrated twice, against the live
installed hook code.

**Reachability caveat (the one thing that would change this from a defense-in-depth gap into a
live exploit):** whether a genuine Claude Code `Bash`/`Write`/`Edit` tool call — as opposed to
the hand-crafted stdin payloads used for this investigation — can ever deliver a non-string
`cwd` or `file_path`/`path` to the hook is **undetermined** from this repo. The `Bash` tool's own
declared schema has no `cwd` parameter at all (so `input.cwd` is populated by the harness from
real session state, not from model-authored `tool_input`), and the `Write`/`Edit` tool schemas
declare `file_path` as `type: string`. If Claude Code enforces that schema server- or client-side
before a PreToolUse hook ever fires, this specific crash is unreachable through the live harness
today, regardless of the code being demonstrably crashable in isolation. This repo has no
visibility into that enforcement boundary — it is Claude Code's own internal contract, not
something `templates/hooks/pretooluse/` code or tests can establish either way. One point raises
the plausibility above "purely theoretical": `validate-file-changes.js` itself checks
`toolInput.file_path || toolInput.path`, a two-key fallback that only makes sense if this same
script is meant to tolerate more than one harness's tool-call shape (the repo also ships Cursor
hook integration elsewhere) — a less strict non-Claude-Code caller of this same script is a
believably real position, not a hypothetical one.

## Resolution

Not implemented — investigation only, per the delegation contract. For the routing decision:

- The narrow question asked ("can a caller-supplied payload induce a non-zero exit that flips
  the gate to allow?") is answered **yes**, by direct execution against the live installed hook
  code, with two independently reproducible crash sites cited above.
- The broader question ("is this a live bypass reachable through a real Claude Code session, or
  a robustness bug with no current attack path") is **undetermined** and hinges on a harness
  internal (tool-argument type enforcement before PreToolUse fires) this repo cannot resolve by
  inspection.
- The three recorded real-world incidents are **not** attributable to this mechanism specifically
  versus resource pressure (H2) — both remain live explanations, and the event record was
  deliberately designed in a way that makes post-hoc attribution impossible.

**Most valuable next experiment**, in order of information gained per unit of risk:
1. Ask (or check Claude Code's own documentation/source, not this repo) whether PreToolUse hook
   payloads are guaranteed to carry tool-schema-conformant types for `tool_input` fields, and
   whether the top-level `cwd` field can ever be anything other than a real filesystem-path
   string. This single fact resolves the reachability caveat directly and is the cheapest
   remaining test (a documentation/source lookup, not an execution).
2. If (1) leaves any doubt, add `typeof command !== 'string'` / `typeof filePath !== 'string'` /
   `typeof cwd !== 'string'` guards at the top of each `main()` — routing this class of input
   through the existing `failClosed` path — and add regression tests alongside the existing
   `hooks-validate-bash.test.ts` / `hooks-validate-file.test.ts` malformed-JSON tests, which
   currently cover unparseable stdin only, not parseable-but-wrong-typed stdin. This is a fix,
   out of scope for this note, but the gap in test coverage is itself worth recording: neither
   test file asserts anything about field *types*, only JSON parseability.
