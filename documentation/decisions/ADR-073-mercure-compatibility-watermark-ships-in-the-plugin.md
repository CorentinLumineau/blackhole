---
type: adr
summary: "The mercure version blackhole was reviewed against ships inside the plugin (scripts/lib/mercure-compat.ts); run-context.ts warns on a newer installed mercure minor at every campaign start, the status page shows a row, and one deduplicated upstream issue per minor is filed on the plugin repo"
status: accepted
review_trigger: "on doc-contract schema_version landing (issue 1402) or on adding a second companion plugin"
created: 2026-11-30
last_updated: 2026-11-30
related:
  - documentation/decisions/ADR-013-mercure-parity-program.md
---

# ADR-073: mercure compatibility watermark ships in the plugin

## Status

Accepted - 2026-11-29, owner decision on issue #1406 (/blackhole decide round): concept option B plus one deduplicated upstream issue on drift. The number is the next free one at implement time; renumber on carry if taken.

## Context

Blackhole's record of the mercure it was reviewed against (`last_reviewed_mercure_version`, the snapshot's `mercure_version`) lives in `documentation/`, which never ships to consumer repos. The only parity check (`V-MPARITY-01/02`) is repo-local and advisory, so mercure 9.18.0 against a 9.16.1 review reached every campaign silently, usually as `V-INT-01` ambiguous fallbacks. The owner asked that the signal fire in all campaigns and that the plugin itself be aware.

## Decision

1. The reviewed-against fact is one constant in the shipped plugin, `scripts/lib/mercure-compat.ts`. `prj-mercure-sync` bumps it; the frontmatter field is retired.
2. `scripts/run-context.ts` compares it with the installed mercure (reusing `plugin-drift.ts` readers) and prints one `warn:` line when the installed `major.minor` is newer. The launch gate restates it. `run-context.json` carries `companions.mercure` and the status page shows it.
3. When unreviewed, the launch gate runs `scripts/mercure-drift-issue.ts`, which files one issue on the plugin repo per mercure minor, deduplicated by title, with no consumer data in the body, failing soft.
4. Absent mercure, unreadable manifest or unknown host is a silent skip; no exit code changes (ADR-013 standalone rule, agent-agnostic constraint).
5. The contract half (`schema_version`, #1402 loader) is a later one-call addition and outranks the version number once it lands.

Owner ruling recorded in `documentation/reference/product-principles.md`: compatibility awareness lives in the shipped plugin and surfaces in every campaign, never only in blackhole-repo checks.

## Alternatives Considered

- Repo-local `V-MPARITY-03` plus doctor `D-MERCURE-01` with a `{min, max}` range: runs only in the blackhole checkout, doctor WARNs are not restated at launch, a hand-bumped `max` is a third copy of the watermark. Rejected.
- Symptom-only (count `ambiguous` schema results): reports damage after the fact and cannot name the release to review. Rejected; its useful part arrives through the contract half.
- Filing the upstream issue from a consumer campaign was first set aside for cross-repo write risk; the owner chose it, so it is bounded: one issue per minor, body without consumer data, soft failure.

## Consequences

- Every campaign in every repo sees mercure drift on the launch screen; the maintainer is prompted to run `prj-mercure-sync` without an audit.
- One hand-maintained fact. A second companion later is a data entry, not new code.
- A consumer campaign may write one issue to the plugin repo; without auth or access it prints one line and moves on.
- The first run after merge warns for 9.18.0 until the sync is re-run, by design.
