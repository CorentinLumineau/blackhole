---
issue: 1675
track: quick
task_type: feature
plan_base_commit: 9c70559eda3b54e286ded9e36e86473016114305
---
# Plan: release cadence cuts every 3 merged PRs

## Objective
`CADENCE_THRESHOLD` is 3: the Verify-completion trigger cuts a release once 3 PRs merged since the last tag. Tests, runbook, AGENTS.md, README, the cursor rule and ADR-063 say 3. The 2-hourly backstop cron, the kill switch and `.github/workflows/**` are unchanged.

## Touch-Paths
- `scripts/lib/release-cadence.ts` (line 4, the constant)
- `scripts/lib/release-cadence.test.ts` (line 37-38 title and value)
- `scripts/release-cadence.test.ts` (line 463 regex literal; the `workflow not.toMatch(/\b10\b/)` at 461 stays)
- `documentation/runbooks/release-cadence.md` (summary line 3, line 12, line 78, line 144)
- `documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md` (THRESHOLD row ~240, Q5 ~445)
- `documentation/decisions/ADR-060-cadence-primary-release-policy.md` (line 52 "10 merged PRs"; add a dated amendment line)
- `AGENTS.md` (line 61), `README.md` (line 245), `.cursor/rules/release-milestone-governance.mdc` (lines 18, 44)
- `documentation/INDEX.md` (row for the runbook, line ~294: summary must mirror the runbook frontmatter)
- Not touched: `.github/workflows/**`, `src/**` (grep found no threshold number there, so no `bun run build`; CI runs it anyway), `contributor-contract.json` (absent in this repo; no owner-gated path is touched).

## Documentation Impact
Runbook, ADR-063, ADR-060, AGENTS.md, README, cursor rule and INDEX row are the consumers; all listed above. Historical plan files under `documentation/plans/` keep their text (point-in-time records).

## Codebase Conventions
- The constant stays the single source: no second threshold literal in the CLI or workflow (`scripts/release-cadence.test.ts` "single CADENCE_THRESHOLD constant" enforces it; that test pins the literal, so it is edited in lockstep).
- Tests reference `CADENCE_THRESHOLD` symbolically (`nPrs(CADENCE_THRESHOLD - 1)`, `+ 5`); with 3 they still hold (2 PRs below, 8 PRs above) so only the two literal pins change.
- Doc prose: runbook says "do not copy the number" yet repeats it; keep the runbook consistent with 3, do not add new copies. ADR-063 amendment follows the table row style: `3 (`CADENCE_THRESHOLD`, owner ruling 2026-11-29)`; leave the monorepo column at 20.
- INDEX rows mirror file frontmatter verbatim (V-DOC-GOV).
- Release-note fixtures that say "twenty"/"20 merged PRs" in tests are sample text, not pins: leave them.

## Task Steps
1. Test first: change `scripts/lib/release-cadence.test.ts` to `is the single exported constant 3` / `toBe(3)`, and `scripts/release-cadence.test.ts:463` to `/export const CADENCE_THRESHOLD = 3;/`.
   - **AC**: `bun test scripts/lib/release-cadence.test.ts` fails the threshold test before step 2.
2. `scripts/lib/release-cadence.ts`: `CADENCE_THRESHOLD = 3`.
   - **AC**: `bun test scripts/lib/release-cadence.test.ts` and `bun test scripts/release-cadence.test.ts` pass (run each as its own single-file command).
3. Update docs: replace every 10-as-threshold in the Touch-Paths docs with 3 (runbook "batch of 3 even if N>3", "below the 3-PR threshold", summary and INDEX row "every-3-merged-PR").
   - **AC**: `grep -nE "every-10|every 10|batch of 10|10-PR|threshold 10|10 merged" AGENTS.md README.md .cursor/rules/release-milestone-governance.mdc documentation/runbooks/release-cadence.md documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md documentation/decisions/ADR-060-cadence-primary-release-policy.md` returns only the ADR-063 historical sentence "7 PRs merged since v0.34.0, threshold 10" (a past incident, exemption). Sweep scope: those six files; exemption: that one line.
   - **AC**: ADR-060 line 23 / summary "every-20" (already stale) is reworded to point at `CADENCE_THRESHOLD` instead of a number, so the next change needs no sweep.
4. Cron and kill switch untouched.
   - **AC**: `git diff --stat -- .github/workflows` is empty; `grep -c RELEASE_CADENCE_ENABLED` unchanged in the runbook.
5. Verify: `bun run verify`.
   - **AC**: exits 0 (doc-index health and doc-governance checks included).

## Scope notes
Risk: a threshold of 3 means more tags and marketplace version bumps (plugin cache invalidation for consumers); that is the owner intent. `selectBatch` caps a batch at 3, so a backlog of N>3 drains one cut per run (workflow_run plus 2-hourly cron), per ADR-063 leftovers rule. No code change needed for that.

## Scope Amendments

- 2026-11-29 (widen, owner cohesive-PR rule): also close #1677 (ADR-060 summary and its decisions INDEX row), and reword the same threshold in `.github/rules/release-milestone-governance.mdc`, `.cursor/rules/release-milestone-governance.mdc` and `.claude/skills/prj-create-release/SKILL.md` (review round 2).

## Scope Amendment (owner reversal 2026-11-29)
The release cadence stays at 10 merged PRs; #1675 was closed not planned. PR #1676 is repurposed to close #1677 only: CADENCE_THRESHOLD is back to 10, docs name the constant, tests stay threshold-relative, the carried 3-PR plan is removed.
- 2026-11-29 (widen): `scripts/lib/release-policy.test.ts` batch-cut test made threshold-relative (`RELEASE_THRESHOLD`), found red in Protocol Conformance at the threshold change.
