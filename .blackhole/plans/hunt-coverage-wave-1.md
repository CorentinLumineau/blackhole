---
kind: coverage
wave: 1
territory:
  bands_scanned: ["scripts/", "scripts/checks/", "scripts/lib/"]
  exhausted: false
---

## Context

Test runner detected: `bun test` (package.json `"test": "bun test"`, bun 1.3.14). Ran
`bun test --coverage` read-only against the full suite: **397 pass, 0 fail, 762 expect()
calls, 23 files, 6.76s**. Coverage summary (`% Funcs` / `% Lines`) used to band gaps by
criticality per `src/references/hunt/coverage.md`.

Note: this repo has no top-level `tests/` directory — tests are co-located as `*.test.ts`
next to their source under `scripts/`. Territory for this wave is `scripts/` (36 non-test
`.ts` files) cross-referenced against their sibling `*.test.ts` files.

Observed pattern across this codebase: several files (`validate-worker-json.ts`,
`release.ts`, `scripts/checks/*.check.ts`) follow a convention of extracting pure
predicate/helper logic into small testable functions (well covered) while leaving the
imperative CLI-glue / `CheckResult`-returning wrapper functions untested (relying on
dogfooding — `bun run verify` / the CLI itself running in CI). This wave excludes gaps
that are pure process/stdin/`process.exit` glue with no independent branching logic (e.g.
`main()`, `runHook()`, `parseCliArgs()`), and focuses only on gaps with real untested
branching logic that is independently testable without heavy process mocking.

## Findings

### F1 — `scripts/validate-worker-json.ts:521-538` (`extractFromHookInput`) + `:503-519` (`readTranscriptTail`)

- **Band**: P3 (supporting utility — hook-input extraction fallback; the core
  `validateWorker`/`extractWorkerJson`/`resolveRole` validation logic these feed into IS
  fully unit-tested in `validate-worker-json.test.ts`, so this is not itself the P1
  "input validation" surface).
- **Evidence**: `extractFromHookInput` implements a two-path fallback (try `input.summary`
  via `extractWorkerJson`, catch, fall back to `readTranscriptTail(agent_transcript_path)`
  + re-parse, else throw) — completely untested. `readTranscriptTail` does byte-offset tail
  reading (`stat.size - maxBytes`) with its own try/catch-to-null — also untested. Both are
  pure enough to unit test directly (no `process.exit`/stdin mocking needed): `
  readTranscriptTail` takes a plain file path, `extractFromHookInput` takes a plain
  `HookInput` object.
- **Rationale**: This fallback path gates every Stop-hook worker-JSON validation when the
  raw `summary` field truncates or omits the JSON block, silently falling through to
  transcript-tail scanning. An off-by-one in the byte-offset math or an unswallowed error
  path here would either mask a real validation failure (fallback silently returns null →
  hook passes) or crash the hook. Zero coverage on either function currently.
- `gain`: 5, `effort`: 3 → **Priority = 5 × (11 − 3) = 40**
- **verification**: CONFIRMED (re-read at time of report; line ranges match current
  `scripts/validate-worker-json.ts`)

### F2 — `scripts/release.ts:19-25` (`normalizeTag`)

- **Band**: P2 (release-gating validation — mutates repo state: guards every `prepare`/
  `validate`/`tag`/`push` release-CLI command; a bad tag reaching `tag()`/`push()` triggers
  an irreversible `git push origin <tag>` that fires the CI publish workflow).
- **Evidence**: `normalizeTag` regex-validates the `vX.Y.Z` tag shape and calls
  `process.exit(1)` on mismatch; it is not exported and has zero references in
  `release.test.ts` (only the pure `findManifestVersionMismatches` is tested there — see
  `scripts/release.test.ts:1-40`). Coverage report shows `scripts/release.ts` at 18.67%
  lines / 28.57% funcs, the lowest in the repo.
- **Rationale**: Every other release function (`validate`, `prepare`, `tag`, `push`) calls
  `normalizeTag` first, so its regex is the sole gate against a malformed version string
  reaching a git tag/push. Exporting it and adding a handful of cases (valid `v1.2.3`,
  missing `v` prefix, extra segment, non-numeric segment) is low effort for a function that
  currently has no direct test at all.
- `gain`: 7, `effort`: 2 → **Priority = 7 × (11 − 2) = 63**
- **verification**: CONFIRMED (re-read; `normalizeTag` still unexported, still untested,
  line range unchanged)

### F3 — `scripts/checks/core.check.ts:219-292` (`checkFixtures`, V-SCHEMA-01)

- **Band**: P3 (supporting utility — fixture-schema validation for this project's own
  `verify.ts` CI gate, not user-facing runtime logic, but it is the sole guard against a
  drifted example-fixture schema going unnoticed).
- **Evidence**: `checkFixtures` inline-validates 5 distinct fixture files
  (`queue.example.json`, `findings-ledger.example.json`, `gemini-plugin.example.json`,
  `codex-plugin.example.json`, `codex-marketplace.example.json`) plus
  `config.example.json`, each with its own required-key/type-shape branch (~74 lines of
  branching logic). Grepped the full `scripts/` tree for `checkFixtures`/`V-SCHEMA-01` —
  the only two hits are its own definition and registration in `core.check.ts`; no test
  file references either. Unlike sibling checks in the same file (e.g.
  `checkGateContentAssertions` calls the tested, exported `findMissingGateMarkers`
  helper), this check's validation logic is written entirely inline and is not factored
  into a separately-tested pure function.
- **Rationale**: This is the only gate protecting the fixture files' schema (several other
  scripts and tests, e.g. `queue-dag.md`-shaped consumers, rely on these examples staying
  representative). A change to one fixture's shape without a matching update to
  `checkFixtures`'s per-fixture branch would go undetected by any existing test.
- `gain`: 5, `effort`: 3 → **Priority = 5 × (11 − 3) = 40**
- **verification**: CONFIRMED (re-read; `checkFixtures` body and V-SCHEMA-01 id unchanged
  at the cited lines)

## Not pursued this wave (documented, not findings)

- `scripts/checks/checkpoint.check.ts:26-65` (`checkCheckpointAlignment`, V-CHECKPOINT-01)
  — untested, but P4 (self-referential doc-consistency check across
  `checkpoint-protocol.md`/`orchestrator.md`/`phase-loop.md`), small (~38 lines), and
  testing it would require synthetic markdown fixtures reproducing those three docs'
  structure. Estimated `gain` 1-3 × `effort` 2-3 keeps it near or below the `>= 30` floor —
  deferred to a future wave rather than forced in.
- `scripts/checks/build.check.ts` (25.09% lines, lowest raw % in the repo) and
  `scripts/checks/single-writer.check.ts` (0% funcs) — same "untested `CheckResult`
  wrapper over tested pure helpers" shape as `core.check.ts`; not fully triaged this wave,
  left for the next `coverage` wave (territory not exhausted).
- `scripts/build.ts:459-710` (large uncovered block despite 92.86% func coverage — likely
  one large branch/dispatch arm) and `scripts/doctor.ts` (45.16% lines) — flagged for
  next-wave triage, not evaluated in depth this wave.

## Territory

Scanned: `scripts/*.ts` (top-level, 20 non-test files) and `scripts/checks/*.ts` (6 files)
and `scripts/lib/*.ts` (1 file), cross-referenced against sibling `*.test.ts` files and a
full-suite `bun test --coverage` run. Not exhausted — `scripts/checks/build.check.ts`,
`scripts/checks/single-writer.check.ts`, `scripts/build.ts`'s large uncovered block, and
`scripts/doctor.ts` remain untriaged for a future wave.
