---
issue: 282
track: quick
task_type: bugfix
size: xs
priority: 30
base_commit: 825aebd
touch_paths:
  - scripts/install-hook.sh
schema_baseline: none — no public API/schema/config-key change
docs_impact: None — internal script change, no consumer/companion doc surface
---

# Plan — issue #282

## Approach
Apply the CONFIRMED kaizen fix direction from the issue body verbatim. Minimal-scope change.

## Acceptance Criteria
- Delete the redundant `bun run build --gemini` line (line 18); line 17 plain build remains; hook still functions.

## Touch-Paths (V-SCOPE-02 baseline)
- scripts/install-hook.sh
