---
type: plan
summary: "Deferred finding whose tracked target issue merged resolves instead of reopening as manual-triage (issue #2627)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2627"
created: 2026-12-20
last_updated: 2026-12-20
---

# Plan - Issue #2627

## Objective

Stop `scripts/triage-deferred-findings.ts` from reopening a deferred finding as `manual-triage` when its `deferred_to_issue` target is a tracked queue entry with `status: merged`.

**Root cause**: `classifyDeferredFinding` (lines ~85-96) resolves a closed target only when its title contains the finding's `vcode` or the file basename WITH extension (`campaign-chains.js`); issue titles name the module without it, so shipped deferrals (F-01766/67/82/83 via #2615, #2619) fell through to `reopen`/`manual-triage`. `forge-sync.ts` reaches this through `reconcileLedgerFromQueue`.

**Chosen option: 1** (issue's first option). A `deferred_to_issue` target exists only because the finding was deferred into it, so a PR-merged target means the deferral shipped. Sound because it is limited to (a) the deferred pass and (b) queue status `merged` (a PR landed; plain `closed`, e.g. wontfix, still needs a title match else manual-triage), and (c) the `open`-row pass (`reconcileOpenFindings`, `issue_ref` = where the finding was found, not a fix target) is untouched. Option 2 (stem match) rejected: still heuristic and misses titles that name neither.

## Touch-Paths
- `scripts/triage-deferred-findings.ts`
- `scripts/triage-deferred-findings.test.ts`
- `src/references/findings-ledger.md` (add the new `reconciliation_rule` value) plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/findings-ledger.md` `reconciliation_rule` row gains `merged-deferral-target`. No eval-fixture input is edited: `fixtures/evals/fixtures.lock.json` does not reference `findings-ledger.md`, so no lock change.

## Task Steps
1. `ClosureInfo` tracked variant gains `merged: boolean` (`entry.status === 'merged'`) set in `resolveClosureInfo`; `reconcileLedgerFromQueue` deferred pass builds its closure with the same flag.
2. `ClassificationOutcome` resolved rule union adds `'merged-deferral-target'`. In `classifyDeferredFinding`, after the title match and before the untracked-body match, `closure.kind === 'tracked' && closure.merged` returns `{ outcome: 'resolved', rule: 'merged-deferral-target' }`. `reconcileOpenFindings` builds its closure with `merged: false` (unchanged behavior).
3. Document the rule value in `findings-ledger.md`; rebuild dist via `bun run build`.

## Task Breakdown
- [ ] **Failing tests first**: add to `triage-deferred-findings.test.ts`: (a) classify tracked+merged, title without vcode/stem (`campaign-chains decide-mode investigator prompt omits ...` vs `workflows/campaign-chains.js`) resolves `merged-deferral-target`; (b) the issue's extension-less case `state-write-guard: ...` vs `scripts/lib/state-write-guard.ts`; (c) tracked `closed` (not merged) unmatched title still reopens `manual-triage`; (d) `reconcileLedgerFromQueue` resolves a merged-target deferred row and `reconcileOpenFindings` still stamps manual-triage for a merged unmatched `issue_ref`. — **AC**: the four tests exist and (a),(b),(d) fail before the code change.
- [ ] **Implement** steps 1-2. — **AC**: all tests in `scripts/triage-deferred-findings.test.ts` and `scripts/forge-sync.test.ts` pass in CI; existing title-match tests keep `closed-pr-title-match`.
- [ ] **Doc + dist**: step 3. — **AC**: `grep -c merged-deferral-target src/references/findings-ledger.md` returns 1 and `bun run build` leaves a clean dist diff.
- [ ] **Verify**: lint/typecheck of changed files clean; CI green on pushed head. — **AC**: CI job statuses quoted.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (ledger enum doc row specified; no schema validator enumerates rules) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS (no Critical Files section) |
| `mitigation_concrete` | PASS (no Execution Strategy section) |
