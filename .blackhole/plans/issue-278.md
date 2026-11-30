---
issue: 278
track: quick
task_type: test
size: s
priority: 40
base_commit: 825aebd
touch_paths:
  - scripts/validate-worker-json.ts
  - tests/**
schema_baseline: none — no public API/schema/config-key change
docs_impact: None — internal script change, no consumer/companion doc surface
---

# Plan — issue #278

## Approach
Apply the CONFIRMED kaizen fix direction from the issue body verbatim. Minimal-scope change.

## Acceptance Criteria
- Unit-test `readTranscriptTail` (tail boundary, missing file→null) and `extractFromHookInput` (summary path, fallback path, throw path).

## Touch-Paths (V-SCOPE-02 baseline)
- scripts/validate-worker-json.ts
- tests/**
