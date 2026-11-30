---
kind: bug
wave: 1
territory:
  bands_scanned: ["scripts/", "src/agents/", "src/references/"]
  exhausted: false
---

## Findings

### F1 — CONFIRMED — `walkFilesAbs` throws uncaught on a broken/dangling symlink

- **file:line**: `scripts/lib/fs.ts:19`
- **evidence**:
  ```ts
  const isDir = entry.isSymbolicLink() ? fs.statSync(full).isDirectory() : entry.isDirectory();
  ```
- **trace**: `fs.statSync` follows the symlink target. If the target does not exist (a
  dangling/broken symlink), `statSync` throws `ENOENT` synchronously, and nothing in
  `walkFilesAbs` (or any of its callers) catches it — the exception propagates all the way up
  through the recursive walk.
- **repro** (executed this wave): created `/tmp/walktest/sub/broken-link -> /nonexistent/target`
  and ran `walkFilesAbs('/tmp/walktest')` directly via `bun -e`. Result:
  `THREW: ENOENT: no such file or directory, statx '/tmp/walktest/sub/broken-link'` — an
  unhandled exception, not a graceful skip or a clear diagnostic.
- **why it matters**: `walkFilesAbs` is the one shared tree-walker (per its own header comment,
  ADR-007 R6) used by `scripts/build.ts`'s `compileFolder` (walks `src/agents`, `src/references`
  for every one of the ~7 compile targets) and `scripts/checks/core.check.ts`'s
  `walkMdFilesAbs`/`walkMdFiles` (used by `V-LINK-01`, `V-VCODE-01`, etc., which is exercised on
  every `bun run verify`). A single dangling symlink anywhere under `src/` — e.g. left behind by
  an interrupted checkout, a bad merge, or a future contributor's local tooling — would crash
  `bun run build` and `bun run verify` entirely with a raw Node `ENOENT` stack trace instead of a
  clear, attributable error. The function's own doc comment already documents two prior
  iterations hardening this exact walker against edge cases (#216 EISDIR, #226 subdirectory
  cleanup) — this is the next gap in the same lineage, not yet closed.
- **severity**: HIGH (unhandled exception crashes the core build/verify pipeline; no caller
  catches or diagnoses it). Per the severity floor (`src/references/hunt/bug.md` § Severity
  floor), this files regardless of the `Priority >= 30` gate.
- **gain**: 6, **effort**: 2 → Priority = 6 × (11 − 2) = 54 (already clears the gate on its own;
  severity floor is the operative rule here per the calibration table's own worked example for
  this heuristic).
- **heuristic**: Null/undefined dereference (traced call path reaches an operation — `statSync`
  following a symlink target — that can fail on a value/state that is legitimately absent at that
  point, with a concrete input: a directory containing a dangling symlink).
- **suggested fix shape** (not applied — read-only wave): wrap the `fs.statSync(full)` call in a
  try/catch (or pre-check `fs.existsSync(full)`) and treat an unresolvable symlink as neither a
  directory nor a file to recurse/collect — skip it, optionally with a `console.error` diagnostic
  naming the broken link path.

### F2 — CONFIRMED — `mergeDependsIntoBody` silently discards freeform text under `## Dependencies` when the dependency set changes

- **file:line**: `scripts/forge-deps.ts:84-85` (the `before`/`after` slice against
  `findDependenciesSection`'s `{ start, end }`)
- **evidence**:
  ```ts
  const before = nonDepLines.slice(0, section.start + 1);
  const after = nonDepLines.slice(section.end);
  const result = [...before, ...depLines, ...after];
  ```
- **trace**: `findDependenciesSection` returns `{ start, end }` spanning from the `## Dependencies`
  header line to the next `## `-header line (or EOF). `mergeDependsIntoBody` keeps only
  `nonDepLines[0..start]` (the header) and `nonDepLines[end..]` (the next section onward) —
  everything strictly between `start+1` and `end-1` (i.e. every non-dep-line-shaped line that a
  human or another tool wrote directly under the `## Dependencies` heading) is dropped, not
  preserved, whenever `depsUnchanged` is false (i.e. whenever the caller passes a different
  dependency set than what's already in the body).
- **repro** (executed this wave, via `bun -e`):
  ```
  input body:
    Some intro text.

    ## Dependencies

    Blocked by #5
    See tracking sheet for context.

    ## Notes
    blah

  mergeDependsIntoBody(body, [5, 9]) →
    Some intro text.

    ## Dependencies
    Blocked by #5
    Blocked by #9
    ## Notes
    blah

  result.includes('See tracking sheet for context.') === false
  ```
  The freeform note line is silently removed even though it was never a recognized dependency
  line and nothing in its content overlaps with what the merge is supposed to update.
- **why it matters**: this function is the merge engine behind `forge-deps.ts merge-body`
  (`scripts/forge-deps.ts:125-148`), invoked whenever the campaign machinery rewrites an issue
  body's dependency set (per `queue-dag.md`'s DAG bookkeeping). If any human or other tooling ever
  adds explanatory prose under the `## Dependencies` heading (a natural, unenforced thing to do on
  a GitHub issue), the next time this campaign changes that issue's `depends_on` set, the prose is
  silently deleted with no warning — a real, reproducible content-loss bug against a live forge
  issue body.
- **severity**: MEDIUM — real data loss, but scoped to freeform prose specifically placed under a
  heading this tool otherwise treats as machine-managed; no crash, no incorrect dependency
  tracking (the dep numbers themselves stay correct).
- **gain**: 5, **effort**: 2 → Priority = 5 × (11 − 2) = 45 (clears the `>= 30` gate on the normal
  V-PARETO-02 formula; no severity-floor override needed).
- **heuristic**: closest to "Off-by-one / boundary error" (the `start+1`/`end` slice boundary
  silently excludes content that should have been preserved) — general logic/edge-case bug, not
  a crash.
- **suggested fix shape** (not applied — read-only wave): only ever remove lines under the
  Dependencies section that match `isDepLine`/blank lines immediately adjacent to them, or append
  the target dep lines to whatever non-dep content already exists there instead of replacing the
  whole span.

## Verification pass

Both findings were re-read against current `main`-branch source and independently re-executed
via `bun -e` this wave (not merely re-read) — both remain `CONFIRMED`. No `STALE` findings this
wave (no candidate was rounded down after re-check).

Scanned this wave: `scripts/*.ts` (all non-test source files: `build.ts`, `campaign-resume-signal.ts`,
`campaign-status.ts`, `checks/*.check.ts`, `doctor.ts`, `forge-deps.ts`, `forge-scope.ts`,
`install-verify.ts`, `lib/fs.ts`, `project-identity.ts`, `recovery-drift.ts`, `release.ts`,
`review-aggregate.ts`, `tree-shape.ts`, `validate-worker-json.ts`, `verify.ts`); a survey pass of
`src/agents/*.md` (8 files) and spot checks of `src/references/` (checkpoint-protocol.md,
queue-dag.md) for cross-reference consistency with the scripts above. `src/agents/` and
`src/references/` are prose agent-behavior specs rather than executable logic — no
read/trace-verified reproducible defect (as opposed to a prose-inconsistency, better suited to
the `best-practices`/`refactor` hunt kinds) was found there this wave.

`territory.exhausted: false` — this wave scanned all of `scripts/*.ts` in depth but only
spot-checked `src/agents/` and `src/references/`; a future `bug` wave could still deepen coverage
there, though prose specs are a poor fit for this kind's read/trace-verified-reproduction
standard in the first place.
