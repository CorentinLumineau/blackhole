---
issue: 274
track: quick
task_type: bugfix
size: xs
priority: 54
base_commit: 825aebd
touch_paths:
  - scripts/lib/fs.ts
  - tests/**
schema_baseline: none — no public API/schema/config-key change
docs_impact: None — internal script change, no consumer/companion doc surface
---

# Plan — issue #274

## Approach
Apply the CONFIRMED kaizen fix direction from the issue body verbatim. Minimal-scope change.

## Acceptance Criteria
- `walkFilesAbs` skips a dangling symlink instead of throwing ENOENT; failing test (broken symlink in temp tree) goes green; existing walk behavior unchanged.

## Touch-Paths (V-SCOPE-02 baseline)
- scripts/lib/fs.ts
- tests/**
