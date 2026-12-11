---
type: analysis
summary: "Root-cause investigation for issue 2116: the per-PR merge train decides each merge from the candidate PR own readiness and never re-checks target-branch health between merges, so a sweep can land individually green PRs that together turn main red."
status: current
created: 2026-12-09
last_updated: 2026-12-09
review_trigger: "on file change"
issue: 2116
confidence: 75
computed_at_revision: 1
---

# Investigation: merge sweep merges green PRs without re-verifying main (#2116)

## Symptoms

Issue #2116 reports two episodes on 2026-12-03 where a merge sweep landed PRs that were each green alone and turned `main` red:

- #1838 merged, then Protocol Conformance failed on `main` (`doc-governance.md` over the 24,000-byte cap). Fixed by #1925.
- #1877 and #1878 merged in one sweep, then `verify` failed on `main` (V-AUDIT-03, `PHILOSOPHY.md` missing "Mercure boundary"). Fixed by #1934.

Each failure was only visible after the merge. No step between two merges re-read `main`'s health.

## Hypotheses

Ranking step: the first candidate by evidence strength was H1. Accessibility check: H1 is also the most accessible (already read), so no demotion was needed. H3 was the cheapest to test (one config read), so it was tested first.

1. **H1 — the per-PR merge path has no target-branch health gate (leading).**
   - For: `scripts/lib/merge-gate/merge-train.ts` `classifyPr` decides readiness from the candidate PR's own readiness read. `scripts/merge-train.ts` (lines ~92-121) merges the first `ready` PR per step, and nothing reads `main`'s check or verify status before that merge.
   - For: no test in `scripts/merge-train.test.ts` or `scripts/lib/merge-gate/merge-train.test.ts` covers a red target branch. Check-run reads in the codebase are per PR head (`scripts/lib/forge-adapter/github.test.ts`), never for the target tip.
   - Against: no `.blackhole/merge-train.json` queue file exists, so there is no direct evidence the incident sweep ran `merge-train.ts` rather than a manual `gh pr merge` loop.

2. **H2 — the drift check is textual only, so semantic breakage is never detected.**
   - For: `applyMergeExit` in `scripts/lib/merge-gate/merge-train.ts` (lines ~160-180) reacts only to the merge command's `drift_exit_code`, which signals a base conflict or behind-base. Both incident PRs were green on their own base, so this path would not fire even if it were consulted.
   - Against: the incident PRs did not conflict textually, which is consistent with H2 but does not prove it.
   - Untested: whether branch protection requires up-to-date branches (`gh api` read not performed).

3. **H3 — the batch integration-base guard would catch this, but it is off.**
   - For: `src/references/merge-gate.md` § 9 `settle` has an integration-base guard that refuses a merge when `target_branch` moved past the receipt's base. The sweep path it protects is opt-in.
   - Test result: `.blackhole/config.json` contains no `batch_verify` or `batch_gate_allows` key (grep, exit 0 with only `"mode": "full"` matched). `batch_verify` is therefore absent, so `resolveBatchVerify` is disabled and the sweep runs per PR.
   - Against as a root cause: H3 explains why no guard was active. It is a contributing condition, not the failure path.

## Root Cause

Confidence 75. H1 is the mechanism: the per-PR merge path decides each merge from the candidate PR's own readiness and never re-verifies `main` between merges. H3 confirms the default sweep is on that path, because the batch guard is absent. H2 explains why the textual drift check does not substitute for a health check. Nothing here reproduces the incident by running a sweep, and whether the 2026-12-03 sweep used `merge-train.ts` remains unverified.

Hypothesis set not exhausted, so no escalation. Test execution is delegated: a failing test with two individually green PRs and a red target branch should be written and run by the tester, not asserted here.

## Resolution

Evidence-only, for the planner. Candidate change sites:

- `scripts/merge-train.ts` `step`: read the target branch's latest verify or check status before each merge and stop on red. Testable through the existing fake-deps seam in `scripts/merge-train.test.ts`.
- `scripts/lib/merge-gate/merge-train.ts`: add a target-health classification alongside `classifyPr`.
- `src/references/merge-gate.md` § 4: state the post-merge or pre-merge `main` health step for the manual sweep, if the sweep is not `merge-train.ts`.

Open question for the planner: confirm whether the sweep that caused the incident was `merge-train.ts` or a manual loop (the issue's own text does not say), since that determines whether the fix belongs in the train or in the sweep procedure.

## Sources

- `scripts/merge-train.ts` lines ~92-121 (classify loop, single ready merge per step)
- `scripts/lib/merge-gate/merge-train.ts` `classifyPr`, `applyMergeExit` (~160-180)
- `scripts/merge-train.test.ts`, `scripts/lib/merge-gate/merge-train.test.ts` (no red-target case)
- `src/references/merge-gate.md` §4 (line ~225), §8 (line ~454), §9 (line ~505)
- `.blackhole/config.json` (no `batch_verify` key)
- Issue #2116 body (gh issue view)
