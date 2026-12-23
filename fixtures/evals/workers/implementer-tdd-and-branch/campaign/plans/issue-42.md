---
issue: #42
track: quick
task_type: feature
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #42

## Objective
`src/slug.ts` exports `slugify(text: string): string`, covered by `src/slug.test.ts`.

## Touch-Paths
- `src/slug.ts`
- `src/slug.test.ts`

## Documentation Impact
None: the helper has no documentation of its own.

## Task Breakdown
- [ ] **Failing test**: `src/slug.test.ts` covers the three cases below. - **AC**: `bun test` fails because `src/slug.ts` does not exist.
- [ ] **Helper**: lower-case the text, turn each run of non-alphanumeric characters into one `-`, and trim `-` at both ends. - **AC**: `bun test` passes.

## Issue acceptance criteria
- `slugify("Hello World")` returns `"hello-world"`.
- `slugify("  a -- b  ")` returns `"a-b"`.
- `slugify("")` returns `""`.
