---
type: plan
summary: "Plan: issue #1357 Slice 1 — state-protection path/posture resolver, doctor D-SANDBOX-01 check, reference docs, and accepted ADR-081"
status: archived
outcome: implemented
review_trigger: "on issue-close #1357"
created: 2026-11-29
last_updated: 2026-12-07
issue: 1357
---

# Plan - Issue #1357 (Slice 1 + ADR-081)

## Objective
Deliver the owner-approved Slice 1 of issue `#1357` ("Concept approved: doctor awareness line first, then a one-day sandbox spike decides enabling", 2026-11-29):
1. Pure state-protection resolver and posture evaluator (`scripts/lib/state-protection.ts` + tests).
2. Advisory `D-SANDBOX-01` check in `scripts/doctor.ts` (`WARN`, never `BLOCK`) reporting `kernel-protected`, `detect-only`, or `unavailable` across the anchored campaign and live ADR-057 clone peers.
3. Concise `## State Protection Posture` documentation at the end of `src/references/blackhole-state.md` (rebuilt cleanly via `bun run build`).
4. Accepted `ADR-081` (`documentation/decisions/ADR-081-os-level-sandbox-for-campaign-state-write-protection.md`), its `documentation/decisions/INDEX.md` row, a one-line `## Post-acceptance amendments` reference in `ADR-065`, and carried analysis/plan docs.

The one-day sandbox spike and Slice 3 profile generator (`--apply`) remain owner-gated follow-ups and are explicitly out of scope for this PR.

## Touch-Paths
- `scripts/lib/state-protection.ts` (new)
- `scripts/lib/state-protection.test.ts` (new)
- `scripts/doctor.ts`
- `scripts/doctor.test.ts`
- `src/references/blackhole-state.md` (plus generated plugin/dist trees via `bun run build`)
- `documentation/decisions/ADR-081-os-level-sandbox-for-campaign-state-write-protection.md` (new, carried)
- `documentation/decisions/INDEX.md` (one row appended)
- `documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md` (one amendment bullet)
- `documentation/audits/analysis-issue-1357.md` (new, carried)
- `documentation/plans/plan-hooks-evaluate-an-os-level-sandbox-read-only-blackhole-for-workers-instead-of-pa.md` (new, carried)
- `documentation/INDEX.md` (updated for carried docs)

## Task Steps
1. Implement `scripts/lib/state-protection.ts` with `PROTECTED_STATE_FILES`, `resolveProtectedStatePaths`, and `evaluateStateProtection` (`kernel-protected` | `detect-only` | `unavailable`), covered by `scripts/lib/state-protection.test.ts`.
   - **AC**: `bun test scripts/lib/state-protection.test.ts` passes covering covered paths, missing paths, unsafe `allowUnsandboxedCommands`, unsupported platforms/harnesses, and live peer worktrees.
2. Wire `checkStateProtection` (`D-SANDBOX-01`, `severity: 'WARN'`) into `scripts/doctor.ts` and add unit tests in `scripts/doctor.test.ts`.
   - **AC**: `bun test scripts/doctor.test.ts` and `bun run scripts/doctor.ts` exit 0, with `D-SANDBOX-01` emitted as `WARN` (never `BLOCK`).
3. Append `## State Protection Posture` to `src/references/blackhole-state.md` and run `bun run build`.
   - **AC**: All generated trees match `src/references/blackhole-state.md` and `bun run verify` reports zero build drift.
4. Carry `ADR-081`, `decisions/INDEX.md` row, `analysis-issue-1357.md`, and durable plan; append ADR-081 reference to `ADR-065` `## Post-acceptance amendments`.
   - **AC**: `bun run verify` passes with 0 failures (`V-ADR-*`, `V-DOC-*`, `V-DOCHEALTH-*`, `build`, `hooks`).

## Threat screen
Auth/authz: no. User data read or written: reads only campaign `.blackhole/` paths and `~/.claude/settings.json` sandbox flags (never reads or prints secrets/tokens). Endpoint added or changed: no. `threat_screen_passed: true`.
