---
type: plan
summary: "Add docs_governance.architecture_scope so a repo with one root ARCHITECTURE.md gets no V-ADA-01 for its package roots"
status: archived
outcome: implemented
review_trigger: "on issue-close #4140"
created: 2026-12-31
last_updated: 2026-12-31
issue: "#4140"
track: quick
---

# Plan - Issue #4140

## Objective
With `docs_governance.architecture_scope: "root"` in `.blackhole/config.json`, the companion-file audit reports no `V-ADA-01` for a package root without `ARCHITECTURE.md`. The setting is documented in `config-template.md`.

The finding for package roots comes only from reviewer prose: the `V-ADA-01` bullet of the companion-file audit module. The repair script `scripts/lib/companion-file-sync.ts` looks at the root file alone, so no code changes.

## Design (settled)
- One new key, `docs_governance.architecture_scope`. A key is needed because the issue asks for a setting and its documentation, and no single layout fits every repository.
- Two documented values: `"package"` (default, today's behaviour) and `"root"`. Only `"root"` changes behaviour. An absent key or any other value keeps the current behaviour (package roots are checked): prose cannot reject a value, so it falls to the stricter check.
- The root `ARCHITECTURE.md` stays required. The key has no effect when `docs_governance.enabled` does not resolve to `true`.
- With `"root"`, package roots are skipped whether or not the diff re-architects them: the first acceptance criterion carries no such condition, and no package allowlist is added.
- Only `V-ADA-01` changes. `V-ADA-05/06/07` keep their package rules.

## Touch-Paths
- `src/references/audit-modules/10-companion-file-audit.md`
- `src/references/config-template.md`
- `scripts/review-docs-contract.test.ts`
- `fixtures/evals/fixtures.lock.json`

plus all generated dist trees per `scripts/lib/build/targets.ts`

Not touched: `src/agents/reviewer.md`, `src/references/blackhole-vcodes.md` (the `V-ADA-01` row still holds), `scripts/lib/companion-file-sync.ts`, `scripts/lib/campaign-status/launch-config-rows.ts` (its claim stays on `enabled`, so the new key is listed under Other config) and `.blackhole/config.json`. Also `src/references/retired-config-keys.json`: its `added` map is optional, and listing the key there would make the config migration write it into consumer files.

## Documentation Impact
`src/references/config-template.md` is the documentation the issue asks for. No ADR: no accepted decision is reversed.

## Task Breakdown
1. **Baseline**: run `with-test-lock bun test scripts/review-docs-contract.test.ts`. **AC**: pass/fail counts quoted.
2. **Failing test** in `scripts/review-docs-contract.test.ts`, inside `describe('reviewer audit prose')`, using its `flat()` helper:
   - isolate the `V-ADA-01` bullet of `references/audit-modules/10-companion-file-audit.md` (split on the next bullet, `Decisions index currency`) and assert it names `docs_governance.architecture_scope` and `"root"`, says a package root without `ARCHITECTURE.md` is not a finding, and still names the repo root and `BLOCK`;
   - assert `parseConfigTemplateKeys` (exported by `scripts/checks/config-registration.check.ts`), applied to the unflattened `config-template.md`, contains `docs_governance.architecture_scope` (membership axis: the registration check reads the set with `templateKeys.has(k)`, `scripts/checks/config-registration.check.ts:90`).
   **AC**: both assertions fail before the prose edits.
3. **Audit module**: append to the `V-ADA-01` bullet, keeping its current sentence: `When docs_governance.architecture_scope is "root" (same config.json read as the Config gate), check the repo root only: a package root without ARCHITECTURE.md is not a finding. An absent key or any other value checks package roots too.` Use backticks as in the neighbouring bullets. **AC**: the module assertion passes.
4. **Config template**:
   - add a field row `docs_governance.architecture_scope` right after the `docs_governance.enabled` row: values `"package"` (default) and `"root"`; what `"root"` skips; root file still required; any other value behaves as the default; no effect when `enabled` does not resolve to `true`; a key because a repository's layout is its own;
   - in the `docs_governance` row, replace "the one key `enabled`, which switches all three together" with wording that says `enabled` switches all three and `architecture_scope` sets where the audit asks for `ARCHITECTURE.md`;
   - in the `docs_governance.enabled` row, reword "The block has no per-field toggles" to say that none of those three features has its own toggle.
   Keep the text generic: no consumer repository or package names.
   **AC**: the registration assertion passes; `grep -n "the one key" src/references/config-template.md` returns no match (no exemptions).
5. **Build and lock**: `with-test-lock bun run build`, then `bun run eval:lock write`. Not `redeclare` (it refuses a changed prompt input) and not `eval:record`. An advisory that a recorded fixture is not re-recorded is expected and does not fail the check.
   **AC**: `bun run eval:lock check` exits 0; the lock diff changes only entries that hash the audit module (hash of the module and `inputHash`); generated trees are committed.
6. **Verify**: `with-test-lock bun test scripts/review-docs-contract.test.ts`. The full suite and `verify` run in CI.
   **AC**: the spec is green locally and CI is green on the pushed head.

## Merge note (not a blocker)
Other open PRs edit `config-template.md` (#4069, #4070, #4071, #4088) and the eval lock (#4008, #4050, #4115). The work stays on a local branch until the open-PR count is under the cap. Then merge `main` in, run task 5 again, and never resolve the lock or a generated tree by hand.

## Sprint Contract
- `"root"` set: no `V-ADA-01` for a package root; the root file is still required.
- Key absent: behaviour unchanged.
- The key is documented in `config-template.md`.
