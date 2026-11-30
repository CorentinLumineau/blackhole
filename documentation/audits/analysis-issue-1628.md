---
type: analysis
status: current
created: 2026-11-30
last_updated: 2026-11-30
review_trigger: "on file change"
issue: 1628
confidence: 90
computed_at_revision: 1
---

# Issue #1628 Analysis - version-bump assumptions shipped to every campaign

Base: `origin/main` 891bfeaaa (v0.40.0). Method: read of the four surfaces and their tests, no suite run.

## Conventions Catalog

| Pattern | Source | Finding |
|---|---|---|
| Hot-file rule writes a bump | `src/references/merge-conflict-protocol.md` Hot files, `package.json` bullet | Sets `version` to `max(target_branch, child)`, bumped above the target's, in every campaign. Wrong in a repo whose cut bumps (ADR-063 consumer-impositions row 3). |
| Blanket release hold | `src/references/merge-risk.md` `release-tag` row; `scripts/lib/merge-gate/merge-risk.ts` (`versionChanged`, the `package.json` patch branch) | Any non-test `package.json` patch changing `version` is held `needs-chef`, so every PR `V-PLUGIN-01` forces to bump is also held. Pure function `classifyMergeRisk({ files, patches, headRef })`; the CLI `scripts/merge-risk.ts` reads no config. |
| Reviewer BLOCK | `src/references/audit-modules/29-plugin-cache-version-bump-audit.md`, `src/agents/reviewer.md` stub, `src/references/blackhole-vcodes.md` row, `scripts/lib/audit-module-triggers.ts` (`HOOKS_GLOB = 'templates/hooks/**'`) | Vacuous in consumers only because they have no `templates/hooks/`. Module 30 shares `HOOKS_GLOB`. Registry touch points: `AUDIT_TRIGGER_GLOBS`, `AUDIT_MODULE_TRIGGERS`, `scripts/verify.audit-modules.test.ts`, `REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT`, `VCODE_TABLE_ROW_COUNT`. |
| Refresh text | `src/references/blackhole-protocol.md` Installed plugin cache refresh bullet | Tells the reader to bump `package.json` then rebuild. |
| Typed config reader precedent | `scripts/lib/pr-sizing.ts` (`readPrSizing`), `scripts/doctor.ts` `D-PRSIZING-01`, `src/references/config-template.md` field table (V-CONFIG-02) | The idiom to reuse for `release.version_bump`. |

## Architecture Coherence

- **The immediate cut is not live (premise of the issue is false today).** `IMMEDIATE_PATHS = ['templates/hooks/']`, `isImmediate`, `parseFirstParentLog` and `decideCut` exist in `scripts/lib/release-policy.ts`, but the live gate (`evaluateCadenceGate` in `scripts/lib/release-cadence.ts`, driven by `scripts/release-cadence.ts`) cuts on 10 pending PRs, on `force`, or when `versionBumpedSinceTag`. That last trigger is the per-PR bump this issue removes. Retiring the bump first would leave a merged hooks fix inert until 10 PRs accumulate. #1622 landed only the `workflow_run` trigger; #1535 slice 1b is still open.
- **Blackhole's own config is not versioned.** `.gitignore` has `.blackhole/*`; CI sees no `.blackhole/config.json` (`scripts/checks/config-registration.check.ts` returns ok when it is absent). A "blackhole declares per-pr" step is therefore a per-machine orchestrator action, not a commit, and the default for an undeclared repo decides what CI-time and fresh-machine behaviour is. The owner chose `at-cut` as that default; that is safe for blackhole once the immediate class is live, and unsafe before it, which fixes the PR order (wire first).
- **Changed on `main` since the earlier plan base (9ddde44):** the release-notes rewrite touched `scripts/release-cadence.ts` and `scripts/lib/release-cadence.ts` (notes only, gate unchanged); `config-template.md` gained the `pr_sizing` rows; the `release-tag` merge-risk category still lists both cadence files, so PR-A is held `needs-chef`.
- **Candidate Active Constraint (Trigger B, ADR-012 E3), scored against the cross-cutting heuristic:** "Version bumps follow each repo's declared `release.version_bump`; the plugin never authors a bump in a repo that declares nothing." Breadth: yes (conflict protocol, merge-risk, protocol text, reviewer). Enforcement stakes: no BLOCK V-code backs it yet. Foreclosure: yes (rules out per-PR bumping as a universal default). Score 2 of 3, promote at B2 when the invariant test exists, when it replaces the current `ARCHITECTURE.md` bump constraint; not staged now so the live constraint is not contradicted before B2.

## Risks

- A red or missing Verify on `main` delays an immediate cut until green; bounded by the backstop cron and `force`.
- Project-scope installs are not refreshed by marketplace `autoUpdate` (ADR-063 question 12), unchanged.
- ADR numbers 066 to 071 are claimed by other in-flight issues; this work claims 072 and re-checks V-ADR-05 at carry.
