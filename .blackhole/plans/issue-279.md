---
issue: 279
track: quick
task_type: test
size: s
priority: 40
base_commit: 825aebd
touch_paths:
  - scripts/checks/core.check.ts
  - tests/**
schema_baseline: none — no public API/schema/config-key change
docs_impact: None — internal script change, no consumer/companion doc surface
---

# Plan — issue #279

## Approach
Apply the CONFIRMED kaizen fix direction from the issue body verbatim. Minimal-scope change.

## Acceptance Criteria
- Extract per-fixture validators to exported pure fns (or add fixture-shape tests); unit test asserts checkFixtures fails on a deliberately malformed fixture and passes on valid.

## Touch-Paths (V-SCOPE-02 baseline)
- scripts/checks/core.check.ts
- tests/**
