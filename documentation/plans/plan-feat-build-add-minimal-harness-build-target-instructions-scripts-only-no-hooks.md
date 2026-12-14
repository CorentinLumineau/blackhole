---
type: plan
summary: "Add a minimal-harness build target (instructions + scripts only, no hooks or IDE manifests) at plugins/blackhole-minimal/ with tree validator and verify check (issue #2380)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2380"
created: 2026-12-14
last_updated: 2026-12-14
---

# Plan - Issue #2380

## Objective
Add a `minimal` build target that compiles a harness-free distribution tree at `plugins/blackhole-minimal/` for Unharnessed-style single-tool runners: platform-conditioned `SKILL.md`, `references/`, `agents/`, plus the bundled runtime `scripts/` (and the `templates/` data those scripts read), with zero hooks directories and zero IDE or plugin manifests. `bun run verify` validates the tree through a new check.

Gain 8, Effort 6, Priority 40 (>= 30, proceed). Part of #2335.

## Touch-Paths
- `scripts/build.ts`
- `scripts/lib/build/paths.ts`
- `scripts/lib/build/targets.ts`
- `scripts/lib/build/trees.ts`
- `scripts/lib/build/clean.ts`
- `scripts/lib/build/plugin-runtime.ts`
- `scripts/tree-shape.ts`
- `scripts/checks/minimal-build.check.ts` (new)
- `scripts/verify.minimal-build.test.ts` (new)
- `scripts/lib/build/minimal-target.test.ts` (new)
- `scripts/tree-shape.test.ts`
- `documentation/architecture.md`
- `README.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts` (the new `plugins/blackhole-minimal/` tree is generated, never hand-edited)

## Documentation Impact
- `documentation/architecture.md` § Committed target trees: add one row for `plugins/blackhole-minimal/`.
- `README.md` § Installation Paths table: add one row.
- Both are required by `scripts/checks/tree-registry.check.ts` (V-TREE-01), which diffs `COMMITTED_TARGET_TREES` against both docs.

## Codebase Conventions
- Closest analog is Target F (`compileAgentPluginsTarget`, `agentPluginsTreeErrors`, `scripts/checks/agent-plugins-build.check.ts`). Reuse its seams; do not hand-roll a second walker or rewriter (V-INT-02): `compileFolder`/`processFile` (`scripts/lib/build/content.ts`), `finalizePluginRuntimeBundle` (`scripts/lib/build/plugin-runtime.ts:158`), `pluginRuntimeErrors`, `copyTemplatesDir`.
- Content compiles with the existing `'skills'` platform target (agent-agnostic conditionals). Do NOT add `'minimal'` to `PLATFORM_TARGETS` (`scripts/lib/build/facts.ts:186`): it is pinned by `scripts/build.test.ts:65`, `vocabulary.check.ts:179` and the leaked-marker scan (`scripts/lib/check-common.ts:59`), a wide blast radius for no gain (V-KISS-01).
- Path placeholder: `${BLACKHOLE_PLUGIN_ROOT}` (as `AGENT_PLUGINS_ROOT_TOKEN`, `paths.ts`); script invocations rewrite via `DEFAULT_PLUGIN_ROOT_SHELL_EXPR`.
- The target builds unconditionally (like the Claude marketplace bundle, `clean.ts`), not behind a git-tracked gate, so `determineBuildTargets`'s return shape is unchanged. Only `cleanBuildDirectories` gains one `cleanDir`.
- `COMMITTED_TARGET_TREES` (`paths.ts`) is the SSOT: add `{ id: 'minimal', paths: ['plugins/blackhole-minimal/'] }`; `GENERATED_BUILD_PATHS` derives from it automatically.
- Zero-hooks gotcha: `copySensitiveFilePatterns` writes `hooks/patterns/file-patterns.json`, and `pluginRuntimeErrors` requires it. The minimal path must NOT call it (`copyPatterns` false), so it cannot reuse `pluginRuntimeErrors` as is: add an option (e.g. `requirePatterns?: boolean`, default true) rather than forking the function.
- Checks are glob-discovered by `scripts/verify.ts` (`*.check.ts`); the new check needs no registry edit. `V-AGENTPLUGINS-01` has no vcodes-table row, so a `V-MINIMAL-01` check id needs none either (do not touch the hot file `src/references/blackhole-vcodes.md`).
- Data-structure orientation: `COMMITTED_TARGET_TREES` is an array of `{id, paths}` consumed at `scripts/checks/tree-registry.check.ts:44-54` (`entry.paths`), not a map.

