---
type: plan
summary: "Audit remediation issue drafts gain a Pareto line and pareto:P* label; below-floor findings stay in findings.json and the ledger"
status: archived
outcome: implemented
review_trigger: "on issue-close #2052"
created: 2026-12-08
last_updated: 2026-12-08
---

# Plan - Issue #2052

## Objective

Audit remediation issue drafts carry one `Pareto: gain=G effort=E priority=P` body line and the
matching `pareto:P*` label, so a campaign orders them by Priority instead of last. Gain/effort are
optional per finding in the envelope; findings under the filing floor stay in `findings.json` and
the ledger but file no issue. Pareto estimate: Gain 6, Effort 4, Priority 42 (>= 30, proceed).

Two deliberate deviations from the issue text, both reuse of the existing SSOT (`V-INT-02`):
- Label is `pareto:P1..P4` (`paretoLabel`, `scripts/lib/pareto.ts`), not `priority:Px`: that is the
  label `queue-dag.md` and `findParetoLineViolations` (`scripts/lib/pareto-score.ts:165`) already
  enforce; a second `priority:*` family would be a parallel scheme.
- The worth threshold is the filing floor of `V-PARETO-03`, Priority >= 30, exported once as
  `PARETO_FILING_FLOOR` in `scripts/lib/pareto.ts`. No new config key: the issue says "the
  campaign's threshold" but the campaign's only threshold is that floor.

Severity fallback when `gain`/`effort` are absent: effort 5, gain CRITICAL 9, HIGH 7, MEDIUM 5,
LOW 3 (priority 54, 42, 30, 18), so an unscored LOW finding falls below the floor.

## Touch-Paths
- `scripts/lib/audit-findings.ts`
- `scripts/lib/audit-findings.test.ts`
- `scripts/lib/audit-route.ts`
- `scripts/lib/audit-route.test.ts`
- `scripts/lib/pareto.ts`
- `scripts/lib/worker-json/constants.ts`
- `src/agents/auditor.md`
- `src/references/audit-route.md`
- `src/references/worker-schemas.md`

Plus all generated dist trees of the build targets. The queue's touch paths were widened to this list by the orchestrator (Scope Amendment recorded in the queue, 2026-12-08).

## Documentation Impact
`src/references/audit-route.md` (step 3 envelope, step 4 filing rule, step 5 ledger rows),
`src/agents/auditor.md` (auditor scores `gain`/`effort`), `src/references/worker-schemas.md`
§ Auditor (`dedup` gains `below-threshold`). No ADR, `ARCHITECTURE.md` or `DESIGN.md` change.

## Task Steps
1. `pareto.ts`: export `PARETO_FILING_FLOOR = 30`. Reuse `paretoPriority`, `paretoLabel`,
   `formatParetoLine` as is.
2. `audit-findings.ts`: add optional `gain?: number; effort?: number` to `AuditFinding`. In
   `validateFindingsEnvelope`, when a key is present it must be an integer 1..10, else push
   `findings[i]: gain|effort must be an integer in 1..10`; absent is valid. Add exported
   `scoreFinding(f): {gain, effort, priority}` applying the severity fallback, and
   `splitByWorth(findings): {worth, below}` using `PARETO_FILING_FLOOR`.
3. `mapToIssueDrafts`: labels become `[remediation, paretoLabel(priority)]`; body gains exactly one
   `formatParetoLine` line (own paragraph after the metadata block, so `parseParetoLine` matches).
4. `audit-route.ts` `runAudit`: after dedup, split `kept` by worth; draft and file only `worth`;
   each `below` finding gets remediation `{issue: null, dedup: 'below-threshold'}`. `findings.json`
   still holds all validated findings (unchanged). `ledgerRowsFor` includes `new` and
   `below-threshold` findings. Add `below-threshold` to `AUDITOR_DEDUP_VALUES` and the
   `AuditRemediation` type (the validator already derives its enum from the constant).
5. Docs: `auditor.md` and `audit-route.md` describe scoring and the floor; `worker-schemas.md`
   § Auditor lists `below-threshold`. Then `bun run build` to regenerate dist trees.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run `bun test scripts/lib/audit-findings.test.ts scripts/lib/audit-route.test.ts scripts/lib/pareto.test.ts` through `with-test-lock`. — **AC**: baseline pass/fail counts quoted in the completion evidence.
- [ ] **Write Failing Tests** (`V-TEST-01/02`): in `audit-findings.test.ts`, `validateFindingsEnvelope` accepts a finding with and without `gain`/`effort`, rejects `gain: 0`, `effort: 11`, `gain: 5.5` and `gain: "5"`; `mapToIssueDrafts` output contains exactly one line `Pareto: gain=7 effort=5 priority=42` and labels equal `['audit/remediation', 'pareto:P3']` for an unscored HIGH, and `parseParetoLine(draft.body)` returns that score; explicit `gain: 9, effort: 2` yields `priority=81` and `pareto:P1`; `splitByWorth` puts an unscored LOW (18) in `below` and MEDIUM (30) in `worth`. In `audit-route.test.ts`, a run with one worth and one below finding files 1 issue, returns `dedup: 'below-threshold'` with `issue: null` for the other, writes both into `findings.json`, and `ledgerRowsFor` returns 2 rows; `validateAuditor` accepts `below-threshold`. — **AC**: the new tests exist and fail for the expected reason (missing export / missing label) before implementation.
- [ ] **Implement Minimal Logic**: Task Steps 1-4, restricted to Touch-Paths. — **AC**: the tests above pass and a second identical run still files nothing (existing idempotence test green).
- [ ] **Docs and build**: Task Step 5. — **AC**: `bun run build` leaves no uncommitted dist drift (`git status --porcelain` empty after a second build); `grep -c 'below-threshold' src/references/worker-schemas.md src/references/audit-route.md` is >= 1 each.
- [ ] **Verify Integrity**: typecheck and lint the changed files locally, push, read CI. — **AC**: CI green on the pushed head, job names and status quoted (per ci-first-verification).

## Sprint Contract
Done when: envelope validation covers optional `gain`/`effort`; every filed remediation draft has one
`Pareto:` line plus one `pareto:P*` label; below-floor findings produce no issue yet appear in
`findings.json` and the ledger rows; no new config key, no second label scheme.

## Touch-Paths Completeness Advisory
- `AUDITOR_DEDUP_VALUES` row-add: companions `worker-schemas.md` and the validator test are covered above.
