---
issue: 281
track: quick
task_type: refactor
size: s
priority: 32
base_commit: 825aebd
touch_paths:
  - scripts/campaign-status.ts
  - tests/**
schema_baseline: none — no public API/schema/config-key change
docs_impact: None — internal script change, no consumer/companion doc surface
---

# Plan — issue #281

## Approach
Apply the CONFIRMED kaizen fix direction from the issue body verbatim. Minimal-scope change.

## Acceptance Criteria
- Extract one `render<Section>Section()` helper per dashboard section; `formatDashboard` becomes a thin composer under complexity 10; existing dashboard output unchanged (campaign-status tests pass).

## Touch-Paths (V-SCOPE-02 baseline)
- scripts/campaign-status.ts
- tests/**
