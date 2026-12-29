---
type: plan
summary: "Enforce Verify freshness on --force dry-run, --force prepare, and post-lock cut re-check"
status: archived
outcome: implemented
review_trigger: "on issue-close #4024"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#4024"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #4024

## Objective
Align `dryRunStatus`, `prepareCadenceRelease`, and the post-lock re-check in `evaluateCutGates` with the live `cutRelease` Verify freshness invariant so `--force` (and resumable prepared-commit `gateForce`) never report a cut (and include `freshness.reason` in dry-run text output), prepare artifacts, or enter a new cut via `evaluateCutGates` when `freshness.ok` is `false`. Exception (ADR-063 M8 retry): `--cut` / `--cut --force` with an untagged release commit already at `HEAD` (`release-commit-without-tag` / `resumeHeadOrphan`) still tags that release commit directly before `evaluateCutGates` without the Verify freshness check.

## Touch-Paths
- `scripts/lib/release-cadence/prepare.ts`
- `scripts/lib/release-cadence/cut.ts`
- `scripts/lib/release-cadence/prepare.test.ts`
- `scripts/lib/release-cadence/cut.test.ts`
- `documentation/plans/plan-kaizen-release-cadence-force-freshness-gates.md`
- `documentation/INDEX.md`

## Documentation Impact
No user-facing or runbook documentation changes required; the existing cadence policy already enforces Verify freshness on live cuts. Only the carried plan and regenerated `documentation/INDEX.md` are added.

## Verification
- `bun test scripts/lib/release-cadence/ scripts/release-cadence.test.ts scripts/release-cadence-recovery.test.ts` (178 pass, 0 fail)
- `bun run typecheck` (exit 0)
- `bun run build` (exit 0)
- `bun run scripts/generate-doc-index.ts --check` (exit 0)
