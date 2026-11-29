---
type: plan
summary: "Wire ADR-063's immediate class into the live release cut, then retire V-PLUGIN-01 so the release cut is the only version bumper (ADR-030 mechanism 1 retired; owner agreement gates the retirement PR)"
status: current
review_trigger: "on issue-close #1628"
created: 2026-11-29
last_updated: 2026-11-29
---

# Plan - Issue #1628

## Objective
Retire ADR-030 mechanism 1 (`V-PLUGIN-01`, the BLOCK that makes every `templates/hooks/**` diff bump `package.json`'s `version`) and let the release cut be the only bumper, as ADR-063 M5 already says ("the pipeline is the bumper") and ADR-063 open question 8 proposes. Keep ADR-030 mechanism 2 (advisory plugin-drift signal) untouched. Two parts, in order:

1. **Make the premise true first.** The issue says "ADR-063 already classifies hooks commits as an immediate cut". That is true only in the unwired policy library: `decideCut` / `IMMEDIATE_PATHS = ['templates/hooks/']` (`scripts/lib/release-policy.ts:38,151`) exists, but the live cut (`scripts/release-cadence.ts:cutRelease` -> `evaluateCadenceGate`, `scripts/lib/release-cadence.ts:66-71`) never calls it: it cuts only at `CADENCE_THRESHOLD = 10` PRs, on `force`, or when `package.json` is already above the latest tag (the per-PR bump itself is today's only early-cut trigger). #1622 landed only the `workflow_run` trigger. Retiring the bump without wiring the immediate class would leave a merged hooks fix inert in the version-keyed plugin cache until 10 PRs accumulate, which is exactly the ADR-030 failure. So wire the immediate class into the live gate (reusing `parseFirstParentLog`, no second classifier).
2. **Then retire the gate**: remove the V-PLUGIN-01 audit, V-code row, trigger entries, tests and facts; amend ADR-030 (mechanism 1 retired, with the cache-contract coverage argument) and ADR-063 (question 8 answered); update the runbook.

Constraints: no workflow edit (checkout already has `fetch-depth: 0`; `.github/workflows/**` stays untouched, so nothing here is owner-gated by path); do not change IMMEDIATE_PATHS or the version rule; the early-cut path (`earlyCutVersion`) stays as a manual escape, only its documented rationale changes.

**Owner gate (not a path gate).** The issue's own text: "This changes a reviewer gate and the plugin-cache contract (ADR-030), so record the owner's agreement first." ADR-063 question 8 is unanswered in the ADR and the only owner comment on #1628 is "Depends on #1622" (satisfied: closed 2026-11-26). Task 1 (wiring) is safe alone and merges first as PR-A. Task 3-5 (retirement, PR-B) must not merge until the owner's agreement is recorded on #1628 (issue comment or ADR-063 question 8 answer) and cited in PR-B's body. The orchestrator owns that card; the implementer only checks the citation exists. Pareto: Gain 8, Effort 6, Priority = 8 x (11-6) = 40 (>= 30, proceed).

## Touch-Paths
PR-A (wiring, no owner gate):
- `scripts/lib/release-cadence.ts` (add `immediatePending` to `CadenceGateInput`, `evaluateCadenceGate`, `shouldRecheckAfterLock`)
- `scripts/release-cadence.ts` (anchor computes `immediatePending`; `cutRelease`, `dryRunStatus`, `prepareCadenceRelease` pass it; new dep `pendingCommits`)
- `scripts/lib/release-cadence.test.ts`
- `scripts/release-cadence.test.ts`
- `documentation/runbooks/release-cadence.md` (immediate class is live; early-cut wording)

PR-B (retirement, needs the recorded owner agreement):
- `src/references/audit-modules/29-plugin-cache-version-bump-audit.md` (delete)
- `src/agents/reviewer.md` (delete the V-PLUGIN-01 stub, lines ~113-115)
- `src/references/blackhole-vcodes.md` (delete the V-PLUGIN-01 row)
- `scripts/lib/audit-module-triggers.ts` (remove the two `29-plugin-cache-version-bump-audit.md` entries; keep `HOOKS_GLOB`, module 30 uses it)
- `scripts/lib/audit-module-triggers.test.ts`
- `scripts/audit-context.test.ts`
- `scripts/verify.audit-modules.test.ts`
- `scripts/verify.v-test09-hooks-claim.test.ts` (only if its `### 29.` fixture breaks; otherwise untouched)
- `scripts/lib/build/facts.ts` (`VCODE_TABLE_ROW_COUNT`, `REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT`: re-derive, see Task 4)
- `documentation/decisions/ADR-030-plugin-cache-version-bump-gate.md` (post-acceptance amendment)
- `documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md` (question 8 answered, line-36 sentence, `last_updated`)
- `documentation/decisions/INDEX.md` (rows mirror each ADR's `summary:` verbatim if it changes)
- `documentation/runbooks/release-cadence.md` (lines ~88-90 V-PLUGIN-01 reference)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (do not hand-edit; produced by `bun run build`)

Historical records that name V-PLUGIN-01 (`documentation/audits/*`, ADR-040/041/042/043/044/045/047/065, `documentation/plans/*`, `documentation/investigations/*`) are NOT edited: they describe past state.

## Documentation Impact
`ADR-030` (amendment), `ADR-063` (Q8), `documentation/decisions/INDEX.md`, `documentation/runbooks/release-cadence.md`. No new file under `documentation/` (search-before-write: both ADRs exist; no doc covers the retirement). `documentation/INDEX.md` summary rows for the two ADRs mirror frontmatter only if `summary:` is edited. `templates/hooks/README.md` does not mention the bump: no change.

## Critical Files
- `scripts/release-cadence.ts`
- `scripts/lib/release-cadence.ts`
- `scripts/lib/release-policy.ts`
- `scripts/lib/audit-module-triggers.ts`
- `scripts/lib/build/facts.ts`
- `src/agents/reviewer.md`
- `src/references/blackhole-vcodes.md`
- `documentation/decisions/ADR-030-plugin-cache-version-bump-gate.md`
- `documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md`

## Codebase Conventions
- **Reuse the policy lib, never re-classify (V-INT-02/V-DRY-01):** immediate detection goes through `parseFirstParentLog` + `FIRST_PARENT_LOG_FORMAT` (`scripts/lib/release-policy.ts:41,81`); `reportPolicy` (`scripts/release-policy.ts:41-70`) is the model for building the log command (`git log --first-parent --name-only --format=... <tag>..HEAD`). Do not copy `isImmediate`.
- **Injected deps:** `ReleaseCadenceDeps` (`scripts/release-cadence.ts`, `createDefaultReleaseCadenceDeps`) takes every side effect as a dep so tests inject fakes; add `pendingCommits(latestTag)` there, not an inline `execSync`.
- **Pure gate function:** `evaluateCadenceGate` / `shouldRecheckAfterLock` are pure with table tests in `scripts/lib/release-cadence.test.ts`; keep them pure.
- **Freshness stays the cut's:** `cutRelease` already requires `deps.verifySucceeded(headSha())` before cutting (`scripts/release-cadence.ts`, after the first gate); an immediate commit not yet verified therefore waits for the next `workflow_run`, which is the bound claimed in the ADR amendment. Do not add a second freshness path.
- **Data-structure orientation (issue #917):** `IMMEDIATE_PATHS` is a prefix-rule array read by `matchesPathRule(file, rules)` at `scripts/lib/release-policy.ts:73` (`rules.some(rule => rule.endsWith('/') ? file.startsWith(rule) : file === rule)`); membership means "file path starts with a rule", not the reverse. `PendingCommit.immediate` is the already-computed boolean; tests assert on that field, never re-test `IMMEDIATE_PATHS` membership.
- **Audit-module registry:** modules are registered in `AUDIT_TRIGGER_GLOBS` and `AUDIT_MODULE_TRIGGERS` (`scripts/lib/audit-module-triggers.ts:38-41,75-78`), listed by `scripts/verify.audit-modules.test.ts`, stubbed in `src/agents/reviewer.md`, and counted by `REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT` (V-AUDIT-01 Leg D, independent scan `scripts/checks/audit-modules.check.ts`). Removing a module touches all of them together.
- **V-code table:** `scripts/lib/build/facts.ts` `VCODE_TABLE_ROW_COUNT` is paired with an independent scan of `src/references/blackhole-vcodes.md`. Never write the count as a literal pair at plan time.
- **ADR amendments:** append `## Post-acceptance amendments` entries (ADR-030 already has one, 2026-09-06 / ADR-044); status stays `accepted` (V-ADR-01 enum: accepted | superseded | deprecated; this is a partial retirement of one mechanism, not a supersession of the ADR); `supersedes_adr: [ADR-030]` in this plan triggers V-ADR-06 leg 1, which the amendment satisfies by naming the reversed decision and the owner agreement.
- **Build output is generated:** `bun run build` regenerates every dist tree; never hand-edit them; run it twice, second run must leave no diff.

## Database/API Schema Changes
None. Interface changes: `CadenceGateInput` gains optional `immediatePending?: boolean` (default `false`, so existing callers and tests are unchanged); `shouldRecheckAfterLock` gains an optional trailing `immediatePending` argument pair (default `false`); `ReleaseCadenceDeps` gains `pendingCommits: (latestTag: string | null) => PendingCommit[]`; `CadenceAnchor` gains `immediatePending: boolean`. Consumers: `scripts/release-cadence.ts` only (grep at plan time: the two functions are imported by `scripts/release-cadence.ts` and the two test files).

## Execution Strategy & Stop Conditions
- Land PR-A first, alone. If the new gate makes any existing `evaluateCadenceGate` table case change result (default `immediatePending: false`), then stop and revert the signature change, since backward compatibility is the contract.
- If, after PR-A, `bun run release-cadence --json` on a fixture history with a `fix(hooks):` commit touching `templates/hooks/**` and no bump does not report `wouldCut: true`, then abort PR-B entirely and return the plan for revision; the per-PR bump must not be retired while the live cut cannot fire for hooks.
- If the owner's agreement is not recorded on #1628 (comment URL citable in PR-B body), then do not open or merge PR-B; return `blocked` naming "owner agreement on ADR-063 question 8 / ADR-030 contract change".
- If `bun run build` leaves a diff on its second run, then stop and revert the last edit; do not hand-edit generated trees.
- If `bun run verify` fails on `VCODE_TABLE_ROW_COUNT` or `REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT`, then re-derive the live count from the independent scan and set the constant to that value; do not guess a literal.
- If removing the module-29 trigger changes the required-module list for any non-hooks diff in `scripts/lib/audit-module-triggers.test.ts`, then stop: only module 29's own entries may disappear (module 30 shares `HOOKS_GLOB`).
- If a workflow file (`.github/workflows/**`) appears in the diff, then abort: it is owner-gated and out of scope.
- If free memory is below 2.5 GB before a test or build, then wait 60 s and re-check, for up to 30 min, then return `blocked` naming the memory floor.

## Task Breakdown
PR-A
- [ ] **T1. Failing tests (TDD red).** In `scripts/lib/release-cadence.test.ts` add table cases for `evaluateCadenceGate` and `shouldRecheckAfterLock` with `immediatePending: true`: (a) 1 pending PR, below threshold, no force, no early-cut, not `skipReleaseOnHead` -> `'cut'`; (b) `skipReleaseOnHead: true` with `immediatePending: true` and count below threshold -> `'skip'` (a release commit on HEAD never re-cuts); (c) `immediatePending: false` leaves every existing case unchanged; (d) recheck returns true when both reads are immediate. In `scripts/release-cadence.test.ts` add: `resolveAnchor` with a fake `pendingCommits` returning one commit that touches `templates/hooks/x.ts` sets `anchor.immediatePending === true`; a `chore(release): ... [skip release]` commit alone sets it `false`; `cutRelease` with 1 pending PR + immediate + `verifySucceeded -> true` reaches `tagRelease`; with `verifySucceeded -> false` logs the freshness skip and does not tag. — **AC**: `bun test scripts/lib/release-cadence.test.ts scripts/release-cadence.test.ts` shows the new cases failing for the expected reason (`immediatePending` unknown / gate returns `no-op`) before T2.
- [ ] **T2. Wire the immediate class.** Implement the interface changes listed under Database/API Schema Changes: `pendingCommits` default dep builds `git log --first-parent --name-only --format=${FIRST_PARENT_LOG_FORMAT} ${tag}..HEAD` (no range when `tag` is null) and calls `parseFirstParentLog`; `resolveAnchor` sets `immediatePending = commits.some(c => !c.isReleaseCommit && c.immediate)`; `evaluateCadenceGate` returns `'cut'` for `immediatePending` right after the `skip` check; `shouldRecheckAfterLock` honours it; `cutRelease`, `dryRunStatus` and `prepareCadenceRelease`'s threshold bypass pass it through (`dryRunStatus --json` prints `immediatePending`). — **AC**: T1 tests pass; `bun test scripts/release-cadence.test.ts` and `scripts/lib/release-cadence.test.ts` green; a grep for a second immediate classifier is empty: `rg -n "templates/hooks" scripts/release-cadence.ts scripts/lib/release-cadence.ts` returns no match (scope: those two files; no exemptions).
- [ ] **T3a. Runbook (PR-A part).** `documentation/runbooks/release-cadence.md`: state that a pending commit in the immediate class (`templates/hooks/**`, `fix(hooks)`, `*(security)`, `Release: immediate`) cuts on the next Verify-completed run without waiting for the threshold, and that `package.json` above the latest tag remains a manual early-cut path. — **AC**: `rg -n "immediate" documentation/runbooks/release-cadence.md` shows the new paragraph; the file keeps its lifecycle frontmatter with `last_updated` set to the PR date.
- [ ] **T3b. PR-A gates.** — **AC**: `bun run verify` exits 0; `bun run build` run twice, second run leaves `git status --porcelain` empty of new changes; scoped tests above green; quoted in the completion evidence.

PR-B (blocked on the owner agreement, see Objective)
- [ ] **T4. Retire the audit (TDD red first).** Update `scripts/lib/audit-module-triggers.test.ts` (the `templates/hooks diff requires V-PLUGIN-01` case now expects only module 30 for hooks-only diffs, and `[]`-or-unchanged for the others), `scripts/audit-context.test.ts:151`, and `scripts/verify.audit-modules.test.ts` (drop the `29-plugin-cache-version-bump-audit.md` entry and `'V-PLUGIN-01'`) to the post-retirement expectation, run them red, then: delete `src/references/audit-modules/29-plugin-cache-version-bump-audit.md`; delete its stub in `src/agents/reviewer.md`; delete the `V-PLUGIN-01` row in `src/references/blackhole-vcodes.md`; remove the two module-29 entries from `scripts/lib/audit-module-triggers.ts`; check `scripts/verify.v-test09-hooks-claim.test.ts:100` and adjust only if its fixture fails. Re-derive facts at implement time: read the live `VCODE_TABLE_ROW_COUNT` and `REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT` values, set each to `live - 1`, and confirm against the independent scans (`parseVcodeTableRows` on the live table; `scripts/checks/audit-modules.check.ts` directory listing). — **AC**: `rg -n "V-PLUGIN-01|29-plugin-cache" src scripts templates` is empty (scope: `src/`, `scripts/`, `templates/`; exemption: none; historical `documentation/` records are out of scope by design); `bun test scripts/lib/audit-module-triggers.test.ts scripts/audit-context.test.ts scripts/verify.audit-modules.test.ts` green.
- [ ] **T5. ADR amendments.** ADR-030: add a dated `## Post-acceptance amendments` entry stating mechanism 1 is retired by owner agreement (cite the #1628 comment URL) and ADR-063 M5; mechanism 2 and its ADR-044 widening are unchanged; include the cache-contract coverage argument: the installed cache is version-keyed, so a hooks change reaches an installation only through a cut; with the immediate class live (PR-A) the exposure window is merge -> Verify completion -> cut job (`workflow_run`) -> `release.yml` publish -> marketplace `autoUpdate` pickup (ADR-063 context item 6: 54 s measured), i.e. one cut, not unbounded, and mechanism 2 (`plugin-drift-signal.ts`) still flags content drift against the repo build; name the residual honestly (a red or missing Verify on `main` delays the immediate cut until green, mitigated by the 2-hourly backstop cron and the `force` dispatch; project-scope installs that autoUpdate does not refresh are unchanged by this decision). Update the ADR-030 Decision/Consequences "accepted friction" sentence with a pointer to the amendment rather than rewriting history; update `summary:` and `last_updated`. ADR-063: answer question 8 as agreed, change the line-36 sentence ("amended only if the owner answers question 8") to the resolved state, bump `last_updated`. `documentation/decisions/INDEX.md`: rows mirror each edited `summary:` verbatim. `documentation/runbooks/release-cadence.md`: replace the V-PLUGIN-01 / ADR-030 rationale at lines ~88-90 with the retired state. — **AC**: `bun run verify` green including ADR checks (V-ADR-01 status enum, V-ADR-06 supersedes leg, INDEX row/frontmatter agreement); `rg -n "as V-PLUGIN-01 / ADR-030 require" documentation/runbooks/release-cadence.md` is empty.
- [ ] **T6. PR-B gates and proof.** — **AC**: `bun run build` twice with an empty second diff; `bun run verify` exits 0; with PR-A merged, `bun run release-cadence --json` on a fixture or the real history containing a `fix(hooks):` commit without a version bump prints `wouldCut: true`; all outputs quoted in the completion evidence. Scout Check: one improvement inside the diff or "code already clean" recorded.

## Sprint Contract
PR-A merges alone and is behavior-preserving except that an immediate-class commit now cuts at the next verified run. PR-B merges only after PR-A is on `main`, and only with the owner's recorded agreement cited in its body. Definition of done: no `V-PLUGIN-01` in `src/`, `scripts/`, `templates/`; a hooks-only PR merges without touching `package.json` and still ships via an immediate cut; ADR-030 and ADR-063 record the change; `bun run verify` green on CI.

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
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |
