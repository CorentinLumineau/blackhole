---
issue: 1397
track: design
plan_base_commit: a0fa38a9be5390b18492166b844a4a2fdf977113
status: needs-approval
---
# Issue 1397 - owner for deprecated-to-archived doc curation

## Finding
Gap is real on main (a0fa38a9). Supersede/deprecate is owned (gate 06, gate 10, V-DOC-GOV-04). The deprecated-to-archived step has no owner: `doc-governance.md` calls it a "deliberate curate step" and names no agent; `hunt/docs.md` has heuristics 1-3 only (dangling row, unresolved supersedes, undisclosed reversal), no aging check. Detection of aged deprecated docs exists only as advisory signal (`doc-health.check.ts` findStaleDeprecatedDocs, `doc-health-signal.ts`). Not already resolved.

## Why owner decision
Two coupled choices the issue leaves open, and siblings #1396 (archive terminus dir: mercure `documentation/_archive/<orig path>` vs blackhole `documentation/milestones/_archived/`, generator exclusion in `doc-index-generate.ts`) and #1404 (status vocab / transition owner) are unresolved and constrain the same step. Implementing first would bake in a terminus path.

## Options
A. Native-only: add hunt heuristic 4 (deprecated past `DOC_HEALTH_THRESHOLDS.deprecationWindowDays`) in `hunt/docs.md`; a new `scripts/doc-archive.ts` performs the move + status flip + INDEX regeneration (logic in script, not prose); implementer task invokes it. Consequence: one code path, no mercure dependency; must pick terminus now (collides with #1396).
B. Delegate to mercure `/x-docs curate --apply` when installed, native fallback otherwise (issue's proposal). Consequence: two paths to keep consistent, mercure's terminus (`_archive/`) differs from blackhole's, index generator would re-index it as live unless excluded.
C. Detection only: heuristic 4 files issues; archival stays a manual owner step. Consequence: smallest, but terminus stays unreachable via campaign (gap persists).

Recommended: A, after #1396 fixes the terminus (adopt one dir, exclude it in the generator).

## Touch-Paths (for A, once approved)
src/references/hunt/docs.md, src/references/doc-governance.md, scripts/doc-archive.ts (+test), scripts/lib/doc-index-generate.ts (only if terminus changes), generated mirrors per scripts/lib/build/targets.ts. No change to implementer/reviewer token ceilings.
