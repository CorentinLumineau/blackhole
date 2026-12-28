---
type: plan
summary: "The blocking checks of a docs-only pull request get a V-code"
status: archived
review_trigger: "on issue-close #3287"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3287"
outcome: implemented
track: quick
route: {"task_type":"bugfix","plan_mode":"quick","security_review_required":false}
---

# Plan - Issue #3287

## Objective
A blocking finding of audit module 08 (docs-only pull requests) reaches the findings ledger, because it has a V-code.

## Touch-Paths
- `src/references/blackhole-vcodes.md`
- `src/references/audit-modules/08-docs-only-execution-mode.md`
- `src/references/audits/11-confidence-filtering-consolidation.md`
- `src/references/audits/20-spec-change-gate.md`
- `src/agents/reviewer.md`
- `scripts/checks/audit-modules.check.ts`
- `scripts/verify.audit-modules.test.ts`
- `scripts/lib/build/facts.ts`
- `scripts/lib/e2e/coverage-inputs.test.ts`
- `documentation/reference/enforcement-inventory.json`
- `fixtures/evals/`: `coverage-map.json`, `fixtures.lock.json`, `incidents/docs-only-missing-evidence/`
- `e2e/evals/reviewer/doc-08-trigger/`, `e2e/evals/reviewer/doc-08-near-miss/`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Record
This record was written after the implementation; it is not a plan that preceded the code.

- **Implementation**: PR #3288, branch `antigravity/issue-3287`, reviewed head `381d88a672394a1c81e9a13d0e8b3cf64fdbb758`, which merges main into the branch.
- **What it does**: one new code, `V-DOC-08` (`BLOCK`), covers the four evidence checks of module 08. `V-AUDIT-01` also fails when an audit module asks for a `BLOCK` or `WARN` finding and declares neither a V-code nor a stated `no_vcodes_reason`. Two audit files state such a reason: `11-confidence-filtering-consolidation.md` sends to codes of other files, and `20-spec-change-gate.md` raises its own `V-SPEC-01`, which the repository under review defines.
- **Alternatives set aside**: accepting findings without a code (the ledger's dedup key starts with it), and one code per check (three more rows for one rule).

## Documentation Impact
The V-code table, the enforcement inventory and the three audit files above.

## Acceptance criteria and their tests

| criterion | test |
|---|---|
| One `BLOCK` row covers the four checks, and module 08 declares and cites it | `V-AUDIT-01` on the real modules, trigger and near-miss evaluations of `V-DOC-08` |
| A module that asks for `BLOCK` or `WARN` without a code fails, unless it states a reason | `scripts/verify.audit-modules.test.ts` |
| Counted facts and generated copies are up to date | Protocol Conformance in CI |

## Rollback
Revert the merge of PR #3288.
