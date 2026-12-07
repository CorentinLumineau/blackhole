---
type: plan
summary: "Make the live release cut interval-only (threshold or force) per the ADR-063 ruling by disabling the immediate and age classes in the live decideCut path"
status: archived
outcome: implemented
review_trigger: "on issue-close #2033"
created: 2026-12-07
last_updated: 2026-12-07
---

# Plan - Issue #2033

## Objective

Make the live release cut interval-only per the ADR-063 owner ruling (2026-12-03): `release-cadence --cut` (pre-lock and post-lock evaluations) cuts only when pending shipped count >= `CADENCE_THRESHOLD` or `--force`. A verified `immediate` commit and an `age`-due batch below the threshold must not cut. Offline `bun run release-policy` keeps classifying immediate / age / cooldown unchanged.

Root cause: #1972 replaced the interval-only gate with `decideCut` (`scripts/lib/release-policy.ts:142`), which returns `cut: true` for `immediate` (line ~157) and `age` (`ageDue`, ~line 175); the live caller `evaluateCadence` (`scripts/release-cadence.ts:304`) uses it unfiltered. Post-hoc downgrading the class in the caller is wrong (an immediate commit inside a >=10 batch would be refused although the batch is due), so the live path passes a flag into `decideCut` that disables the two classes. The offline caller `scripts/release-policy.ts:64` omits the flag.

Pareto: Gain 7, Effort 3, Priority 56 (>= 30).

## Touch-Paths
- `scripts/lib/release-policy.ts`
- `scripts/lib/release-policy.test.ts`
- `scripts/release-cadence.ts`
- `scripts/release-cadence.test.ts`
- `documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md`
- `documentation/runbooks/release-cadence.md`

## Documentation Impact
ADR-063 2026-12-03 amendment (line ~491) and `documentation/runbooks/release-cadence.md` (step 3 and the "Code alignment ... tracked in #2033" paragraph). `documentation/decisions/INDEX.md` unchanged (no status change).

## Task Steps
1. Tests first (red): in `scripts/release-cadence.test.ts` replace the `immediate class (decideCut)` block (~line 685): below-threshold verified hooks commit -> `dryRunStatus` `cut: false` and `cutRelease` tags nothing; an age-due single PR (tagDate old, one PR) -> no cut; 10 PRs (threshold) -> cuts with class `batch`; `force` with 1 PR -> cuts; a verified immediate commit inside a 10-PR batch -> cuts as `batch`. Add `release-policy.test.ts` cases: `decideCut` with `intervalOnly: true` refuses immediate and age, still cuts batch and force; without the flag, existing immediate/age expectations unchanged.
2. `scripts/lib/release-policy.ts`: add optional `intervalOnly?: boolean` to `CutInput` (doc comment naming the ADR-063 ruling); in `decideCut`, skip the `urgent` branch and set `ageDue = false` when `intervalOnly`. Update the `decideCut` header comment.
3. `scripts/release-cadence.ts` `evaluateCadence`: pass `intervalOnly: true` to `decideCut`. Update the help text line 146 ("decideCut classes batch, age, immediate, or force") to batch or force. Cooldown behavior unchanged. Do not touch `scripts/release-policy.ts` (offline).
4. Docs: ADR-063 amendment names the real live gate (`evaluateCadence` in `scripts/release-cadence.ts` calling `decideCut` with `intervalOnly: true`) in place of `evaluateCadenceGate` / `shouldRecheckAfterLock`; runbook step 3 same, and delete the "Code alignment ... #2033" paragraph. Keep `scripts/release-cadence.test.ts:604-647` doc-claim tests green.
5. Local: lint/typecheck touched files and run only the two focused specs through `with-test-lock`; push and read CI for the full verify (CI-first).

## Acceptance Criteria
- **AC1**: `bun test scripts/release-cadence.test.ts` asserts `dryRunStatus` returns `cut: false` and `cutRelease` tags/pushes nothing for (a) 1 verified immediate commit and (b) 1 age-due PR, both below 10; both pre-lock and post-lock evaluations (`cutRelease` re-evaluation at `release-cadence.ts:641`).
- **AC2**: `bun test scripts/lib/release-policy.test.ts` and `scripts/release-policy.test.ts` pass unchanged for the offline classifier (immediate/age/cooldown) when `intervalOnly` is absent.
- **AC3**: 10 pending PRs and `--force` (1 PR) still cut; asserted in `scripts/release-cadence.test.ts`.
- **AC4**: `grep -rn "evaluateCadenceGate\|shouldRecheckAfterLock" documentation/decisions documentation/runbooks` returns nothing (scope: those two dirs; no exemptions); ADR amendment and runbook name `evaluateCadence` / `decideCut` `intervalOnly`.
- **AC5**: CI verify green on the pushed head.

## Touch-Paths Completeness Advisory
`release-policy.test.ts` exists at both `scripts/` and `scripts/lib/`; only the lib one needs new cases. No build-source (`src/**`) paths touched, so no dist regeneration.
