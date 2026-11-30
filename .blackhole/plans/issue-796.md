---
issue: #796
plan_base_commit: ec5c2234408a9994ccd4bf767db5561a418a8dbb
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
rulings_checked_at: 5
ruling_conflicts: []
---

# Plan - Issue #796

## Objective
Close the three documentation gaps reported by a consumer repo running blackhole as a vendored
plugin (v0.20.0): (1) no shape-tolerant next-id expression is documented for
`findings-ledger.json`'s `id` field, so a consumer ledger carrying legacy bare-number ids
alongside `F-NNNNN` strings breaks the naive `(.findings | map(.id) | max) + 1` idiom; (2) the
`queue.json` `.issues` (keyed object) vs. `findings-ledger.json` `.findings` (array) shape
asymmetry for `state-write-guard.ts --entity-key` is undocumented; (3) `blackhole-state.md`
cites `scripts/lib/state-write-guard.ts` as a bare repo-root-relative path, which does not
resolve from a consumer repo's root (the script lives in the vendored plugin).

**Verified against this repo's own live state first** (per spawn instructions):
`jq '[.findings[].id] | map(type) | unique' .blackhole/findings-ledger.json` → `["string"]`
across all 408 rows (all `F-NNNNN`, sequential to `F-00408`). This repo's ledger is **not**
mixed — consistent with the issue's own `queue.json` note ("this repo's ledger has all 379 ids
as strings ... consistent, so the mixed string/number id shape is consumer-repo-specific").
Decision: **document the shape-tolerant expression, do not migrate** — there is nothing to
migrate in this repo, and rewriting 400+ live rows in a consumer repo mid-campaign is strictly
riskier than publishing the correct expression next to the schema. This matches the issue's own
`notes` field, which independently flags gap (3) — the path-resolution issue — as "the valuable
one" and confirms gaps (1)/(2) as consumer-repo-specific documentation debt, not a bug in this
repo's live data.

`state-write-guard.ts`'s `countEntities()` (`scripts/lib/state-write-guard.ts:27-33`) already
branches on `Array.isArray(value)` vs. `Object.keys(value).length` — the guard's `--entity-key`
flag already handles both shapes generically with **zero code change required**. This is a
documentation-only fix (V-INT-02: nothing to reimplement; V-KISS-01/V-YAGNI-01: no new wrapper
script, no schema migration).

The consumer-relative-path gap (3) has an existing precedent to reuse rather than invent:
`implementer.md` § Promote Review Artifact already documents the identical problem for
`scripts/promote-review-artifact.ts` and resolves it via `scripts/consumer-promote-review.sh`,
which resolves the plugin root as `BLACKHOLE_PLUGIN_ROOT` env var → `vendor/blackhole` →
`node_modules/blackhole` (`scripts/consumer-promote-review.sh:6-16`). This plan documents the
same resolution order for `state-write-guard.ts` rather than adding a second wrapper script or a
new resolution mechanism (V-INT-01/V-DRY-01: one resolution convention, cited twice).

## Touch-Paths
- `src/references/findings-ledger.md` (SSOT — id shape + shape-tolerant next-id expression)
- `src/references/queue-dag.md` (SSOT — array-vs-object `--entity-key` note)
- `src/references/blackhole-state.md` (SSOT — consumer-repo invocation note for
  `state-write-guard.ts`)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## [docs_governance.enabled] Documentation Impact
The Touch-Paths above are themselves the canonical documentation (`src/references/*.md` is the
SSOT the build pipeline compiles into every dist tree — `.claude/skills/blackhole/references/`,
`.cursor/`, `skills/`, `codex-*`, `.agents/build/`, `plugins/*`). No further companion doc is
affected: `ARCHITECTURE.md` and `documentation/decisions/INDEX.md` are unrelated to this
schema-documentation clarification. The durable copy of this plan itself is staged separately
per ADR-021 D3 (see Task Steps below) — that is process, not a Documentation Impact consumer of
the Touch-Paths.

## Task Steps

