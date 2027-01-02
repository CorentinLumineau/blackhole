---
type: plan
summary: "Resolve campaignDir before computing repoRoot in readDocCarry and readDocLifecycle (issue 4165)"
status: current
review_trigger: "on issue-close #4165"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: resolve `campaignDir` before deriving `repoRoot` in `readDocCarry` and `readDocLifecycle`

Issue #4165. `readDocCarry` and `readDocLifecycle` in `scripts/lib/campaign-status/collect.ts` computed `path.dirname(campaignDir)` without `path.resolve(campaignDir)`, so invoking `collectStatusReport`, `readDocCarry`, or `readDocLifecycle` with relative `campaignDir = "."` from inside `.blackhole/` resolved `repoRoot` to `.` (`.blackhole/`) instead of the repository root.

## Scope

- Update `readDocCarry` and `readDocLifecycle` in `scripts/lib/campaign-status/collect.ts` to compute `const repoRoot = path.dirname(path.resolve(campaignDir));` (matching `collectStatusReport`).
- Add falsifiable TDD unit tests in `scripts/lib/campaign-status/collect.test.ts` calling `readDocCarry`, `readDocLifecycle`, and `collectStatusReport` with `campaignDir = "."` from inside a temporary `<repo>/.blackhole` directory (restoring `process.chdir` in `finally`).
- Rebuild bundled plugin mirrors via `bun run build` and regenerate `documentation/INDEX.md`.
