---
type: plan
summary: "Prefix three unprefixed CLI script calls in playbook prose with bun run so the build bundles and rewrites them, and extend V-INVOKE-01 to flag any further bare backticked script call (issue #2680)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2680"
created: 2026-12-22
last_updated: 2026-12-22
---

# Plan - Issue #2680

## Objective

Three runtime CLI calls in playbook prose (`scripts/new-file-test-pairing.ts`, `scripts/v-test09-hooks-claim.ts`, `scripts/decision-journal.ts`) omit the `bun run ` prefix that `INVOCATION_RE` (`scripts/lib/script-invocations.ts`) requires. The build therefore never copies those scripts into any of the 7 plugin bundles and never rewrites the call to the `${BLACKHOLE_PLUGIN_ROOT}` expression, so reviewer mechanical backstops and archive journal lookups hit missing-file errors in every consumer repo.

Approach (retroactive plan: the implementation exists as PR #2685, plan phase was skipped, so this plan records the approach that PR takes):

1. Prefix the three prose calls with `bun run ` in `src/`, then regenerate all bundles with `bun run build`.
2. Add a regression guard to the existing V-INVOKE-01 check (`findUnbundledBareCalls` in `scripts/checks/playbook-invocation.check.ts`): flag a backticked bare `scripts/<x>.ts <args>` call whose script no prose runs with `bun [run]` (so it is absent from every bundle). A bare call of an already bundled script is a citation and stays allowed; `scripts/eval-lock.ts` is a maintainer-only exemption. Widen the sweep dirs to `audit-modules/`, `gate-modules/`, `planner-tracks/`, which ship and were previously unswept.
3. Update the V-INVOKE-01 row text in `src/references/blackhole-vcodes.md`, and re-record the one eval fixture whose composed inputs changed.

Pareto: gain 8, effort 2, priority 72 (issue body).

## Touch-Paths
- `src/references/audits/02-tdd-testing-baselines.md`
- `src/references/audit-modules/30-v-test09-hooks-claim-audit.md`
- `src/references/status-page.md`
- `src/references/blackhole-vcodes.md`
- `scripts/checks/playbook-invocation.check.ts`
- `scripts/verify.playbook-invocation.test.ts`
- `documentation/reference/check-utils-blast-radius.md`
- `documentation/reference/enforcement-inventory.json`
- `fixtures/evals/fixtures.lock.json`
- `fixtures/evals/workers/implementer-tdd-and-branch/`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
- `src/references/blackhole-vcodes.md` V-INVOKE-01 row: documents the new bare-call rule and widened sweep dirs (compiled copies regenerate by build).
- `documentation/reference/check-utils-blast-radius.md` and `documentation/reference/enforcement-inventory.json`: generated reference docs refreshed for the changed check module.
- No ADR change: V-INVOKE-01 stays under ADR-056 (no decision reversed).

## Task Breakdown
- [ ] **T1 Failing regression test first**: add a `findUnbundledBareCalls` describe block plus a `checkPlaybookInvocation` case to `scripts/verify.playbook-invocation.test.ts` (flags bare call with flag, subcommand, `scripts/lib/` path and a line-wrapped backtick span; allows `bun run`/`bun` calls, argument-less citation, bundled script, `scripts/eval-lock.ts`, `.sh`). — **AC**: before T3 lands, `bun test scripts/verify.playbook-invocation.test.ts` fails on the new cases (import of `findUnbundledBareCalls` unresolved); after T3 it passes.
- [ ] **T2 Prefix the three prose calls**: in `src/references/audits/02-tdd-testing-baselines.md`, `src/references/audit-modules/30-v-test09-hooks-claim-audit.md` and `src/references/status-page.md`, change the bare calls to `bun run scripts/<name>.ts ...`. — **AC**: `grep -nE '(^|[^n] )scripts/(new-file-test-pairing|v-test09-hooks-claim|decision-journal)\.ts ' src/references/audits/02-tdd-testing-baselines.md src/references/audit-modules/30-v-test09-hooks-claim-audit.md src/references/status-page.md` shows only `bun run`-prefixed hits (zero bare calls; scope: those three files, no exemptions).
- [ ] **T3 Implement the guard**: in `scripts/checks/playbook-invocation.check.ts` export `findUnbundledBareCalls(content, label, bundled)`, add `MAINTAINER_SCRIPTS = {scripts/eval-lock.ts}`, widen `SWEEP_DIRS`, and default `bundled` to `listInvokedScripts(src)` inside `checkPlaybookInvocation`. — **AC**: the T1 tests pass; `runChecks()` on the live tree reports V-INVOKE-01 `ok: true`.
- [ ] **T4 Document the rule**: extend the V-INVOKE-01 row in `src/references/blackhole-vcodes.md` (severity stays BLOCK). — **AC**: `grep -nF 'V-INVOKE-01' src/references/blackhole-vcodes.md` row names the bare-call rule, the `eval-lock.ts` exemption and `audit-modules/`, `gate-modules/`, `planner-tracks/`; row severity column is still `BLOCK`.
- [ ] **T5 Rebuild bundles**: run `bun run build` so the three scripts and their relative imports ship and compiled prose is rewritten. — **AC**: for each of the 7 bundles (`plugins/blackhole-claude`, `plugins/blackhole`, `.cursor`, `codex-skills`, `plugins/blackhole-agent-plugins`, `plugins/blackhole-minimal`, `plugins/blackhole-pi`), `scripts/new-file-test-pairing.ts`, `scripts/v-test09-hooks-claim.ts` and `scripts/decision-journal.ts` exist, and the compiled calls use the bundle's `${BLACKHOLE_PLUGIN_ROOT}` expression (`grep -rn 'bun run scripts/' <bundle>` for the three names returns zero unrewritten hits).
- [ ] **T6 Re-record affected eval and refresh generated docs**: re-record `implementer-tdd-and-branch` (composed inputs changed) and regenerate `documentation/reference/*`. — **AC**: `fixtures/evals/fixtures.lock.json` hashes match the rebuilt inputs (the eval-lock verify check passes) and `bun run verify` is green on CI for the PR head.
- [ ] **T7 Verify integrity**: CI on PR #2685 head. — **AC**: CI `verify` job green on the pushed head, quoted in the completion evidence; no file outside Touch-Paths and generated trees modified.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema or public-interface change; check module gains one export)
- ac_mapping: PASS (every task carries an **AC**)
- critical_files_exist / mitigation_concrete: N/A (Quick track emits neither section)
