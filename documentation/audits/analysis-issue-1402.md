---
type: analysis
summary: "Evidence pass for issue 1402: every consumer of the archive predicate and lifecycle key list, how the plugin build ships a bundled JSON, and which installed-plugin helpers the mercure locator must reuse"
status: current
review_trigger: "on issue-close #1402"
created: 2026-12-01
last_updated: 2026-12-01
---

# Analysis - issue #1402 (slice 1)

Base `a38f07f56`.

## Archive predicate consumers

`isArchivedDocPath` (`scripts/lib/doc-index-generate.ts:32`, any `_archive` segment or legacy `milestones/_archived/`) is called at `doc-index-generate.ts:36`, `doc-health.check.ts:51,144,182`, `doc-curate.ts:49`, `doc-related.ts:73` and `migrate-doc-index-summaries.ts:22`. A one-string `archive_dir` cannot express it; the contract models `segment` plus `legacy_prefixes`.

## Lifecycle key list

`FrontmatterPresence` (`doc-health.check.ts:30-37`) has five fixed booleans tied to `LIFECYCLE_KEYS` (`:41`); cases at `scripts/verify.doc-health.test.ts:57-128` consume it.

## Shipping

`runtimeScriptClosure` (`scripts/lib/build/claude-plugin-runtime.ts:50,65-93`) follows relative `from`/`import` specifiers and `resolveImport` accepts an existing `.json` path, so a static JSON import ships; a runtime `readJsonFile` of a sibling does not (precedent: `slop-citation-vectors.json`).

## Installed mercure

`readInstalledPluginRows` and `listCachedVersions` (`scripts/lib/plugin-drift.ts:20,75`) already locate installs; the config dir is `CLAUDE_CONFIG_DIR` else `~/.claude` (`rate-limit-cache.ts:30`). Mercure 9.18.0 ships no `schema/` file, so that candidate stays dormant.

## Dependencies

#1405 depends on #1402; ADR-073 and #1406's plan expect `resolveDocContract` from #1402.
