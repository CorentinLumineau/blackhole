---
issue: "#1824"
track: quick
task_type: bugfix
---

# Plan - Issue #1824 (state-branch pull truncates files over 1 MiB)

## Root cause
`blobContent` in `scripts/lib/state-branch.ts` runs `spawnSync('git', ['cat-file','blob',spec])` without `maxBuffer` and ignores `result.error`; Bun returns status 0 with `error = ENOBUFS` and a cut stdout.

## Touch-Paths
- `scripts/lib/state-branch.ts`
- `scripts/lib/state-branch.test.ts`

## Tasks (failing test first)
1. Test: a state file of ~2 MiB on the state branch restores byte-for-byte via `pullState`. AC: red on current code, green after.
2. `blobContent` and the `git` helper pass an explicit `maxBuffer` (shared constant, e.g. 512 MiB) and throw when `result.error` is set. AC: test above green; a pull that cannot read a blob throws before writing any file.

## Codebase Conventions
Reuse the pattern #1240 used in the forge adapter for >1 MiB CLI output (check how it sets maxBuffer) — V-INT-02.

## Story Impact
None (plugin tooling).