## Task Steps
1. (RED first) Write `scripts/lib/build/minimal-target.test.ts` and `scripts/verify.minimal-build.test.ts`, then implement below.
2. `paths.ts`: add `MINIMAL_DISTRIBUTION_ROOT = path.join('plugins','blackhole-minimal')`, `MINIMAL_ROOT_TOKEN = '${BLACKHOLE_PLUGIN_ROOT}'`, cited agent dir and vcodes path constants, `MINIMAL_TARGET_DIRS`, and the `COMMITTED_TARGET_TREES` row.
3. `trees.ts`: add `compileMinimalTree(destRoot, agentDir, rulesPath)` writing flat `SKILL.md`, `references/` and `agents/` with target `'skills'`, isolated-bundle link rewriting, then `copyTemplatesDir`. No rules/, no `copySensitiveFilePatterns`, no `copyBundledSkills` (instructions and scripts only; shadcn/standalone skills are out of scope).
4. `plugin-runtime.ts`: add `finalizeMinimalBundle(destRoot)` via `finalizePluginRuntimeBundle` (`copyPatterns` omitted) and a `requirePatterns` opt-out on `pluginRuntimeErrors`.
5. `targets.ts`: add `compileMinimalTarget()` (compile, finalize, run `minimalTreeErrors`, throw on errors). `build.ts`: call it. `clean.ts`: `cleanDir` the new root.
6. `tree-shape.ts`: add `minimalTreeErrors(destRoot)`: requires `SKILL.md`, non-empty `references/`, non-empty `agents/`, `scripts/`; forbids any `hooks/` directory (any depth), `.claude-plugin/`, `.codex-plugin/`, `.cursor/`, `.gemini-plugin/`, `plugin.json`, `marketplace.json`, `mcp.json`, `rules/`, `skills/`; forbids any top-level entry outside the allowed set `{SKILL.md, references, agents, scripts, templates}`.
7. `scripts/checks/minimal-build.check.ts`: build once (`runFullBuildOnce`), then `minimalTreeErrors` plus `pluginRuntimeErrors({requirePatterns:false, forbiddenCitationPrefix:'plugins/blackhole-minimal/'})`; id `V-MINIMAL-01`.
8. Docs: architecture.md row and README row. Run `bun run build`, commit the generated `plugins/blackhole-minimal/` tree. Local checks only per CI-first rule: one focused test file, `bunx tsc`-style typecheck of touched files; full `verify` runs in CI.

## Acceptance Criteria
- **AC1**: `compileMinimalTarget()` output contains exactly `SKILL.md`, `references/`, `agents/`, `scripts/` (+ `templates/`), and no `hooks/` at any depth and none of the manifest/IDE paths in step 6. Test: `minimal-target.test.ts` builds into a temp dir and walks it.
- **AC2**: `minimalTreeErrors` returns a non-empty list when a `hooks/` dir, a `plugin.json`, or an unlisted top-level entry is injected, and an empty list on a clean tree. Test: `scripts/tree-shape.test.ts` (extended).
- **AC3**: `bun run scripts/checks/minimal-build.check.ts` path: `evaluateMinimalBundle` returns `[]` on the built tree and reports `missing runtime script`, an unrewritten `bun run scripts/...` call, or a cited `plugins/blackhole-minimal/` path when injected. Test: `scripts/verify.minimal-build.test.ts`.
- **AC4**: Placeholder rewriting: in the compiled tree, zero `bun run scripts/` repo-relative invocations remain (all read `"${BLACKHOLE_PLUGIN_ROOT:-.}"/scripts/...`) and no `{{#<platform>}}` marker leaks; `{{#skills}}` content is kept, other platform blocks stripped. Test: `minimal-target.test.ts`.
- **AC5**: `tree-registry.check.ts` reports no missing tree for `minimal` (architecture.md and README.md mention `plugins/blackhole-minimal`); sweep scope `documentation/architecture.md` and `README.md`, no exemptions.
- **AC6**: `bun run build` is idempotent: a second run leaves `git status --porcelain plugins/blackhole-minimal` empty.

## Quality notes
- Scout Check: record one in-diff improvement.
- Threat screen and UI gate: inert (`security_review_required=false`, `ui=false`).
- Assumption (state, not a gate): `templates/` ships because bundled scripts and references read it (`missingBundledTemplateErrors`); the issue's "only" is read as "no hooks, no manifests, no IDE surface". Reviewer may drop it if no runtime script needs it.
