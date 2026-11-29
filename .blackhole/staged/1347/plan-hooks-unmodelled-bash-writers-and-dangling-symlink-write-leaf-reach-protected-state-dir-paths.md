---
type: plan
summary: "Issue #1347 is moot: ADR-065 deleted the PreToolUse Bash and Write guards it hardens, so there is nothing to patch; close as superseded"
status: current
review_trigger: "on issue-close #1347"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan - Issue #1347

## Objective
Harden the Bash write guard and the Write/Edit guard against unmodelled writers and a dangling-symlink leaf. Outcome: moot. ADR-065 (issue #1644, accepted 2026-11-26) deleted every deny-capable PreToolUse guard, including `bash-write-target-guard.js` and `validate-file-changes.js`, so the code this issue patches is gone. Owner ruling (2026-11-24, comment on #1347): hooks are replaced by native auto mode and #1347 is not worked. Recommended disposition: close as superseded; no code change.

## Evidence (verified at origin/main 9ddde441daacb5ad01a0c65adc3cafa8a97e1f86)
- `git ls-tree` finds no `bash-write-target-guard`, `validate-file-changes` or `validate-*` hook under `templates/hooks/`; only `pretooluse/patterns/file-patterns.json` (data) remains.
- ADR-065 Decision 1: no deny-capable PreToolUse hook in any built tree; `scripts/checks/hooks.check.ts` fails the build on a registered PreToolUse hook or a shipped `validate-bash-command.js` / `validate-file-changes.js`.
- PR #1494 (this issue's implementation) closed unmerged; #1496 (lean on auto mode) closed 2026-11-26; #1350 and #1495 (sibling guard bugs) closed.
- Residual risk (erasing or forging `.blackhole/hook-events/**`, replacing `config.json`) is recorded in ADR-065 "Residual risk accepted" (detect + recover via `state-write-guard.ts` and archive snapshots). `hook-events` is no longer produced. The only open follow-up in the family is #1357 (OS-level sandbox), which is the correct home for any remaining prevention work.
- Acceptance criteria (each writer denied, dangling-symlink Write denied, rounds 3 and 4 parsing bypasses a-d) are void: no guard exists to deny or test.

## Touch-Paths
None. No source, test or ADR edit; ADR-065 already carries the decision and residual risk (V-DOC-05).

## Documentation Impact
None - ADR-065 documents the removal. Durable plan body staged so the disposition is traceable in `documentation/plans/`.

## Codebase Conventions
- Hook policy SSOT: ADR-065 plus `scripts/checks/hooks.check.ts`; do not reintroduce a deny-capable PreToolUse hook to address this issue.
- Any future prevention (read-only state dir for workers) belongs to #1357, with its own design.

## Task Steps
1. Close #1347 as superseded by ADR-065 / #1644, citing the evidence above (orchestrator action).
- **AC**: `git ls-tree -r origin/main --name-only | grep -E 'bash-write-target-guard|validate-file-changes.js'` returns no code file (only documentation), and `scripts/checks/hooks.check.ts` exists on origin/main.

## Pareto
Gain 1, Effort 1 (close only). Original gain was 8 but the target code no longer exists.
