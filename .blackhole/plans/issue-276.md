---
issue: 276
track: quick
task_type: bugfix
size: xs
priority: 45
base_commit: 825aebd
touch_paths:
  - scripts/forge-deps.ts
  - tests/**
schema_baseline: none — no public API/schema/config-key change
docs_impact: None — internal script change, no consumer/companion doc surface
---

# Plan — issue #276

## Approach
Apply the CONFIRMED kaizen fix direction from the issue body verbatim. Minimal-scope change.

## Acceptance Criteria
- `mergeDependsIntoBody` preserves non-dependency prose under `## Dependencies`; failing test (prose + dep line, changed dep set) goes green; dep lines still updated.

## Touch-Paths (V-SCOPE-02 baseline)
- scripts/forge-deps.ts
- tests/**
