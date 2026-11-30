---
type: plan
summary: "keep-awake identify maps a ps out-of-range pid rejection to gone, fixing the macOS-only test failure"
status: current
review_trigger: "on issue-close #1674"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan: keep-awake `identify` reads an out-of-range pid as gone

## Objective
`identifyWith` in `scripts/lib/campaign-status/keep-awake.ts` maps a `ps` rejection of an out-of-range pid (`ps: process id too large: 4194311`, macOS) to `{ state: 'gone' }`, so `scripts/lib/campaign-status/keep-awake.test.ts:350` passes on Darwin and Linux.

Root cause (reproduced: `ps -p 4194311 -o stat=` prints `ps: process id too large: 4194311`, exit 1): macOS `ps` validates the pid against its own maximum and answers on stderr, while `identifyWith` (keep-awake.ts line ~251) treats any stderr as a real failure (`unknown`). An out-of-range pid cannot name a live process, so `gone` is the correct semantics (issue AC 2). Changing only the test's pid would leave the production mapping wrong for a recorded hold whose pid is out of range on a different host.

## Touch-Paths
- `scripts/lib/campaign-status/keep-awake.ts` (`identifyWith`, lines ~239-253)
- `scripts/lib/campaign-status/keep-awake.test.ts` (new fake-`ps` test beside "a missing ps binary reads as unknown", line ~383; the existing line-350 assertion stays)
- Not touched: `src/**` (not a build source, no `bun run build` needed), `.github/workflows/**`; `contributor-contract.json` is absent in this repo, so no owner-gated path applies.

## Codebase Conventions
- `identifyWith(psBin)` is the seam: tests already drive it with a different binary path (`identifyWith(path.join(campaignDir(), 'no-such-ps'))`). A fake `ps` shell script written under `campaignDir()` follows that pattern, no mocking of internals.
- Match the macOS wording narrowly (`/process id too large/i`), never "any stderr" (a real `ps` failure must stay `unknown`, covered by the `ps failed: ` test).
- Comment once at the mapping site (V-DOC-05); no issue numbers in source comments (V-DOC-06).
- Tests use `bun:test`; run one file at a time.

## Task Steps
1. Test first: in `keep-awake.test.ts` add `test('a ps that rejects an out-of-range pid reads as gone')`: write an executable script in `campaignDir()` that prints `ps: process id too large: 4194311` to stderr and exits 1, call `identifyWith(script)(2 ** 22 + 7)`, expect `{ state: 'gone' }`. Add a sibling assertion that a script printing `ps: some other failure` to stderr still yields `unknown` with reason starting `ps failed: `.
   - **AC**: `bun test scripts/lib/campaign-status/keep-awake.test.ts` fails the new gone-test before step 2 (observed red), and the unrelated-stderr assertion already passes.
2. `keep-awake.ts` `identifyWith`: before the generic stderr branch, return `{ state: 'gone' }` when `ps.stderr` matches `/process id too large/i`; one-line comment stating that an out-of-range pid cannot be a live process.
   - **AC**: `bun test scripts/lib/campaign-status/keep-awake.test.ts` passes entirely, including line 350 ("identify reads a live process start time…") on this Darwin host.
3. Verify.
   - **AC**: `bun run verify` exits 0; the full `bun test` suite is not run locally (CI owns it).

## Quality Gate Results
- touch_paths_declared: PASS
- Quick Track: no `## Critical Files` or `## Execution Strategy & Stop Conditions` sections, so those checks are inert.
