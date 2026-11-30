---
issue: #262
plan_base_commit: 0abc863
track: standard
route:
  plan_mode: standard
  task_type: feature
  needs_clarification: false
  needs_design: true
  needs_split: false
  confidence:
    plan_mode: 88
design_ref: documentation/decisions/ADR-009-claude-marketplace-bundle-isolation.md
---

# Plan - Issue #262

## Objective

Implement **Approach A** of ADR-009 (design-gate approved 2026-07-14): stop the Claude Code
marketplace plugin from shipping the whole repo root (`source: "."`). Emit a dedicated, isolated
`plugins/blackhole-claude/` bundle from `build.ts` and repoint `marketplace.json`'s `source` at it —
mirroring the existing Gemini `plugins/blackhole/` (`DISTRIBUTION_ROOT`) precedent, but with
`agents/` INCLUDED (Claude marketplace plugins ship agents; the Gemini AC4 no-agents rule is
platform-scoped and must stay intact for the Gemini bundle).

## GATE 0 — Verify the external assumption FIRST (unconditional, before ANY build.ts edit)

Approach A rests on ONE unverified external assumption: **Claude Code's plugin marketplace resolves
a `source` given as a relative subdirectory path** (`"./plugins/blackhole-claude"`) and loads
`.claude-plugin/plugin.json` from there.

- **Step 0a:** Research Claude Code plugin-marketplace `source` semantics — official plugin/marketplace
  docs, the `/plugin marketplace add` + `/plugin install` resolution behavior, and any precedent of a
  subdirectory `source` in a marketplace.json. Use WebSearch/WebFetch and the claude-code-guide agent
  knowledge if helpful.
- **Decision rule:**
  - **Positive confirmation** (docs/precedent show subdir `source` is supported) → proceed to the
    implementation steps below.
  - **Contradicting evidence** (docs show `source` must be repo root, or subdir is unsupported) →
    **STOP.** Do NOT touch `build.ts`. Return `status: blocked`, `escalation_trigger` noting the
    assumption failed, with the evidence. Approach C/revisit becomes necessary — orchestrator brings
    it back to the user.
  - **Genuinely inconclusive** (no evidence either way) → **STOP and report** with what was found;
    do NOT build on an unverified capability. Orchestrator escalates to the user before proceeding.

This gate is the reason the user approved "plan & implement" over "de-risk first" — the de-risking
happens here as step 0, fail-safe.

## Touch-Paths (BINDING — V-SCOPE-02)

- `scripts/build.ts`
- `scripts/tree-shape.ts`
- `scripts/checks/build.check.ts`
- `.claude-plugin/marketplace.json`  (regenerated build artifact — never hand-edited; changes only via `bun run build`)
- `README.md`
- `documentation/decisions/ADR-009-claude-marketplace-bundle-isolation.md`  (flip status Proposed→Accepted — design doc lands in the same PR, V-DOC-02/04)
- `documentation/decisions/INDEX.md`  (flip the ADR-009 row status Proposed→Accepted)
- Generated bundle tree `plugins/blackhole-claude/**`  (new build output — created by `bun run build`, not hand-authored)

NOTE: the finalized ADR-009 (still `status: Proposed`) and its INDEX row already exist UNCOMMITTED
in the main working tree at the repo root. Because the worktree is branched from committed HEAD
(`0abc863`), it will NOT contain them. As the FIRST git action in the worktree (after Gate 0 passes),
copy both files from the main working tree into the worktree and `git add` them, THEN flip their
status to Accepted. (Absolute source paths:
`/home/clumineau@e-xpertsolutions.lan/Documents/Git/perso/blackhole/documentation/decisions/ADR-009-claude-marketplace-bundle-isolation.md`
and `.../documentation/decisions/INDEX.md` — copy the ADR file verbatim; for INDEX.md, add only the
ADR-009 row, do not clobber other rows.)

## Implementation steps (only if Gate 0 passes)

Follow ADR-009 § "Affected files / implementation sketch" exactly:

