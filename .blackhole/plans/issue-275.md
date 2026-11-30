---
issue: 275
track: quick
task_type: test
size: xs
priority: 63
base_commit: 825aebd
touch_paths:
  - scripts/release.ts
  - tests/**
schema_baseline: none — no public API/schema/config-key change
docs_impact: None — internal script change, no consumer/companion doc surface
---

# Plan — issue #275

## Approach
Apply the CONFIRMED kaizen fix direction from the issue body verbatim. Minimal-scope change.

## Acceptance Criteria
- Export `normalizeTag`; add release.test.ts cases: valid v1.2.3, missing v, extra segment (v1.2.3.4), non-numeric, v1.2 → each asserts accept/reject (process.exit mocked).

## Touch-Paths (V-SCOPE-02 baseline)
- scripts/release.ts
- tests/**
