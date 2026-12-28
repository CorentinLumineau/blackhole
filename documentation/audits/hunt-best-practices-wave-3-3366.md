---
type: analysis
summary: "Improvement hunt report: best-practices, wave 3"
status: current
review_trigger: "on release"
created: 2026-12-25
last_updated: 2026-12-25
kind: best-practices
wave: 3
territory:
  bands_scanned:
    - "scripts/lib/e2e"
    - "scripts/lib/merge-gate"
    - "scripts/lib/worker-json"
  exhausted: false
---

## Findings

1. **CONFIRMED** (`scripts/lib/e2e/runner.ts:100`, gain=7, effort=4, priority=49, filed `#3366`): SRP/OCP/KISS violation: 411-line scenario runner bundles schema validation, 6-variant forge-event dispatch, git plumbing, and orchestration.
2. **CONFIRMED** (`scripts/lib/merge-gate/merge-train.ts:106`, gain=7, effort=4, priority=49, filed `#3367`): SRP/KISS violation: 381-line merge-train module mixes queue schema parsing, target-branch CI walkback, PR classification, and merge-attempt state transitions.
3. **CONFIRMED** (`scripts/lib/merge-gate/merge-risk.ts:156`, gain=7, effort=4, priority=49, filed `#3368`): SRP violation (+ unused import): 410-line merge-risk module bundles low-level git diff/name-status parsing, snapshot deserialization, and risk-policy classification.
4. **CONFIRMED** (`scripts/lib/e2e/fake-forge.ts:551`, gain=8, effort=5, priority=48, filed `#3369`): SRP/KISS/OCP violation: 830-line fake forge concentrates CLI argv/jq parsing, porcelain translation, and 25+ REST endpoints inside a 280-line handle() function.
5. **CONFIRMED** (`scripts/lib/worker-json/validators/auditor.ts:40`, gain=6, effort=3, priority=48, filed `#3370`): DRY violation: 10-line envelope/status/partial preamble duplicated across all 7 role validators alongside 34 repeated enum-field checks.
6. **CONFIRMED** (`scripts/lib/merge-gate/ci-verdict.ts:316`, gain=6, effort=4, priority=42, filed `#3371`): SRP violation: 349-line CI verdict module mixes snapshot parsing, deduplication, sync/async forge I/O wrappers, verdict logic, and unrelated merge-train config readers.
7. **CONFIRMED** (`scripts/lib/e2e/live/commands.ts:226`, gain=6, effort=4, priority=42, filed `#3372`): SRP/KISS violation: 313-line live-e2e commands module mixes spike checks, mini-campaign grading, and an 86-line runLive() orchestrator with >=29 control-flow branches.
8. **CONFIRMED** (`scripts/lib/merge-gate/pr-readiness.ts:196`, gain=6, effort=4, priority=42, filed `#3373`): SRP/KISS violation: 302-line readiness module combines reader wiring, approval freshness, fallback workflow-run synthesis, and an 18-branch evaluateReadiness() function.
9. **CONFIRMED** (`scripts/lib/e2e/live/attestation.ts:50`, gain=5, effort=3, priority=40, filed `#3374`): KISS violation: validateAttestation() packs 34 if statements and 1 loop (CC >= 36) into a single 62-line flat validation function.
10. **CONFIRMED** (`scripts/lib/worker-json/validate.ts:12`, gain=5, effort=3, priority=40, filed `#3375`): OCP violation: 7-branch switch (role) in validateWorker() and duplicated role tables in constants.ts/types.ts require multi-site edits for every new worker role.

## Calibration notes

| Principle | Estimated satisfaction | Basis across the 44 scanned files (`e2e`, `merge-gate`, `worker-json`) |
|---|---:|---|
| SRP | 70% | 37 of 44 scanned non-test TS files are under 300 lines with focused single responsibilities, while 7 files (43% of total LOC: `fake-forge.ts` 830L, `runner.ts` 411L, `merge-risk.ts` 410L, `merge-train.ts` 381L, `ci-verdict.ts` 349L, `live/commands.ts` 313L, `pr-readiness.ts` 302L) exceed 300 lines and mix 3-5 concerns each. |
| OCP | 82% | Most modules use extensible data tables (`PR_FIELDS`, `ISSUE_FIELDS`, `PATH_RULES`, `REQUIRED_CASES`), while 4 dispatch sites rely on tag-switching chains edited per variant (`fake-forge.ts` `handle`/`porcelainForm`, `runner.ts` `runForgeEvent`, `worker-json/validate.ts` `validateWorker`, `falsifiable.ts` `proveTag`). |
| ISP | 95% | No interface or abstract class exceeds 7 required methods; `ReadinessReader` (6 methods) is already narrowed to `ApprovalReader` via `Pick`, and `ForgeContext`'s 8 hooks are all optional so callers never stub unused members. |
| DIP | 88% | Core merge-gate and e2e domain logic cleanly injects reader/clock/context abstractions; only top-level I/O wrappers (`live/commands.ts`, `live/sandbox.ts`, `runner.ts`, `review-artifact.ts`, `review-independence.ts`) invoke `spawnSync`/`fs`/`realGit` directly. |
| DRY | 80% | Most utilities are shared cleanly, with one concentrated DRY cluster in `worker-json` (7-way duplicated role validator envelope/status/`partial` preamble and 34 repeated enum-field checks) plus minor small-helper repetition (`isObject`, `readLog`/`readForgeLog`). |
| KISS | 72% | Most helper functions are concise and readable, while ~12 core functions exceed cyclomatic complexity 10, with severe concentrations in `fake-forge.ts` (`handle`, `porcelainForm`), `live/attestation.ts` (`validateAttestation`), `live/commands.ts` (`runLive`), `runner.ts` (`runForgeEvent`, `runScenario`), `pr-readiness.ts` (`evaluateReadiness`), and `merge-train.ts` (`classifyPr`, `parseQueue`). |
| YAGNI | 95% | Lean across all 44 files; only 1 unused import (`isBlackholeBranchName` in `merge-risk.ts:5`) and 1 unused generic type parameter (`<T>` on `itemErrors` in `live/attestation.ts:44`) were found. |
