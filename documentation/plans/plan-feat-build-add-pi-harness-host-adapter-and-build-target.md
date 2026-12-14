---
type: plan
summary: "Add the Pi harness host adapter and a git-tracked Pi build target with shape validation"
status: archived
outcome: implemented
review_trigger: "on issue-close #2381"
created: 2026-12-14
last_updated: 2026-12-14
---
# Plan - Issue #2381

## Objective
Register `pi` as a runtime host adapter and compile a git-tracked `pi` build target (skills-only Pi package tree, reusing the agent-plugins compile path) whose shape and citations are validated by `bun run verify`. Priority = 7 x (11 - 6) = 35 (>= 30, proceeds). Out: minimal-harness target, multi-target CI smoke eval.

Design (KISS/V-INT-02): the Pi tree reuses `compileAgentPluginsSkillTree` (`scripts/lib/build/targets.ts`) and `finalizePluginRuntimeBundle` (`scripts/lib/build/plugin-runtime.ts`, via a `finalizePiBundle` sibling of `finalizeAgentPluginsBundle`) rather than a new compiler. Only the manifest (Pi package `package.json` with `pi.skills`) and shape check are new. The host adapter mirrors the existing `grokbot` entry (`scripts/lib/host-adapter.ts`): `usage.kind: none` with an `unavailableReason` naming `--usage-file`, `spawn.patternWhenNativeFanOut: C`, `supportsProjectThread: false`.

[NEEDS CLARIFICATION: Pi environment marker is unverified; proposed detect = `Boolean(env.PI_CODING_AGENT || env.PI_CODING_AGENT_DIR)` at `detectPriority: 35`, with `--host pi` always working. Implementer confirms against Pi docs and adjusts only the detect predicate.]

## Touch-Paths
- `scripts/lib/host-adapter.ts`
- `scripts/lib/host-adapter.test.ts`
- `scripts/lib/run-context.test.ts`
- `scripts/usage.ts` and `scripts/pace-floor.ts` (usage-line host list only, derived from `HOST_CHOICES_PIPE` if a constant exists, else text)
- `scripts/lib/build/paths.ts` (add `PI_DISTRIBUTION_ROOT`, cited-dir and vcodes constants, `PI_TARGET_DIRS`, a `pi` row in `COMMITTED_TARGET_TREES`)
- `scripts/lib/build/targets.ts` (add `compilePiTarget`)
- `scripts/lib/build/clean.ts`, `scripts/lib/build/links.ts` (add Pi root to tracked-target detection, clean and `ISOLATED_BUNDLE_ROOTS`)
- `scripts/lib/build/manifests.ts` (add `buildPiManifest`)
- `scripts/lib/build/plugin-runtime.ts` (add `finalizePiBundle`)
- `scripts/build.ts` (call `compilePiTarget`)
- `scripts/tree-shape.ts` and `scripts/tree-shape.test.ts` (add `piTreeErrors`)
- `scripts/checks/pi-build.check.ts` (new, modeled on `scripts/checks/agent-plugins-build.check.ts`), `scripts/checks/agent-dir-citations.check.ts`, `scripts/checks/build-input-dirs.check.ts` (register the Pi tree)
- `scripts/lib/build/pi-build.test.ts` (new target-compilation unit tests)
- `fixtures/run-context/pi-local.json` (new)
- `src/references/run-context.md`, `src/references/blackhole-vcodes.md` (host list; new check id row, hot file: one-per-wave)
- Plus all generated dist trees per `scripts/lib/build/targets.ts` (includes the new `plugins/blackhole-pi/` tree, which must be git-tracked for the target to build).

## Documentation Impact
- `README.md` (Installation Paths table and a short Pi section beside "agent-plugins.org")
- `documentation/architecture.md` (committed target trees table; `tree-registry.check.ts` V-TREE-01 diffs both docs against `COMMITTED_TARGET_TREES`)
- `src/references/run-context.md` (host list)

