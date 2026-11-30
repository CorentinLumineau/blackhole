---
kind: quickwins
wave: 1
territory:
  bands_scanned: ["src/agents", "src/references", "src/references/hunt", "scripts", "scripts/checks", "tests", "root *.md/config"]
  exhausted: false
---

## Findings

### F1 — install-hook.sh redundant deprecated `--gemini` build pass

- **file:line**: `scripts/install-hook.sh:18`
- **heuristic**: Dead code
- **evidence**: `bun run build --gemini` runs as a second pass after `bun run build` on
  line 17.
- **rationale**: `scripts/build.ts:40` declares `DEPRECATED_BUILD_FLAGS = ['--gemini',
  '--all', '--no-codex']`. Per the comment at `scripts/build.ts:33-37`, these flags are
  "retained as parsed-but-ignored deprecation aliases... an opt-in flag survives ONLY for
  a target that is genuinely untracked" (ADR-007 T2). `git ls-files -- .agents/build
  .gemini-plugin` confirms both `GEMINI_TARGET_DIRS` members are git-tracked in this repo
  right now, so `buildGemini = geminiTracked || args.has('--gemini') || ...` already
  evaluates true from `geminiTracked` alone — the explicit `--gemini` pass on line 18 does
  nothing that the plain `bun run build` on line 17 doesn't already do. It is a dead,
  redundant invocation (and will start emitting a `[build] --gemini is deprecated...`
  console.error on every commit once that check path is hit, per `build.ts:461-466`).
- **gain**: 3 (single redundant CI/hook step; low blast radius, mild confusion for readers
  who might think `--gemini` still gates something)
- **effort**: 1 (delete one line)
- **priority**: 3 × (11 − 1) = 30
- **severity**: LOW
- **verification**: CONFIRMED (re-read `scripts/install-hook.sh:1-24`,
  `scripts/build.ts:30-74`, and ran `git ls-files` against both target dirs in this
  session)

## Calibration notes

Not applicable — calibration notes are only required for `kind: best-practices` waves.

## Notes on territory scanned but not yielding findings

- `src/agents/*.md` (8 files, 106-399 lines each): no file exceeds 300 lines; no dead
  code, over-abstraction, or missing-test signal found (agents are prose specs, not
  executable logic).
- `src/references/*.md` and `src/references/hunt/*.md`: `worker-schemas.md` (553 lines)
  and several others exceed 300 lines, but each is an intentional single-concern SSOT
  reference (e.g. worker-schemas.md aggregates per-worker-type return contracts by
  design) — flagging file-length alone here would fight the repo's own SSOT convention,
  so no finding filed.
- `scripts/checks/core.check.ts` (790 lines): a flat collection of small, independent
  check functions (one exported check per concern), each covered by a corresponding
  `scripts/verify.*.test.ts`. Structurally this reads more like an SRP/structural
  candidate for the `best-practices` or `refactor` hunt kind than a `quickwins` heuristic
  (no dead code, no missing tests, no clear <300-line split point without more design
  effort than this kind's calibration band allows) — deferred rather than filed.
- `scripts/router-local-analyze.test.ts`: no `.ts` source counterpart, but this is a
  deliberate spec-guard test asserting invariants directly against `router.md` prose (see
  its own header comment) — not a missing-tests finding.
- No dead exports, unused imports, or single-consumer factory/strategy/wrapper patterns
  found via targeted grep across `src/` and `scripts/`.
