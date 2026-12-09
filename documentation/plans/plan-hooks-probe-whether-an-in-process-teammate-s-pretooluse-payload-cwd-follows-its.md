---
type: plan
summary: "Issue #1642 is moot: ADR-065 removed the PreToolUse guards and the ADR-064 cwd discriminator, so there is nothing to probe; close as superseded"
status: archived
outcome: implemented
review_trigger: "on issue-close #1642"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan - Issue #1642

## Objective
Settle whether an in-process teammate's PreToolUse `cwd` follows its own `cd`. Outcome: the question is moot. ADR-065 (issue #1644, closed 2026-11-26) deleted every blocking PreToolUse guard, including the ADR-064 `isOrchestratorCaller` discriminator this issue probes, so no state-dir write grant exists to leak. No probe and no code change; close #1642 as superseded.

## Evidence (verified at origin/main 4fe34d244b3fc2ccbd33ff30397711d1e15361d1)
- ADR-064 frontmatter `status: superseded`, `superseded_by: ADR-065`; its Post-acceptance amendment (2026-11-26, issue #1644) already records the deletion of the guards and trust rules.
- ADR-065 Context names this very issue (#1642, "unverified assumption about how Claude Code reports agent_type") as one reason for removal; Decision 1 registers no deny-capable PreToolUse hook in any built tree.
- `git grep isOrchestratorCaller|orchestratorStateRoots` on origin/main finds no code outside documentation; `campaign-scope.js`, `hook-event-log.js` and the validator scripts are not in the tree.
- `scripts/checks/hooks.check.ts` (ADR-065) fails the build if any built tree registers a PreToolUse hook or ships `validate-bash-command.js` / `validate-file-changes.js`, so the discriminator cannot return unnoticed. The residual state-tamper risk is recorded in ADR-065 "Residual risk accepted".
- Acceptance criteria of #1642 (recorded payload; teammate denied state-dir writes with a test) are void: there is no guard to deny and nothing to regress-test.

## Touch-Paths
None. No source, test or ADR edit. ADR-064's amendment section already carries the supersession; adding a #1642 line would duplicate it (V-DOC-05).

## Documentation Impact
None - ADR-064 (superseded) and ADR-065 already document the removal and name #1642. Durable plan body staged for the implementer carry step, so the disposition is traceable in `documentation/plans/`.

## Codebase Conventions
- Source of truth for the hook policy is ADR-065 plus `scripts/checks/hooks.check.ts`; do not reintroduce a deny-capable PreToolUse hook to "fix" this (that check fails the build).
- If a future non-hook gate needs a caller discriminator, it needs its own issue and design; this plan adds none (V-YAGNI-01).

## Task Steps
1. Close #1642 with a comment citing ADR-065 and #1644 (disposition `close`, reason: premise removed). Orchestrator-owned forge write; the planner performs none.
   - **AC**: `gh issue view 1642 -R CorentinLumineau/blackhole --json state` returns `CLOSED`; the closing comment links ADR-065.
2. Implementer carry step: no-op beyond carrying the staged plan body into `documentation/plans/` if the route reaches implement.
   - **AC**: `bun run verify` passes with the plan file present; the INDEX row is regenerated from its `summary:` frontmatter by the carry step.

## Sprint Contract
Done when #1642 is closed as superseded by ADR-065 and the staged plan is carried; zero source diff.
