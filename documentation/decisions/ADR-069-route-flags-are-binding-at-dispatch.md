---
type: adr
summary: "Route flags are binding at dispatch: route-artifacts evaluates an unwaivable fail-closed verdict even with docs governance off, and concept approval is a recorded (issue, body_hash) fact in owner-decisions.json"
status: accepted
review_trigger: "on a brief bypassing the dispatch verdict after S2 ships, or on changing concept-approval invalidation"
created: 2026-12-01
last_updated: 2026-12-01
related:
  - documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md
---

# ADR-069: Route flags are binding at dispatch

## Status
Accepted - 2026-12-01, owner concept approval PD-16 (2026-11-30) and decide answers Q1=A, Q2=A, Q3=A on issue #1688 (slice S1 tracked in #1704).

## Context
In the 2026-11-29 campaign run, a rolling workflow bypassed route gates and dispatched issues flagged `needs_design`, `needs_brainstorm`, `needs_research`, `needs_investigation`, `needs_analysis`, `needs_split`, and `needs_clarification` directly to implementation. Two gaps enabled the bypass: `scripts/route-artifacts.ts` exited `0` when `docs_governance` was disabled, and `promisedRoutes` checked staged manifest entries without checking park flags or a recorded owner concept approval. Consistent with ADR-065 (no blocking PreToolUse hooks), enforcement belongs in deterministic dispatch-time and triage-time scripts rather than hook denylists.

## Decision
1. **Fail-closed `dispatchVerdict`**: `scripts/lib/route-artifacts.ts` evaluates route flags unconditionally, even when `docs_governance.enabled` is false. Missing routes, `needs_clarification`, `needs_split`, missing investigator notes (manifest entries when governance is on, non-empty `.blackhole/plans/issue-N-{research,investigation,analysis}.md` when governance is off), and unapproved `needs_design`/`needs_brainstorm` routes each return a distinct refusal reason and exit `1`.
2. **Recorded concept approval (`Q1=A, Q2=A, Q3=A`)**: Resolving a parked `concept-approval` decision via `scripts/campaign-record.ts resolve` writes `concept_approval: {issue, body_hash}` onto the `owner-decisions.json` entry through `state-write-guard.ts`. One approval covers both `needs_design` and `needs_brainstorm` for that issue and is invalidated only when `route.body_hash` changes.
3. **Unwaivable contract**: No brief, plan note, or `docs_governance` setting can waive a non-zero `route-artifacts.ts --phase dispatch` verdict.

## Alternatives Considered
| Option | Why not |
|---|---|
| Gate only behind `docs_governance.enabled` | Leaves non-doc route flags (`needs_design`, `needs_split`, `needs_clarification`) fail-open whenever governance is off |
| Separate approval command + design-note hash invalidation | Adds a second owner UI path outside `/blackhole decide` and re-prompts the owner on minor design wording edits |
| Mint a dispatch token file for branch creation (Option C) | Adds mutable token state across worktrees and respawns; script-enforced refusal plus validator re-verification achieves the invariant without new token files (reconsider only if briefs bypass S2) |

## Consequences
- Every campaign with `docs_governance` on or off enforces route flags deterministically at dispatch.
- Editing an issue body changes `route.body_hash` and cleanly requires fresh owner concept approval.
- Malformed or missing approval records fail closed as a refusal rather than a pass.
