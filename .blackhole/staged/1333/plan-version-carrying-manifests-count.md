---
type: plan
summary: "Replace the stale 'all 5 version-carrying manifests' wording in the protocol and hooks README with a citation of VERSIONED_MANIFESTS"
status: current
review_trigger: "on file change"
created: 2026-11-23
last_updated: 2026-11-23
---
# Plan - Issue #1333

## Objective
Remove the stale literal "5" from the two live sources that say `bun run build` regenerates "all 5 version-carrying manifests". `VERSIONED_MANIFESTS` (`scripts/lib/build/manifests.ts:104`) is the registry and now lists 7. Reword to cite the registry instead of a count so it cannot drift again. Pareto: gain=4 effort=1 priority=40.

## Touch-Paths
- `src/references/blackhole-protocol.md` (line 93, plugin-cache refresh path)
- `templates/hooks/pretooluse/README.md` (line 31, Refresh path step 2)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Not touched: `scripts/release.ts` (already fixed by PR #1331), `src/references/audits/29-plugin-cache-version-bump-audit.md` and `src/references/merge-conflict-protocol.md` (already count-free), historical ADRs/plans (issue says they may stay).

## Documentation Impact
None — the two Touch-Paths are the documentation; no companion file, ADR or INDEX row changes. No new `documentation/` file is created (search-before-write: not applicable).

## Task Steps
1. In `src/references/blackhole-protocol.md`, replace "regenerates all 5 version-carrying manifests" with "regenerates every version-carrying manifest listed in `VERSIONED_MANIFESTS`, `scripts/lib/build/manifests.ts`". **AC**: `grep -n "all 5 version-carrying" src/references/blackhole-protocol.md` returns nothing (scope: that file, no exemptions), and the line cites `VERSIONED_MANIFESTS`.
2. In `templates/hooks/pretooluse/README.md`, apply the same rewording to Refresh path step 2. **AC**: `grep -n "5 version-carrying" templates/hooks/pretooluse/README.md` returns nothing and the line cites `VERSIONED_MANIFESTS`.
3. Run `bun run build` to regenerate the compiled copies (`.claude/`, `.cursor/`, `skills/`, `references/`, `codex-skills/`, `plugins/`, `.agents/build/`). **AC**: `grep -rn "all 5 version-carrying" src templates .claude skills references codex-skills plugins .agents/build` returns nothing, and `git status` shows only generated copies of those two sources changed. Per `ci-first-verification.md` the full build/verify is CI's job; a worker may run only the scoped build it needs.
4. `templates/hooks/pretooluse/README.md` is under `templates/hooks/**`, so `V-PLUGIN-01` (audit 29, trigger: any path under `templates/hooks/**`) fires: bump `package.json`'s `version` (patch) and rerun `bun run build` in the same diff. **AC**: the diff contains a `package.json` `version` change and the regenerated version-carrying manifests agree with it.

## Quality Gate Results
Quick Track: no `## Critical Files` or `## Execution Strategy & Stop Conditions` section, so `critical_files_exist` and `mitigation_concrete` are not applicable; `plan-quality-gate.ts` is Standard-only and was not run. touch_paths_declared: PASS. No schema changes.
