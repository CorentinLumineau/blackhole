---
issue: 280
track: quick
task_type: refactor
size: m
priority: 36
base_commit: 825aebd
touch_paths:
  - scripts/lib/fs.ts
  - scripts/review-aggregate.ts
  - scripts/validate-worker-json.ts
  - scripts/forge-scope.ts
  - scripts/campaign-status.ts
  - scripts/doctor.ts
  - scripts/project-identity.ts
  - scripts/tree-shape.ts
  - scripts/release.ts
  - scripts/campaign-resume-signal.ts
  - tests/**
schema_baseline: none — no public API/schema/config-key change
docs_impact: None — internal script change, no consumer/companion doc surface
---

# Plan — issue #280

## Approach
Apply the CONFIRMED kaizen fix direction from the issue body verbatim. Minimal-scope change.

## Acceptance Criteria
- Add `readJsonFile(path,label)` to scripts/lib/fs.ts; swap ~9 call sites; delete the 2 duplicate local helpers; add unit test for readJsonFile (valid parse, labeled error on malformed); all suites green.

## Touch-Paths (V-SCOPE-02 baseline)
- scripts/lib/fs.ts
- scripts/review-aggregate.ts
- scripts/validate-worker-json.ts
- scripts/forge-scope.ts
- scripts/campaign-status.ts
- scripts/doctor.ts
- scripts/project-identity.ts
- scripts/tree-shape.ts
- scripts/release.ts
- scripts/campaign-resume-signal.ts
- tests/**
