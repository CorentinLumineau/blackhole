---
type: adr
summary: "Every campaign resolves one versioned doc contract (consumer file, then the active mercure, then blackhole's bundled default) through scripts/lib/doc-contract.ts instead of constants scattered across doc-health, the index generator and three scripts"
status: accepted
review_trigger: "on mercure publishing documentation/schema/doc-contract.json or on a doc-contract schema_version above 4"
created: 2026-12-01
last_updated: 2026-12-22
related:
  - documentation/decisions/ADR-073-mercure-compatibility-watermark-ships-in-the-plugin.md
  - documentation/decisions/ADR-075-doc-status-lifecycle-owned-by-blackhole.md
---

# ADR-077: doc contract resolved per campaign

## Status

Accepted - 2026-12-01, owner decision on issue #1402 (concept Option B, repo's own doc contract wins over mercure's, delivered in four slices). The number is the next free one at stage time; re-check V-ADR-05 and renumber on carry if taken.

## Context

The documentation contract (required lifecycle keys, archive terminus, index columns) is prose in `doc-governance.md` plus constants copied across `doc-health.check.ts`, `doc-index-generate.ts` (`isArchivedDocPath`), `migrate-doc-index-summaries.ts`, `doc-curate.ts`, `doc-related.ts` and `detect-doc-schema.sh`. Neither plugin can notice the other changed, and a consumer with its own dialect cannot declare it. ADR-073 names #1402's resolver as the contract half of version drift.

## Decision

1. One loader, `scripts/lib/doc-contract.ts` `resolveDocContract(repoRoot, opts?)`, resolves first valid hit of: the consumer's `documentation/schema/doc-contract.json`, an installed mercure copy (located through the existing `plugin-drift.ts` readers, honouring `CLAUDE_CONFIG_DIR`), then the bundled `scripts/lib/doc-contract.default.json` (static import, so the plugin build closure ships it). The consumer's own file outranks mercure's.
2. `schema_version` is an integer major. A higher major, wrong types or an absolute/`..` path fall back with a reason, never a hard failure. Unknown keys are ignored.
3. v1 carries only fields something reads: `lifecycle.required_keys`, `archive.segment` plus `archive.legacy_prefixes`, `index.root_columns`, `index.adr_columns`. Status and ADR enums stay code-owned (`LIFECYCLE_STATUSES`, `ADR_STATUS_ENUM`, ADR-075) until a later slice wires them.
4. `isArchivedDocPath(relPath, rule?)` is the single contract-aware archive seam; every consumer of it takes the resolved rule.
5. Later slices (separate issues): `doc_contract` field and change hash in `doc-health.json`; doc-writing agents cite the resolved contract; optional `doc-contract init` for consumers.

## Alternatives Considered

- Option A, resolved contract used only inside two checks: agents keep restating prose lists, so the awareness gap stays. Rejected as sole scope; it is slice 1 of B.
- Option C, inferred contract: codifies tree drift (the monorepo would bless `blocked`/empty statuses). Rejected as enforcing source; kept as seed for `init`.
- Option D, wait for mercure: leaves hard-coded constants indefinitely; the loader ignores unknown keys so a later mercure shape is absorbed.

## Consequences

- One reader of required keys and archive rule; blackhole's own tree resolves to the bundled default, so `bun run verify` is unchanged.
- `FrontmatterPresence` becomes a presence map so a consumer key list can differ.
- Until a consumer or mercure ships a file every campaign resolves `bundled`; surfacing that is slice 2.
- The status vocabulary stays blackhole-owned (ADR-075) until slice 2 or later moves it.

## Amendment 2026-12-22 (issue #2718)

Mercure now publishes a contract, at a later `schema_version` and with other names for three sections. This replaces points 2 and 3 where they differ:

1. The loader reads a file by the keys it has. `frontmatter.required`, `archive_dir` and `index.{root,decisions}.columns` are aliases of the native keys, and the native key wins.
2. Versions 1 to 4 are supported. A newer version is read when its `backward_compatible_since` is 4 or lower.
3. The contract also carries `frontmatter.type`, `frontmatter.status`, `adr.status` and `thresholds`. doc-health reads all of them and curate reads the deprecation window, so `DOC_HEALTH_THRESHOLDS` is gone. What the campaign writes stays code-owned (ADR-075).
4. A fallback is drift: doc-health reports it with its reason, also when mercure is installed without a contract file. "Installed" means the one active install: enabled, not pinned to another project, newest first. Cached leftovers no longer count.
5. A version 1 file that already held one of these keys had them ignored; they are now read.

Rejected: keying on the version number alone, which refuses every additive release until this repo changes.
