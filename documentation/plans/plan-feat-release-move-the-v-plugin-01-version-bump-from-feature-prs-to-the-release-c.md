---
type: plan
summary: "Make the version bump each repo's declared choice (release.version_bump, absent means at-cut): wire ADR-063's immediate class into the live cut, add the resolver and its three reads, then retire V-PLUGIN-01 once one real immediate cut is observed"
status: archived
outcome: implemented
review_trigger: "on issue-close #1628"
created: 2026-11-29
last_updated: 2026-11-30
---

# Plan - Issue #1628

## Objective
Make the version bump each repo's declared choice and retire ADR-030 mechanism 1 (`V-PLUGIN-01`) in blackhole's own repo, so the release cut is the only bumper (ADR-063 M5, open question 8). Mechanism 2 (advisory plugin-drift signal) is untouched.

**Owner decisions (binding, recorded on #1628, `/blackhole decide` round 2026-11-29):** "Concept approved, both steps, undeclared repos default to at-cut." Read as: design Option B of `.blackhole/designs/issue-1628.md` (B1 then B2) is approved; ADR-063 question 8 is answered yes; a repo that declares nothing is treated as `at-cut` (the plugin never writes a version bump there). The 2026-11-29 owner remark "it should be about all campaign, not only this one" is why the key and its reads ship to every consumer instead of a blackhole-only retirement. The earlier narrow plan (retire the audit only) is replaced.

Three PRs, strictly in this order:
1. **PR-A, make the premise true.** `decideCut` / `IMMEDIATE_PATHS = ['templates/hooks/']` exist only in the offline policy lib (`scripts/lib/release-policy.ts`). The live cut (`scripts/release-cadence.ts` -> `evaluateCadenceGate`, `scripts/lib/release-cadence.ts`) never calls it: below `CADENCE_THRESHOLD = 10` PRs the only early trigger is a PR that already bumped `package.json` (`versionBumpedSinceTag`), which is exactly what this issue removes. Wire the immediate class into the live gate by reusing `parseFirstParentLog`. This is the minimal slice of #1535 slice 1b needed here; it does not delete the AI-notes code or the gh listing.
2. **PR-B1, the contract (any time after PR-A).** Add `release.version_bump: "per-pr" | "at-cut"` (absent = `at-cut`), one resolver, and the three consumer-facing reads that assume a per-PR bump: the hot-file conflict rule, the `merge-risk` `release-tag` version trigger, the cache-refresh text. Carry the design as a new ADR. Blackhole's behaviour does not change as long as its live config declares `per-pr` (owner step below); audit 29 / `V-PLUGIN-01` stay untouched in this PR.
3. **PR-B2, the retirement (gated).** Only after PR-A is on `main` and one real immediate-class cut has been observed: retire audit 29 and the `V-PLUGIN-01` row, add the invariant test `IMMEDIATE_PATHS covers HOOKS_GLOB`, amend ADR-030, ADR-063 and ADR-065, update `ARCHITECTURE.md` and the runbook.

Constraints: no `.github/workflows/**` edit (checkout already has `fetch-depth: 0`); `IMMEDIATE_PATHS` and the version rule (`release-policy.ts`) are not changed; `earlyCutVersion` stays as a manual escape, only its documented rationale changes; ADR-063 question 6 (immediate class = all of `templates/hooks/**`) must stay as is, because the "one cut" guarantee depends on it.

**Replacement contract (the "one cut" guarantee, goes into the new ADR):** a change under `templates/hooks/**` merged to `main` ships under a new version in the first cut whose green Verify SHA contains it; that cut is immediate (ignores threshold, age and cooldown), so the exposure window is one Verify run plus one release-cadence run plus the marketplace pickup. A refused or half-done cut leaves a tracking issue (ADR-063 M8).

**Owner gates (no path is owner-labelled here).** There is no `contributor-contract.json` in this repo and no `.github/workflows/**` path in any PR. Held-path categories come from `merge-risk` and are `needs-chef` (orchestrator merges, not the `owner-approved` label): PR-A touches `scripts/release-cadence.ts` and `scripts/lib/release-cadence.ts` (`release-tag` category), and any PR changing a `package.json` `version` is `release-tag`. Orchestrator-only steps, which the implementer never performs: (a) before PR-B1 merges, set `"release": {"version_bump": "per-pr"}` in the live `.blackhole/config.json` (gitignored in this repo, so it is a per-machine step, not a commit); (b) after the observed cut, remove that declaration when PR-B2 merges; (c) the observation itself. Pareto: Gain 8, Effort 7, Priority = 8 x (11-7) = 32 (>= 30, proceed).

## Touch-Paths
PR-A (no gated path):
- `scripts/lib/release-cadence.ts` (`CadenceGateInput.immediatePending`, `evaluateCadenceGate`, `shouldRecheckAfterLock`)
- `scripts/release-cadence.ts` (`CadenceAnchor.immediatePending`, `resolveAnchor`, `cutRelease`, `dryRunStatus`, `prepareCadenceRelease`, `ReleaseCadenceDeps.pendingCommits`)
- `scripts/lib/release-cadence.test.ts`
- `scripts/release-cadence.test.ts`
- `documentation/runbooks/release-cadence.md` (immediate class is live)

PR-B1 (contract):
- `scripts/lib/version-bump-model.ts` (new: the one resolver)
- `scripts/lib/version-bump-model.test.ts` (new)
- `scripts/lib/merge-gate/merge-risk.ts` (`classifyMergeRisk` takes the model; the version trigger fires only for `at-cut`)
- `scripts/lib/merge-gate/merge-risk.test.ts`
- `scripts/merge-risk.ts` (`--config <abs config.json>` flag, resolved through the resolver)
- `scripts/doctor.ts` (new `D-RELEASE-01`: invalid `release.version_bump`, modelled on `D-PRSIZING-01`)
- `scripts/doctor.test.ts` (cases for `D-RELEASE-01`, beside `checkPrSizing`)
- `src/references/config-template.md` (register `release` and `release.version_bump`, V-CONFIG-02)
- `src/references/merge-conflict-protocol.md` (Hot files: the `package.json` bullet)
- `src/references/merge-risk.md` (the `release-tag` row and the invocation line)
- `src/references/blackhole-protocol.md` (Installed plugin cache refresh bullet)
- `documentation/decisions/ADR-072-version-bump-is-each-repos-declared-release-model.md` (new, carried from `.blackhole/staged/1628/`; number re-checked at carry, V-ADR-05)
- `documentation/decisions/INDEX.md` (row for the new ADR)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

PR-B2 (retirement, gated on the observed cut):
- `src/references/audit-modules/29-plugin-cache-version-bump-audit.md` (delete)
- `src/agents/reviewer.md` (delete the `V-PLUGIN-01` stub)
- `src/references/blackhole-vcodes.md` (delete the `V-PLUGIN-01` row)
- `scripts/lib/audit-module-triggers.ts` (remove the two module-29 entries; export `HOOKS_GLOB`, module 30 keeps using it)
- `scripts/lib/audit-module-triggers.test.ts`, `scripts/audit-context.test.ts`, `scripts/verify.audit-modules.test.ts`
- `scripts/lib/release-policy.test.ts` (new invariant: `IMMEDIATE_PATHS` covers `HOOKS_GLOB`)
- `scripts/verify.v-test09-hooks-claim.test.ts` (only if its `### 29.` fixture breaks)
- `scripts/lib/build/facts.ts` (`VCODE_TABLE_ROW_COUNT`, `REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT`, re-derived)
- `ARCHITECTURE.md` (the Active Constraint that requires hooks PRs to bump)
- `documentation/decisions/ADR-030-plugin-cache-version-bump-gate.md`, `ADR-063-zero-token-automatic-release-pipeline.md`, `ADR-065-no-blocking-pretooluse-guards.md` (post-acceptance amendments), `documentation/decisions/INDEX.md` (rows mirror edited `summary:`)
- `documentation/runbooks/release-cadence.md` (the early-cut sentence that cites `V-PLUGIN-01 / ADR-030`)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Historical records that name `V-PLUGIN-01` (`documentation/audits/*`, other ADRs, `documentation/plans/*`, `documentation/investigations/*`) are not edited.

## Documentation Impact
New ADR (search-before-write: ADR-030 and ADR-063 own the old decision, neither owns the per-repo contract). Amended: ADR-030, ADR-063, ADR-065, `ARCHITECTURE.md`, `documentation/runbooks/release-cadence.md`, `src/references/config-template.md`, `documentation/decisions/INDEX.md`. Story impact: blackhole has no user-story catalog; `Story: none`.

## Critical Files
- `scripts/release-cadence.ts`
- `scripts/lib/release-cadence.ts`
- `scripts/lib/release-policy.ts`
- `scripts/lib/merge-gate/merge-risk.ts`
- `scripts/lib/audit-module-triggers.ts`
- `scripts/lib/build/facts.ts`
- `src/references/merge-conflict-protocol.md`
- `src/agents/reviewer.md`
- `documentation/decisions/ADR-030-plugin-cache-version-bump-gate.md`
- `documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md`

## Codebase Conventions
- **Reuse the policy lib (V-INT-02/V-DRY-01):** immediate detection goes through `parseFirstParentLog` and `FIRST_PARENT_LOG_FORMAT` (`scripts/lib/release-policy.ts`); `reportPolicy` in `scripts/release-policy.ts` is the model for the `git log --first-parent --name-only` command. Do not copy `isImmediate`.
- **Data-structure orientation (issue #917):** `IMMEDIATE_PATHS` is a prefix-rule array read by `matchesPathRule(file, rules)` (`scripts/lib/release-policy.ts`, `rules.some(rule => rule.endsWith('/') ? file.startsWith(rule) : file === rule)`); `HOOKS_GLOB` is the glob `'templates/hooks/**'` (`scripts/lib/audit-module-triggers.ts:33`). The invariant compares the glob with its trailing `**` stripped against the array's members, never the reverse. `PendingCommit.immediate` is the computed boolean; tests assert on that field.
- **Injected deps:** `ReleaseCadenceDeps` (`createDefaultReleaseCadenceDeps`) takes every side effect as a dep; add `pendingCommits(latestTag)` there, not an inline `execSync`. `evaluateCadenceGate` and `shouldRecheckAfterLock` stay pure with table tests.
- **Freshness stays the cut's:** `cutRelease` already requires `deps.verifySucceeded(headSha())`; an unverified immediate commit waits for the next `workflow_run`. No second freshness path.
- **One resolver, no second parser:** `readVersionBump(config)` in `scripts/lib/version-bump-model.ts` follows the `readPrSizing` idiom (`scripts/lib/pr-sizing.ts`): typed reader, absent block = default, wrong type refused with the full key path, surfaced by a `scripts/doctor.ts` check (`D-PRSIZING-01` is the model). The conflict-rule and refresh prose cite the config-template row, they do not restate parsing.
- **Config registration (V-CONFIG-02):** every new key gets a row in `src/references/config-template.md`'s field table (`scripts/checks/config-registration.check.ts`).
- **Audit-module registry:** modules live in `AUDIT_TRIGGER_GLOBS` and `AUDIT_MODULE_TRIGGERS` (`scripts/lib/audit-module-triggers.ts`), the list in `scripts/verify.audit-modules.test.ts`, the stub in `src/agents/reviewer.md`, and the count `REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT`. Removal touches all of them together; module 30 keeps `HOOKS_GLOB`.
- **Facts pairs:** `VCODE_TABLE_ROW_COUNT` and `REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT` each pair with an independent scan; re-derive from the live scan at implement time, never write a literal pair at plan time.
- **ADR rules:** status stays `accepted` (V-ADR-01 enum); amendments go under `## Post-acceptance amendments`; `supersedes_adr: [ADR-030]` triggers V-ADR-06 leg 1, which the ADR-030 amendment satisfies by naming the reversed decision and the owner agreement; ADR number collisions are WARN V-ADR-05, re-check at carry (numbers 066 to 071 are claimed by other in-flight issues).
- **Build output is generated:** `bun run build` regenerates every dist tree; run it twice, the second run must leave no diff.

## Database/API Schema Changes
None for a database. Interfaces: `CadenceGateInput` gains optional `immediatePending?: boolean` (default `false`); `shouldRecheckAfterLock` gains an optional trailing `immediatePending` pair (default `false`); `ReleaseCadenceDeps` gains `pendingCommits: (latestTag: string | null) => PendingCommit[]`; `CadenceAnchor` gains `immediatePending: boolean`; `classifyMergeRisk` input gains optional `versionBump?: 'per-pr' | 'at-cut'` (default `at-cut`); `merge-risk.ts` gains `--config`; config gains `release.version_bump`. Consumers (grep at plan time): the cadence functions are imported by `scripts/release-cadence.ts` and the two test files; `classifyMergeRisk` by `scripts/merge-risk.ts` and its test.

## Execution Strategy & Stop Conditions
- If any existing `evaluateCadenceGate` table case changes result with `immediatePending` unset, then stop and revert the signature change: backward compatibility is the contract.
- If, after PR-A, `bun run release-cadence --json` on a fixture history holding one `fix(hooks):` commit that touches `templates/hooks/**` and no version bump does not report `wouldCut: true`, then abort PR-B1 and PR-B2 and return the plan for revision.
- If PR-B1 changes `classifyMergeRisk` output for a diff with no `package.json` version change, then revert: only the version trigger may depend on the model.
- If the live `.blackhole/config.json` does not declare `release.version_bump: "per-pr"` when PR-B1 is about to merge, then halt the merge and return `blocked` naming that orchestrator step; the merge-risk and conflict-rule behaviour for this repo would otherwise flip early.
- If no real cut has been observed whose range holds an immediate-class commit and whose `package.json` `version` was not bumped by a PR (workflow_run log plus `gh release view` quoted on #1628), then do not open PR-B2; return `blocked` naming the missing observation.
- If ADR-063 question 6 is narrowed to `fix(hooks)` only, then stop PR-B2: the one-cut guarantee fails for hook refactors and a replacement gate is needed instead of a retirement.
- If removing the module-29 trigger changes the required-module list for any diff that does not touch `templates/hooks/**`, then stop: only module 29's own entries may disappear.
- If `bun run build` leaves a diff on its second run, then stop and revert the last edit; never hand-edit generated trees.
- If `bun run verify` fails on `VCODE_TABLE_ROW_COUNT` or `REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT`, then re-derive from the independent scan and set the constant to the scanned value.
- If a path under `.github/workflows/**` appears in any PR diff, then abort that PR: it is owner-gated and out of scope.
- If free memory is below 2.5 GB or load per core is above 2.0 before a test or build, then wait 60 s and re-check for up to 30 min, then return `blocked` naming the floor.

## Task Breakdown
PR-A
- [ ] **T1. Failing tests (TDD red).** In `scripts/lib/release-cadence.test.ts` add table cases: `immediatePending: true`, 1 pending PR, below threshold, no force, no early cut -> `'cut'`; `skipReleaseOnHead: true` with `immediatePending: true` below threshold -> `'skip'`; `immediatePending: true` with 0 PRs -> `'no-op'`; every existing case unchanged when the field is omitted; `shouldRecheckAfterLock` true when both reads are immediate. In `scripts/release-cadence.test.ts` add: `resolveAnchor` with a fake `pendingCommits` returning a commit that touches `templates/hooks/x.ts` sets `immediatePending === true`; a lone `chore(release): ... [skip release]` commit sets it `false`; `cutRelease` with one pending PR, immediate, `verifySucceeded -> true` reaches `tagRelease`, and with `verifySucceeded -> false` logs the freshness skip and does not tag. **AC**: `bun test scripts/lib/release-cadence.test.ts scripts/release-cadence.test.ts` shows the new cases failing for the expected reason (unknown field or gate returns `no-op`) before T2.
- [ ] **T2. Wire the immediate class.** Implement the interface changes listed above; `pendingCommits` default dep runs `git log --first-parent --name-only --format=${FIRST_PARENT_LOG_FORMAT} ${tag}..HEAD` (no range when the tag is null) through `parseFirstParentLog`; `resolveAnchor` sets `immediatePending = commits.some(c => !c.isReleaseCommit && c.immediate)`; `evaluateCadenceGate` returns `'cut'` for `immediatePending && mergedPrCount >= 1` right after the `skip` check; `dryRunStatus --json` prints `immediatePending`. **AC**: the T1 tests pass; `rg -n "templates/hooks" scripts/release-cadence.ts scripts/lib/release-cadence.ts` returns no match (scope: those two files, no exemptions), proving no second classifier.
- [ ] **T3. Runbook and PR-A gates.** `documentation/runbooks/release-cadence.md`: state that a pending immediate-class commit (`templates/hooks/**`, `fix(hooks)`, `*(security)`, `Release: immediate`) cuts on the next verified run without waiting for the threshold, and that a `package.json` above the latest tag stays a manual early-cut path. **AC**: `rg -n "immediate" documentation/runbooks/release-cadence.md` shows the paragraph; `bun run verify` exits 0; `bun run build` run twice leaves the second run with no new `git status --porcelain` entries; outputs quoted in the completion evidence.

PR-B1
- [ ] **T4. Resolver (TDD red first).** New `scripts/lib/version-bump-model.ts` exporting `readVersionBump(config: unknown)` returning `{ model, declared }`; test file covers: no `release` block -> `at-cut`, `declared: false`; `per-pr`; `at-cut`; `release: null`; wrong type and unknown value refused with the key path `release.version_bump`. **AC**: `bun test scripts/lib/version-bump-model.test.ts` is red before the module exists and green after.
- [ ] **T5. Merge-risk reads the model.** `classifyMergeRisk` gets `versionBump` (default `at-cut`); the `package.json` version-change trigger adds `release-tag` only for `at-cut`; `scripts/merge-risk.ts --config <abs config.json>` resolves it through `readVersionBump`. Add cases to `scripts/lib/merge-gate/merge-risk.test.ts`: a version-only patch is held under `at-cut` and under no model, routine under `per-pr`; a diff without a version change is identical under both. **AC**: `bun test scripts/lib/merge-gate/merge-risk.test.ts` green including the new cases; the existing `release-tag` path cases (`scripts/release.ts`, `scripts/release-cadence.ts`, `scripts/lib/release-cadence.ts`, `.github/releases/`) still return `release-tag` under both models.
- [ ] **T6. Config row, doctor check, prose reads.** Register `release` and `release.version_bump` in `src/references/config-template.md` (absent = `at-cut`; `per-pr` keeps today's bump; meaning of each); add `D-RELEASE-01` to `scripts/doctor.ts` with its cases in `scripts/doctor.test.ts`; edit the Hot files `package.json` bullet in `src/references/merge-conflict-protocol.md` (`per-pr`: today's `max(target, child)`; otherwise keep the target's `version`, never author a bump), the `release-tag` row and invocation in `src/references/merge-risk.md`, and the cache-refresh bullet in `src/references/blackhole-protocol.md` (`at-cut`: the next immediate cut bumps, then `/plugin update`). **AC**: `bun run verify` exits 0 (V-CONFIG-02 registration, doctor check count, content gates); `rg -n "max\(target" src/references/merge-conflict-protocol.md` shows the sentence only inside the `per-pr` branch (scope: that file, exemption: none).
- [ ] **T7. New ADR and PR-B1 gates.** Carry `.blackhole/staged/1628/ADR-072-version-bump-is-each-repos-declared-release-model.md` plus its `documentation/decisions/INDEX.md` row (implementer carry step); re-check the ADR number against `origin/main` and open PRs, renumber file, heading and INDEX row together if taken. **AC**: `bun run verify` green including V-ADR-01, V-ADR-02, V-ADR-05; `bun run build` twice with an empty second diff; a PR comment cites the orchestrator's `per-pr` declaration step was done.

PR-B2 (blocked until PR-A is on `main` and the cut was observed)
- [ ] **T8. Retire the audit (TDD red first).** Update `scripts/lib/audit-module-triggers.test.ts` (hooks-only diff now requires only module 30), `scripts/audit-context.test.ts` (the line asserting module 29) and `scripts/verify.audit-modules.test.ts` (drop module 29 and `'V-PLUGIN-01'`); add the invariant to `scripts/lib/release-policy.test.ts`: `IMMEDIATE_PATHS.includes(HOOKS_GLOB.replace(/\*\*$/, ''))` with `HOOKS_GLOB` exported from `scripts/lib/audit-module-triggers.ts`. Run red, then delete module 29 and its `reviewer.md` stub, delete the `V-PLUGIN-01` row, remove the two registry entries, set the two facts constants to the live scan value. **AC**: `rg -n "V-PLUGIN-01|29-plugin-cache" src scripts templates` is empty (scope: `src/`, `scripts/`, `templates/`; exemption: none; `documentation/` history out of scope by design); `bun test scripts/lib/audit-module-triggers.test.ts scripts/audit-context.test.ts scripts/verify.audit-modules.test.ts scripts/lib/release-policy.test.ts` green.
- [ ] **T9. ADR amendments and prose.** ADR-030: dated amendment, mechanism 1 retired by owner agreement (cite the #1628 decision comment URL), the cache-contract argument (the cache is version-keyed, so a hooks change reaches an installation only through a cut; with PR-A live the window is merge -> Verify -> cut job -> publish -> marketplace pickup, one cut; mechanism 2 still flags content drift; residual: a red or missing Verify delays the cut until green, mitigated by the backstop cron and `force`; project-scope installs are unchanged), pointer from the "accepted friction" sentence, `summary:` and `last_updated`. ADR-063: question 8 answered yes, the line saying ADR-030 mechanism 1 is "amended only if the owner answers question 8" resolved, `last_updated`. ADR-065: drop `V-PLUGIN-01` from its Kept list. `ARCHITECTURE.md`: replace the Active Constraint that requires hooks PRs to bump with the one-cut guarantee. Runbook: replace the early-cut sentence that cites `V-PLUGIN-01 / ADR-030`. `documentation/decisions/INDEX.md` rows mirror edited `summary:` verbatim. **AC**: `bun run verify` green; `rg -n "V-PLUGIN-01 / ADR-030" documentation/runbooks/release-cadence.md` is empty.
- [ ] **T10. PR-B2 gates and proof.** **AC**: `bun run build` twice with an empty second diff; `bun run verify` exits 0; the observed-cut evidence (workflow_run log line, `gh release view` for the release, the commit range) is quoted in the PR body; Scout Check recorded.

## Sprint Contract
PR-A is behaviour-preserving except that an immediate-class commit now cuts at the next verified run. PR-B1 changes nothing observable in this repo while its live config declares `per-pr`, and makes every other campaign stop writing or silently accepting version bumps. PR-B2 merges only with the observed cut cited. Definition of done: no `V-PLUGIN-01` in `src/`, `scripts/`, `templates/`; a hooks-only PR merges without touching `package.json` and still ships via an immediate cut; `release.version_bump` documented, resolved once, read by the three surfaces; ADR-030, ADR-063, ADR-065 and the new ADR record the change; `bun run verify` green on CI.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS (config row, doctor test, facts constants and audit registry companions are all listed) |
