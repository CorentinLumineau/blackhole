---
issue: 2310
type: plan
status: archived
outcome: implemented
summary: "Word a split parent's queue notes as a tracking issue so forge sync never releases it, with a pinning test"
review_trigger: "on issue-close #2310"
created: 2026-12-12
last_updated: 2026-12-12
---

# Plan - Issue #2310

## Objective
Make `src/references/issue-splitting.md` § Parent issue after split tell the orchestrator to word a split parent's queue `notes` so they contain `tracking issue`, citing `NEVER_RELEASE` (`scripts/lib/forge-sync.ts:102`) as the reason, and pin with a test that such an entry stays blocked through `syncQueue` when a `#N` in its notes has landed. Release rule itself is out of scope.

## Touch-Paths
- `src/references/issue-splitting.md` plus all generated dist trees per `scripts/lib/build/targets.ts`
- `scripts/lib/forge-sync.test.ts`

## Documentation Impact
None — the reference edit is the documentation change; no companion doc names the parent-notes wording.

## Task Steps
1. Test first (`forge-sync.test.ts`, next to the `never releases the note` block ~line 1316 and the test at ~1207): add a case where entry `8` is `blocked` with notes `tracking issue: in-repo children #7, #9` (shape of the real #2118 notes) and issue #7 is CLOSED plus PR #7 MERGED; assert via `sync(...)` that status stays `blocked`, notes unchanged, `r.rechecked` is `[]`. Existing test at ~1207 only covers closed issues with bare notes, not a landed PR with a trailing child list.
2. Edit § Parent issue after split: add a bullet that the parent's queue `notes` must contain the phrase `tracking issue` (e.g. `tracking issue: children #A, #B`), because `forge-sync.ts` releases a blocked entry once every `#N` in its notes landed (`blockersOf`) unless `NEVER_RELEASE` matches, and `tracking issue` is a member; a range like `#2300-#2306` parses only its first `#N`, so without the phrase the parent is released early (#2118, #2137).
3. `bun run build`, then `bun run verify`.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run `bun test scripts/lib/forge-sync.test.ts`. — **AC**: pass counts quoted in completion evidence.
- [ ] **Write Failing/Pinning Test**: add the tracking-issue + landed-`#N` test. — **AC**: `bun test scripts/lib/forge-sync.test.ts -t "tracking issue"` passes and fails when `tracking issue` is removed from `NEVER_RELEASE` locally (red check before reverting).
- [ ] **Edit reference**: add the bullet. — **AC**: `grep -n "tracking issue" src/references/issue-splitting.md` matches inside § Parent issue after split and the same bullet names `NEVER_RELEASE`.
- [ ] **Build and verify**: — **AC**: `bun run build` leaves mirrors regenerated in the diff and `bun run verify` exits 0, both quoted.

## Sprint Contract
Test + one reference bullet; no change to `scripts/lib/forge-sync.ts`. Pareto: gain 4, effort 1, priority 40 (>= 30).

## Touch-Paths Completeness Advisory
None: source reference plus its generated mirrors (covered by the targets.ts phrase) and one test.
