---
type: plan
summary: "Route every producer prompt's staging-manifest write through stage-manifest.ts and pin it with a verify check (issue #2035)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2035"
created: 2026-12-07
last_updated: 2026-12-07
related: [documentation/plans/plan-discovery-planners-declare-staged-artifacts-in-plan-prose-but-never-write-manife.md]
---

# Plan - Issue #2035

## Objective
Stop the staging manifest from ever being authored as a bare JSON array: every producer prompt must route manifest writes through `scripts/stage-manifest.ts append` (the sole writer, `blackhole-state.md` § Staging), and a verify check must fail when a producer prompt permits a hand-written or bare-array manifest. Pareto: gain 7, effort 3, priority 56 (>= 30).

Finding: `planner.md` and `investigator.md` already name `stage-manifest.ts append`; `gate-modules/11-promote-review-artifact.md` (implementer review staging) still says "append one manifest entry" with no writer, and no prompt states that hand-writing `manifest.json` is forbidden, nor does any check pin the writer.

## Touch-Paths
- `src/agents/planner.md`
- `src/references/gate-modules/11-promote-review-artifact.md`
- `scripts/checks/staging-schema.check.ts`
- `scripts/verify.staging-schema.test.ts`
- `scripts/lib/staging-writer-violations.ts` (new; Scope Amendment 2026-12-07, review round 1, F-01405: holds `findManifestWriterViolations`, its regexes and scanned-source list so `staging-schema.check.ts` stays under its 218-LOC file budget)

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
None — prompt wording and a verify check only; `blackhole-state.md` § Staging already documents `stage-manifest.ts` as the sole writer and the object shape (no edit needed).

## Task Steps
1. Write failing tests first in `scripts/verify.staging-schema.test.ts` for a new pure helper `findManifestWriterViolations(content, source)`: flags (a) a line instructing to append/write a manifest entry in a producer prompt whose paragraph never names `stage-manifest.ts`, (b) a shell redirect or heredoc into `manifest.json`, (c) a fenced JSON example for the manifest whose top level is `[`. Include one compliant fixture (object form, writer named) and one fixture per violation.
2. Implement the helper in `scripts/checks/staging-schema.check.ts` and add `checkManifestWriter` (id `V-STAGE-04`, same check-id style as V-STAGE-01..03, no new `blackhole-vcodes.md` row) to `runChecks`. Scan `readPlannerWithTracks()`, `readComposedAgentDoc` of investigator and implementer, and `src/references/gate-modules/11-promote-review-artifact.md`. Do not scan `blackhole-state.md`: its example is the object form and is covered by V-STAGE-01.
3. `src/agents/planner.md` Step 7 item 3 and Step 4: add one sentence — never author or edit `manifest.json` by hand or with a redirect; a bare array or an entry without `declared_at` is refused by `route-artifacts.ts --phase dispatch` and parks the issue.
4. `src/references/gate-modules/11-promote-review-artifact.md` Stage bullet: name the writer — append via `bun run --cwd <abs repo-root> scripts/stage-manifest.ts append --manifest <abs repo-root>/.blackhole/staged/<issue>/manifest.json --issue <N> --entry-json '<entry json>'`, mirroring `planner.md` Step 7.
5. Run `bun run build` to regenerate dist trees; run only the one focused spec (`verify.staging-schema.test.ts`) locally via `with-test-lock`; leave the full suite to CI.

## Sprint Contract
- **AC1**: planner (and every other producer prompt) writes the manifest only through `stage-manifest.ts`; `findManifestWriterViolations` over the live `src/agents/planner.md` composed with its tracks, `investigator.md`, `implementer.md` and gate-module 11 returns `[]`.
- **AC2**: `verify.staging-schema.test.ts` has a test that fails (red before green) when a producer prompt fixture shows a bare-array manifest example, a redirect into `manifest.json`, or an append instruction with no `stage-manifest.ts` reference; verified by temporarily reverting step 4 and seeing `V-STAGE-04` fail on gate-module 11.
- No file outside Touch-Paths modified.

## Task Breakdown
- [ ] **TDD Baseline**: run `verify.staging-schema.test.ts` before edits. — **AC**: pass count quoted.
- [ ] **Write failing tests** (step 1). — **AC**: new tests fail for the expected reason before implementation.
- [ ] **Implement check + prompt edits** (steps 2-4). — **AC**: new tests pass; `V-STAGE-04` ok on the live tree; no file outside Touch-Paths modified.
- [ ] **Verify integrity** (step 5). — **AC**: build clean, focused spec green, lint/typecheck of changed files clean, quoted; CI green on pushed head.

