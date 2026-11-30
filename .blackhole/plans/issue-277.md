---
issue: 277
track: quick
task_type: refactor
size: m
priority: 42
base_commit: 825aebd
touch_paths:
  - scripts/build.ts
  - tests/**
schema_baseline: none — no public API/schema/config-key change
docs_impact: None — internal script change, no consumer/companion doc surface
---

# Plan — issue #277

## Approach
Apply the CONFIRMED kaizen fix direction from the issue body verbatim. Minimal-scope change.

## Acceptance Criteria
- Extract one named function per `// N. Compile Target X` section; `main()` becomes a thin sequencer; build.test.ts passes unmodified; `bun run build` output byte-identical.

## Touch-Paths (V-SCOPE-02 baseline)
- scripts/build.ts
- tests/**
