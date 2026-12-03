---
type: plan
summary: "Fix the verified subset of deferred review WARNs from PRs 1783, 1781 and 1784: docstrings, baseline_path doc, pr-readiness conditional, owner-approval PR binding"
status: archived
outcome: implemented
review_trigger: "on issue-close #1804"
created: 2026-12-03
last_updated: 2026-12-03
---
# Plan - Issue #1804

## Objective

Clear the verified subset of the six deferred WARN findings from PRs #1783, #1781 and #1784. Each was re-checked against `origin/main` at the base commit; two need no code change.

Pareto re-estimate for the verified subset: Gain 4, Effort 3, Priority 4 x (11 - 3) = 32, which clears the V-PARETO-03 floor of 30 (the issue's own bundled estimate of 21 counted the two stale items).

Verification verdicts:
- F-00943 (V-DOC-01): `CompartmentBreach` (`scripts/lib/pace-gate.ts:115`) and `compartmentBreaches` (`:142`) carry no docstring. Valid, fix.
- F-00944 (V-PARETO-02): STALE. `wake_at` is already typed, validated (`pace-log.ts:89`), recorded (`pace-log.ts:62`) and present in the `pace-log.test.ts` fixtures (`:53-57`, `:67`, `:184`). No change.
- F-01030 (V-DOCFACT-01): valid. `src/references/config-template.md:154` names only Cursor and Antigravity; `resolveBaselinePath` (`pace-gate.ts:147-153`) puts the baseline beside `config.json` on every host other than `claude` or `unknown`.
- F-00949 (V-TEST-05): `checks-truncated` (`pr-readiness.ts:107`) is a defensive guard covered by a fixture test (`pr-readiness.test.ts:44`). It is not a defect; no change, stays in the ledger as accepted (a reader that pages check-runs is a separate feature, not this issue's scope).
- F-01028 (V-INT-01): partly valid. `src/references/merge-gate.md:36` (Interval) names `pr-readiness.ts` unconditionally, and so do `src/references/phase-loop.md` step-2 sub-rules 1 and 2 (lines ~149-154), while the script exits 2 without `decisions.owner_gate.gate_workflow` (`phase-loop.md:135` already states the conditional).
- F-01032 (V-PARETO-02): valid. `requireApprovedDecision` (`scripts/lib/owner-approval.ts:30`) matches only on decision id, so a `PD-n` approved for another PR approves this one.

## Touch-Paths
- `scripts/lib/pace-gate.ts`
- `scripts/lib/owner-approval.ts`
- `scripts/lib/owner-approval.test.ts`
- `src/references/config-template.md`
- `src/references/merge-gate.md`
- `src/references/phase-loop.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts` (the three `src/references/*.md` files compile into them; regenerate with the build, do not hand-edit).

## Documentation Impact
`src/references/config-template.md`, `merge-gate.md` and `phase-loop.md` are the docs being corrected; no ADR, `ARCHITECTURE.md` or `DESIGN.md` change. The `owner_gate` row in `config-template.md:99` may gain one clause on the PR binding if the owner-approval change below lands (same file, already in Touch-Paths).

## Task Steps

1. **F-00943**: add a docstring to the `CompartmentBreach` type (what `reason` and `wakeAt` mean; `wakeAt` is the epoch second its compartment ends, matching `five.resets_at`) and to `compartmentBreaches` (reason strings only, derived from `compartmentBreachDetails`). Keep the existing docstring on `compartmentBreachDetails`; reference it by name, do not restate it.
2. **F-01030**: rewrite the host clause of the `baseline_path` default in `config-template.md:154` to match `resolveBaselinePath`: beside `cache_path` on Claude or an unknown host, beside `config.json` on every other host. No Cursor/Antigravity enumeration.
3. **F-01028**: in `merge-gate.md:36` and `phase-loop.md` step-2 sub-rules 1 and 2, state that the `pr-readiness.ts` polls apply only when `decisions.owner_gate.gate_workflow` is set (the script exits 2 otherwise) and name the fallback (`gh pr checks <n>`, as `phase-loop.md:135` already does). Cite `phase-loop.md` step 2 for the conditional instead of restating it more than once.
4. **F-01032**: `requireApprovedDecision(decisions, id, pr)` additionally refuses a decision whose recorded `refs` is a non-empty array that does not include `pr`, with an error naming the decision id and PR. A row with no `refs` keeps working (rows resolved without `--refs` predate the binding); say so in the function's docstring. Update the caller in `apply`. Do not change the `OwnerDecision` type.
5. Tests first for step 4 in `scripts/lib/owner-approval.test.ts`: (a) approved decision with `refs: [pr]` is accepted, (b) approved decision with `refs: [other]` is refused with the id and PR in the message and no forge call made, (c) approved decision with no `refs` is accepted.
6. Do not touch `pace-log.ts` or `pr-readiness.ts` (F-00944 stale, F-00949 accepted). Record both verdicts in the PR body so the orchestrator can close the ledger rows.

## Codebase Conventions

- Rationale comments live once at the definition site and are referenced by symbol elsewhere (V-DOC-05); no issue or PR numbers in source comments (V-DOC-06); a regression test may carry the issue number in its name only.
- Config docs: the `config-template.md` table row is the single description of a key; other references cite it, they do not restate it (V-DRY-01, V-GATE-02).
- Pure-prose edits to `src/references/*.md` are compiled into the dist trees by `bun run build`; the PR carries the regenerated output, never hand edits.
- CI verifies; no local full-suite run.

## Task Breakdown
- [ ] **Failing tests for PR binding** — owner-approval test cases (a), (b), (c) of step 5 — **AC**: `scripts/lib/owner-approval.test.ts` contains a test named for each of the three cases; case (b) fails against the unmodified `requireApprovedDecision` and passes after step 4.
- [ ] **Bind the approval to the PR** — step 4 — **AC**: `requireApprovedDecision` takes `pr` and its caller passes it; `grep -n "requireApprovedDecision(" scripts/lib/owner-approval.ts` shows every call with three arguments.
- [ ] **Docstrings** — step 1 — **AC**: `CompartmentBreach` and `compartmentBreaches` each have a `/** ... */` block directly above them in `scripts/lib/pace-gate.ts`.
- [ ] **baseline_path doc** — step 2 — **AC**: `src/references/config-template.md` no longer contains the phrase `Cursor and Antigravity` on the `baseline_path` row and states the claude/unknown versus every-other-host split.
- [ ] **pr-readiness conditional** — step 3 — **AC**: `merge-gate.md` Interval line and `phase-loop.md` step-2 sub-rules 1 and 2 each mention `gate_workflow`; `grep -c gate_workflow` on each file is at least 1.
- [ ] **Build and CI** — regenerate dist trees via the project build, push, read the CI result — **AC**: CI green on the pushed head, job name and status quoted; `git diff` outside Touch-Paths and the dist trees is empty (V-SCOPE-02).

## Sprint Contract
Done when the four verified findings (F-00943, F-01030, F-01028, F-01032) are fixed with the ACs above and CI is green; F-00944 and F-00949 are reported in the PR body as stale and accepted respectively.