1. **`build.ts` § facts:** add a `CLAUDE_DISTRIBUTION_ROOT = path.join('plugins', 'blackhole-claude')`
   const alongside `DISTRIBUTION_ROOT` (L18).
2. **`build.ts` Claude distribution arm:** parallel to the Gemini `distributionRoot` block (~L602),
   compile the blackhole skill + agents + rules + templates into `plugins/blackhole-claude/` — a
   `compileGeminiTree`-shaped pass but with **agents included** — plus `copyTemplatesDir`, and write
   `.claude-plugin/plugin.json` inside the bundle from `buildClaudePluginManifest` (L340). Reuse
   existing helpers (`compileGeminiTree` L367, `copyTemplatesDir` L360) — do NOT hand-roll a new
   tree-walker (V-INT-02); if `compileGeminiTree` cannot be reused as-is because it enforces
   no-agents, prefer parameterizing minimally or add a sibling function, but keep tree-shape
   validators separate per the "do not generalize" note in tree-shape.ts.
3. **`build.ts` `buildClaudeMarketplace` (L349):** change the generated `source` from `"."` to
   `"./plugins/blackhole-claude"`.
4. **Tracked-target registration:** register `plugins/blackhole-claude/` so tracked ⇒ built-by-default
   holds (ADR-007 R5′) — mirror how `DISTRIBUTION_ROOT` is handled in `GEMINI_TARGET_DIRS`/tracked
   logic (L28, L441-450) and `cleanDir` (L475).
5. **`tree-shape.ts`:** add a SEPARATE Claude-bundle tree validator that REQUIRES `agents/` (inverse of
   `distributionTreeErrors`'s AC4 no-agents rule) plus the standard rules/skills/manifest shape. Keep
   it a distinct function — do NOT generalize the two validators into one (explicit tree-shape.ts note).
6. **`build.check.ts`:** add a `V-CLAUDE-DIST-01`-style check calling the new validator; add
   `plugins/blackhole-claude/` to `BUILD_OUTPUT_PATTERNS` (L257); bump `EXPECTED_CHECK_COUNT` in
   `build.ts` by the number of checks added (verify.ts L30 compares against it).
7. **`README.md`:** consumer install block is UNCHANGED (`/plugin marketplace add … && /plugin install …`
   still works); update only the "Development & Compilation" layer table / source-vs-generated notes to
   mention the new bundle and that repo-root `.claude/` is now free for maintainer-only content.

## Verification

- **Gate 0 evidence** recorded in the PR body (what confirmed subdir-`source` support).
- `bun run build` — regenerates `plugins/blackhole-claude/**` and `.claude-plugin/marketplace.json`
  (`source` now the bundle). No errors.
- `bun run verify` — all checks pass, including the new `V-CLAUDE-DIST-01` and the `EXPECTED_CHECK_COUNT`
  match (no build-in-sync drift). Quote the full output.
- Confirm `marketplace.json`'s `source` is `"./plugins/blackhole-claude"` and the bundle contains
  `.claude-plugin/plugin.json` + `agents/` + `skills/` + `rules/` + `templates/`.
- Confirm the Gemini bundle (`plugins/blackhole/`) is UNCHANGED and its AC4 no-agents check still passes
  (no regression to the Gemini install contract — the ADR's third rejected alternative).
- ADR-009 + INDEX.md row flipped to `Accepted`.

## Escalation triggers

- Gate 0 fails/inconclusive → `status: blocked` (see Gate 0 decision rule).
- If reusing `compileGeminiTree` for an agents-included bundle requires touching >3 files beyond these
  Touch-Paths, or 2 distinct build attempts leave `bun run verify` failing → STOP, return
  `status: blocked` with the failing output. Do NOT force-fit.

## Rollback

Revert the issue branch. New generated tree `plugins/blackhole-claude/` is removed by reverting the
`build.ts` change + `bun run build`. `marketplace.json` `source` returns to `"."`. No consumer-facing
install-command change to roll back.