- [ ] **Document the shape-tolerant next-id expression** in `src/references/findings-ledger.md`,
  as a new subsection titled `### id shape & next-id computation` inserted after the existing
  `### Field rules` table (before `### Status transitions`). Content:

  > This repo's live ledger keeps `id` as a zero-padded `F-NNNNN` string for every row (verified
  > 2026-09-03: `jq '[.findings[].id] | map(type) | unique' .blackhole/findings-ledger.json` →
  > `["string"]`, 408/408 rows, issue #796). A ledger inherited from a pre-migration schema (seen
  > on a consumer repo) may instead mix `F-NNNNN` strings with bare numeric ids in the same
  > `findings[]` array — `(.findings | map(.id) | max) + 1` breaks on that mix, since `jq`'s
  > `max` over mixed string/number types does not produce a usable numeric counter. Use a
  > shape-tolerant expression instead:
  >
  > ```bash
  > jq '(.findings | map(.id | if type == "string" then (ltrimstr("F-") | tonumber) else . end) | max) + 1' \
  >   .blackhole/findings-ledger.json
  > ```
  >
  > Re-pad the result back to `F-NNNNN` before writing the new row:
  >
  > ```bash
  > jq -n --argjson n <next-id> '"F-" + (("00000" + ($n | tostring))[-5:])'
  > ```
  >
  > Do not migrate a mixed ledger's ids in place to close this gap — rewriting hundreds of live
  > rows mid-campaign is higher-risk than computing `next_id` with the expression above (issue
  > #796). If a consumer ledger's ids are ever intentionally normalized, that is a separate,
  > explicitly-scoped migration issue, not a side effect of this doc fix.

  — **AC**: the new subsection exists in `src/references/findings-ledger.md`, includes both jq
  snippets verbatim as shown, and both snippets run successfully (`jq . <<<'...' `-validated
  syntax, or a scratch-file dry run) against a hand-built fixture JSON with mixed string/number
  `id` values.

- [ ] **Document the `--entity-key` shape asymmetry** in `src/references/queue-dag.md`, as a new
  subsection titled `### `--entity-key` shape note (issue #796)` inserted directly after the
  `## Schema` fenced example (before `### Field rules`). Content:

  > `queue.json`'s `issues` is a **keyed object** (`{"298": {...}, ...}`), while
  > `findings-ledger.json`'s `findings` is an **array**. `state-write-guard.ts`'s `--entity-key`
  > flag already handles both shapes generically — `countEntities()` branches on
  > `Array.isArray(value)` vs. `Object.keys(value).length` internally
  > (`scripts/lib/state-write-guard.ts`) — so `--entity-key issues` and `--entity-key findings`
  > take the identical CLI invocation shape; no separate jq idiom or invocation form is needed
  > per file. This note exists only because that generic handling is not obvious from the flag
  > name alone.

  — **AC**: the new subsection exists in `src/references/queue-dag.md` and cites
  `scripts/lib/state-write-guard.ts`'s `countEntities()` by name.

- [ ] **Document the consumer-relative-path fix** in `src/references/blackhole-state.md` § Write
  protocol, immediately after the existing `bun run scripts/lib/state-write-guard.ts --tmp
  <file>.tmp --live <file> --entity-key <key> [--allow-shrink]` line. Content:

  > **Consumer-repo invocation** (issue #796): `scripts/lib/state-write-guard.ts` does not
  > resolve from a consumer repo's root — it lives inside the vendored plugin, not the consumer's
  > own `scripts/` tree. Resolve the plugin root the same way
  > `scripts/consumer-promote-review.sh` already does for `promote-review-artifact.ts`
  > (`implementer.md` § Promote Review Artifact): `BLACKHOLE_PLUGIN_ROOT` env var, else
  > `vendor/blackhole`, else `node_modules/blackhole`. From a consumer repo:
  >
  > ```bash
  > bun run --cwd "${BLACKHOLE_PLUGIN_ROOT:-vendor/blackhole}" scripts/lib/state-write-guard.ts \
  >   --tmp <consumer-repo-abs-path>.tmp --live <consumer-repo-abs-path> --entity-key <key>
  > ```
  >
  > A bare `scripts/lib/state-write-guard.ts` path invoked from a consumer repo's root will not
  > resolve (`Module not found` — same failure class as issue #798). See
  > `queue-dag.md`'s `--entity-key` shape note above for the array-vs-object detail this
  > resolution note does not restate (V-DRY-01).

  — **AC**: the new note exists in `src/references/blackhole-state.md` § Write protocol
  immediately after the existing guard invocation line, cites `BLACKHOLE_PLUGIN_ROOT` /
  `vendor/blackhole` / `node_modules/blackhole` in that resolution order, and does not restate the
  array-vs-object detail already covered in `queue-dag.md`.

- [ ] **Rebuild dist trees**: run the project's build (`bun run build`, per repo `CLAUDE.md` /
  `make` targets) so the three source edits above propagate to every generated target under
  `scripts/lib/build/targets.ts` (`.claude/skills/blackhole/references/`, `.cursor/`, `skills/`,
  `codex-*`, `.agents/build/`, `plugins/*`). — **AC**: `bun run build` exits 0 and the same three
  subsections appear verbatim in at least one compiled dist copy (e.g.
  `.claude/skills/blackhole/references/findings-ledger.md`).

- [ ] **Verify no code path needed changing**: confirm `scripts/lib/state-write-guard.ts`'s
  `countEntities()` already handles both array and keyed-object shapes (no code Touch-Path is
  declared above because none is needed) — **AC**: `bun test scripts/lib/` (or the project's
  existing test command covering `state-write-guard.ts`) passes unchanged; no diff touches
  `scripts/lib/state-write-guard.ts` itself.

## Sprint Contract
All tests and linters pass (baseline unchanged — this is a documentation-only fix, no test
suite regression expected); the three ACs above additionally require: shape-tolerant jq
snippets syntactically valid and demonstrated against a mixed-id fixture, the `--entity-key`
note present and citing `countEntities()`, and the consumer-invocation note present and matching
`scripts/consumer-promote-review.sh`'s existing `BLACKHOLE_PLUGIN_ROOT`/`vendor/blackhole`/
`node_modules/blackhole` resolution order verbatim.
