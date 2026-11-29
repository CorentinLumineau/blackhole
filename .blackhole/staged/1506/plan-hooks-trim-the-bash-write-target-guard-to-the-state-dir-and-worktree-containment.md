---
type: plan
summary: "Issue #1506 is moot: ADR-065 deleted every blocking PreToolUse guard including bash-write-target-guard.js, so there is nothing to trim; close as superseded"
status: current
review_trigger: "on issue-close #1506"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan - Issue #1506

## Objective
Trim `bash-write-target-guard.js` to the state-dir and worktree-containment core (Follow-up A of ADR-060/#1496 design pass). Outcome: the issue is moot. ADR-065 (issue #1644, PR #1647, 2026-11-26) deleted every blocking PreToolUse guard, including this file, so there is nothing to trim. Close #1506 as superseded; no code change.

## Evidence (verified at origin/main 9ddde441daacb5ad01a0c65adc3cafa8a97e1f86)
- `git ls-files | grep -i bash-write-target-guard` lists only documentation; `templates/hooks/` holds `README.md`, `subagent-stop-*.json` and `pretooluse/patterns/file-patterns.json` (data only).
- `git grep evaluateBashWriteTargets|readAssignedWorktreeRoot|isUnderRoot` finds no code outside documentation.
- ADR-065 Alternatives Considered names this exact option ("Keep ADR-061 keep rows, trim the Bash write-target guard (its follow-ups A/B)") and rejects it: trimming does not remove the parser-defect class. Decision 1 registers no deny-capable PreToolUse hook in any harness build.
- The containment risks the issue wanted kept (state-dir wipe, worktree escape) map to non-hook gates in ADR-065 decision 5: `scripts/lib/state-write-guard.ts` plus the archive snapshot, one worktree per worker, reviewer V-SCOPE-02, CI `bun run verify`.
- `scripts/checks/hooks.check.ts` fails the build if a PreToolUse hook or a retired validator script returns.
- The fallback fix #1495 asked for is CLOSED and equally void.

## Touch-Paths
None. No source, test or ADR edit; ADR-065 already records the supersession.

## Documentation Impact
None - ADR-065 documents the removal. Durable plan body is staged so the disposition is traceable.

## Codebase Conventions
- Hook policy SSOT: ADR-065 and `scripts/checks/hooks.check.ts`; do not reintroduce a deny-capable PreToolUse hook.
- Residual state-tamper risk is Accepted (detect + recover) in ADR-065; a new gate needs its own issue and design (V-YAGNI-01).

## Task Steps
1. Close #1506 with a comment citing ADR-065 and #1644 (disposition `close`, premise removed). Orchestrator-owned forge write; the planner performs none.
   - **AC**: `gh issue view 1506 -R CorentinLumineau/blackhole --json state` returns `CLOSED`; the closing comment links ADR-065.
2. Implementer carry step: carry the staged plan body into `documentation/plans/` only if the route reaches implement.
   - **AC**: `bun run verify` passes with the plan file present; the INDEX row is regenerated from its `summary:` frontmatter.

## Sprint Contract
Done when #1506 is closed as superseded by ADR-065 and the staged plan is carried; zero source diff.