## Task Steps
1. **Host adapter (TDD).** Extend `scripts/lib/host-adapter.test.ts`: expected host set, `HOST_CHOICES_PIPE`/`HOST_CHOICES_LIST` (new order), `getHostAdapter('pi')`, detection from the Pi env marker, and that `pi` does not outrank `unharnessed` markers. Then add `pi: true` to `CONFIGURED_HOSTS` and a `pi` entry to `HOST_ADAPTERS`. **AC**: `bun test scripts/lib/host-adapter.test.ts` passes with `pi` asserted in all four places.
2. **Run-context fixture.** Add `fixtures/run-context/pi-local.json` (env marker, `ghAuthenticated` probe, tools `agent`-less, expected `pattern`, `forge_channel`, `question_channel`, `state_store`, `warnings` including the usage-unavailable note), and a `run-context.test.ts` case resolving it with `host.value === 'pi'`. **AC**: `bun test scripts/lib/run-context.test.ts` passes and the fixture loader test enumerates `pi-local.json`.
3. **Build paths and manifest.** Add Pi constants to `paths.ts`, `PI_TARGET_DIRS`, the `COMMITTED_TARGET_TREES` row, `buildPiManifest` (`package.json` with `name`, `version`, `keywords: ["pi-package"]`, `pi: { skills: ["./skills"] }`). **AC**: `scripts/lib/build/pi-build.test.ts` asserts the manifest keys and that `PI_TARGET_DIRS` is tracked-detected by `isTargetTracked`.
4. **Compile and finalize.** Add `compilePiTarget(buildPi)` reusing `compileAgentPluginsSkillTree` + `finalizePiBundle` + `writeGeminiManifest`-style write, gate on git tracking in `clean.ts`/`build.ts`, add Pi root to `ISOLATED_BUNDLE_ROOTS`. **AC**: `bun run build` emits `plugins/blackhole-pi/{package.json,skills/blackhole/SKILL.md,skills/blackhole/references/}` and a second `bun run build` yields no git diff.
5. **Shape and citation validation.** Add `piTreeErrors` (manifest keys, required skill files, no `agents/`, `rules/`, `.claude-plugin`) in `tree-shape.ts`, `pi-build.check.ts` calling it plus `pluginRuntimeErrors` with `forbiddenCitationPrefix: 'plugins/blackhole-pi/'`, and register the tree in `agent-dir-citations.check.ts` and `build-input-dirs.check.ts`; add the check id row in `src/references/blackhole-vcodes.md`. **AC**: `tree-shape.test.ts` covers one passing tree and one failing tree per error class; `bun run verify` reports the Pi check passing, and fails when a file is removed from the tree.
6. **Docs.** Update `README.md`, `documentation/architecture.md`, `src/references/run-context.md` and the `--host` usage lines. **AC**: `bun run verify` passes `tree-registry.check.ts` (V-TREE-01) and no stale `claude|cursor|antigravity|grokbot|unharnessed|generic` literal remains (`grep -rn "grokbot|unharnessed|generic" scripts src --include=*.ts --include=*.md` over scripts/ and src/ shows each occurrence also lists `pi`; no exemptions).
7. **Regenerate.** `bun run build`, commit generated trees. **AC**: `git status --porcelain` clean after a second `bun run build`.

## Test Notes
Per CI-first verification, run only the focused specs above locally (single file, one at a time); the full `bun run verify` runs in CI.

## Threat / UI screens
`route.security_review_required=false` and `route.ui=false`: threat escalation and UI Interpretation Gate are inert.

## Implementation Deviations
- **Pi tree builds unconditionally** (plan step 4 asked to gate it on git tracking). The tracked-target gate only builds a tree that is already tracked, so it cannot create the first `plugins/blackhole-pi/` tree; the tree is a committed target in `COMMITTED_TARGET_TREES` and is cleaned and rebuilt on every `bun run build`, like the Claude marketplace bundle and the minimal tree. `compilePiTarget` therefore takes no flag, and `determineBuildTargets` keeps its shape.
- **Pi is selected only by `--host pi`.** Pi publishes no environment marker for its child processes (`PI_CODING_AGENT_DIR` is a user-set directory override), so env auto-detection was removed; `detectPriority` 45 places it after `grokbot` and before `generic`.
- **`finalizeAgentPluginsBundle` is reused** instead of a `finalizePiBundle` sibling: the install-root note is identical for the same `skills/blackhole/SKILL.md` depth.

