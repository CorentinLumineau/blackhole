---
type: plan
summary: "One isSourceFile helper in check-common.ts for the seven source-file filters, with the new-file pairing check covering JavaScript and TypeScript module extensions again"
status: archived
outcome: implemented
review_trigger: on issue-close #3910
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3910"
track: quick
---

# Plan - Issue #3910

## Objective
Replace the seven hand-written "source file, not a test" filters with one `isSourceFile(file, extensions = ['.ts'])` in `scripts/lib/check-common.ts`, and make the new-file test-pairing check report a new `.cjs`, `.mjs`, `.js`, `.jsx`, `.tsx`, `.mts` or `.cts` file that has no test again.

Extension decision: the helper defaults to `.ts`; only the pairing check passes the wider set. The helper leaves out `.test.<ext>` files and TypeScript declaration files (`.d.ts`, `.d.mts`, `.d.cts`). For the six `.ts`-only sites the result must not change.

## Touch-Paths
- `scripts/lib/check-common.ts`
- `scripts/lib/check-common.test.ts`
- `scripts/checks/git-network-guard.check.ts`
- `scripts/checks/vocabulary.check.ts`
- `scripts/checks/forge-adapter-routing.check.ts`
- `scripts/checks/read-json-file.check.ts`
- `scripts/checks/write-json-atomic.check.ts`
- `scripts/checks/new-file-test-pairing.check.ts`
- `scripts/lib/e2e/coverage.ts`
- `scripts/verify.new-file-test-pairing.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Not touched: `scripts/lib/release-cadence-issue.cjs` (the issue cites it as an existing source and test pair; read only).

## Documentation Impact
None: the helper is internal, and `src/references/audits/02-tdd-testing-baselines.md`, which describes the pairing backstop, names no extension.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run the tests in Check scope before any edit. **AC**: pass and fail counts quoted in the completion evidence.
- [ ] **Confirm the stricter filter changes nothing**: list tracked `.d.ts` files in the directories the six `.ts` sites scan. **AC**: `git ls-files 'scripts/*.d.ts'` prints nothing.
- [ ] **Add the shared helper with one table test**: `isSourceFile` in `check-common.ts`. **AC**: a table test in `scripts/lib/check-common.test.ts` covers the default, each wider extension, test files and declaration files, and passes.
- [ ] **Use it at the seven sites**: the five checks, `coverage.ts` and the pairing check (scope: these seven files, no exemptions). **AC**: each of the seven files imports `isSourceFile` from `check-common.ts`, and `bun run verify` reports the same results as at baseline.
- [ ] **Widen the pairing check**: pass the eight extensions, and strip the source's own extension when building the co-located test path. **AC**: in `scripts/verify.new-file-test-pairing.test.ts`, a new file of each of the seven non-`.ts` extensions without a test is reported, and one with a co-located `<stem>.test.ts` is not.
- [ ] **Do not report a file that has a test of its own extension**: a co-located `<stem>.test.<ext>`, where `<ext>` is the source's extension, also pairs it, so that widening the sources adds no false report (for example `x.tsx` with `x.test.tsx`). The derived directory convention stays based on `.test.ts`. **AC**: a test in `scripts/verify.new-file-test-pairing.test.ts` shows `x.tsx` with `x.test.tsx` and `x.js` with `x.test.js` are not reported.
- [ ] **Verify Integrity**: rebuild the dist trees, run tests and lint. **AC**: tests in Check scope green, lint clean and `bun run build` leaves no uncommitted drift, all quoted.
