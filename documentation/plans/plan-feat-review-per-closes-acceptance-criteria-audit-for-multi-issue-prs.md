---
type: plan
summary: "Slice S8 of the wave plan (#1785): per-Closes acceptance-criteria audit, so a multi-issue PR cannot reach LGTM when a member lacks per-criterion verdicts"
status: archived
outcome: implemented
review_trigger: "on issue-close #1793"
created: 2026-12-02
last_updated: 2026-12-02
issue: 1793
related: []
---

# Plan - Issue #1793

## Objective
Slice S8 of the owner-approved wave-plan design (#1785, approved 2026-12-02; no dependency on S1-S7). A
batch PR (`Closes #a, #b`) must not reach LGTM unless the review returned a per-criterion verdict
for every `Closes` member. Closes the "#1679 AC3" leg: planner group plan maps criteria per member,
reviewer returns `criteria[]` per `Closes`, `scripts/review-aggregate.ts` refuses LGTM on a gap,
`scripts/plan-quality-gate.ts` checks the per-member mapping, and V-GIT-01 is checked per member.
Pareto gain=6 effort=5 priority=36 (>= 30, passes `V-PARETO-03`). Single-issue PRs are untouched:
every new rule is inert below two members. Grouping itself (`group_*` writes, `affinityScore`,
`PR_SIZING_ENGINE_ACTIVE`) is S8b, out of scope.

## Touch-Paths
- `scripts/lib/member-criteria.ts` (new, pure: plan-section parser + coverage audit)
- `scripts/lib/member-criteria.test.ts` (new)
- `scripts/review-aggregate.ts`
- `scripts/review-aggregate.test.ts`
- `scripts/plan-quality-gate.ts`
- `scripts/plan-quality-gate.test.ts`
- `scripts/checks/plan-quality-gate.check.ts` (add `member_ac_mapping` to `PLAN_QUALITY_GATE_REQUIRED_MARKERS`)
- `scripts/lib/worker-json/validators/reviewer.ts`
- `scripts/lib/worker-json/shared-validators.ts` (export an `issue`-carrying criterion row validator that reuses `validateAcResult`)
- `scripts/lib/worker-json/reviewer-criteria.test.ts` (new) — or the nearest existing reviewer validator spec if one exists at implement time
- `src/references/audits/07-pr-git-hygiene.md` (V-GIT-01 per member, reviewer `criteria[]` duty)
- `src/references/reviewer-schemas.md` (`criteria` field row + subsection)
- `src/references/worker-schemas.md` (aggregate output `criteria_gaps`, CLI flags, `member_ac_mapping` in Plan quality gate checks)
- `src/references/review-core.md` (LGTM definition, § Aggregate invocation flags, how the orchestrator acts on `criteria_gaps`)
- `src/references/phase-review.md` (aggregate checklist line: pass the new flags)
- `src/references/plan-template.md` (`## [Group plans only] Member Criteria`, `member_ac_mapping` row)
- `src/agents/planner.md` (Step 7 one sentence: group plan emits `## Member Criteria`; Step 8: `member_ac_mapping` runs on any plan carrying the section)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerate with `bun run build`; never hand-edit)

No owner-gated paths: `contributor-contract.json` does not exist on `origin/main` (checked via
`git ls-tree`). Hot files `scripts/lib/build/facts.ts` and `src/references/blackhole-vcodes.md` are
NOT touched: no new V-code (V-GIT-01 is reused as is) and no new `*.check.ts` module, so
`EXPECTED_CHECK_COUNT` and `VCODE_TABLE_ROW_COUNT` stay put.

## Documentation Impact
None beyond the `src/references/**` prose listed in Touch-Paths — those are the plugin's public
contract (reviewer return, aggregate output, plan template) and are updated in the same PR
(`V-DOCSYNC-01`). No new `documentation/` file: the design is already recorded under #1785 and its
ADR lands in S3/S4. The durable plan is staged at
`.blackhole/staged/1793/plan-feat-review-per-closes-acceptance-criteria-audit-for-multi-issue-prs.md`.

## Codebase Conventions
- **`closedIssues(body)`** in `scripts/lib/campaign-status/merged.ts:18` is the one `Closes/Fixes/Resolves #N`
  extractor (shared by the status page). Reuse it for the PR body; do NOT write a second regex (`V-INT-02`).
  `scripts/pr-lint.sh:27` has its own shell grep for CI; leave it, it already checks the label per closing issue.
- **Criterion row shape**: the implementer's `ac_results[]` row `{criterion, check, result, verdict}` with
  `verdict ∈ AC_VERDICTS = ['PASS','FAIL','N/A']` (`scripts/lib/worker-json/constants.ts:48`,
  `validateAcResult` at `shared-validators.ts:137`). The reviewer's `criteria[]` row is that same row plus
  `issue: number`. No new verdict enum, no new constant (`V-INT-04`).
- **Fail-loud-not-finding precedent**: `unresolved_recheck` (`review-aggregate.ts`, `AggregateOutput`) is a
  non-finding output field that forces `lgtm: false`. `criteria_gaps` mirrors it exactly (same `lgtm`
  expression, same stderr hint) so no new V-code or ledger row type is needed. The per-member linkage
  miss is a real `V-GIT-01` BLOCK finding (that code's exact meaning), synthesized in the aggregate.
- **Plan section parsing**: same "heading to next `## `" rule as `extractSection` in
  `scripts/plan-quality-gate.ts`; import it, do not re-implement. Check functions that are pure live in
  `scripts/checks/plan-quality-gate.check.ts` or a `scripts/lib` module the CLI imports (the `member-criteria.ts`
  choice keeps `review-aggregate.ts` from importing a check module).
- **CLI flags** go through `parseFlags` (`scripts/lib/argv-flags.ts`, `V-ARGV-01`); `review-aggregate.ts`
  already does. Plugin-root invocation convention for any new doc example:
  `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" ...` (`V-INVOKE-01`: source path `scripts/<file>.ts`, never a package alias).
- **Tests**: bun:test, fixtures inline, same style as `scripts/review-aggregate.test.ts` (`baseFinding`,
  `aggregateReview` direct calls, CLI via `Bun.spawn`). Never run them locally (owner rule); CI verifies.
- **Comment discipline**: rationale once, at the definition (`member-criteria.ts`); no issue numbers in
  source comments (`V-DOC-06`); a regression test may carry the issue number in its title.

## Design
Member set = the PR body's `closedIssues(body)`, optionally widened by `--group-members` (the queue's
`group_members`, written by S8b). The audit is active only when the set has >= 2 members.

Reviewer return gains optional `criteria[]`. Plan gains optional `## Member Criteria`:

```markdown
## Member Criteria
### #1793
- AC1: A batch PR missing a member's criteria cannot reach LGTM
### #1794
- AC1: ...
```

Aggregate, per member `m` in the set:
1. `expected(m)` = ids parsed from the plan's `## Member Criteria` `### #m` block when `--plan-file` is given, else empty.
2. gap `no-verdicts` when `criteria[]` has no row with `issue == m` (or, with `expected(m)` non-empty, a
   listed id has no row: gap `missing-criterion`, naming the id).
3. gap `unmet` when a row for `m` has `verdict: FAIL`.
Any gap: `lgtm: false`, `status: changes_requested` (or `rethink` via the existing convergence rule),
output `criteria_gaps: {issue, reason, criterion?}[]`, stderr names the issues. Each group member
absent from the Closes set emits a synthesized `V-GIT-01` BLOCK finding (`file: "PR body"`, `line: 1`,
summary names the member). A row naming an `issue` outside the member set is ignored (not a gap).

`review-core.md` tells the orchestrator: non-empty `criteria_gaps` -> `no-verdicts`/`missing-criterion`
re-dispatches the reviewer naming the members (no implement round); `unmet` goes back to implement like a BLOCK.

## Task Breakdown
1. **Red-first tests (written first, not run locally)** — Author every test below against today's code so
   each fails for the stated reason; CI on the pushed head is the only verification.
   - `scripts/review-aggregate.test.ts`: (a) `members: [a,b]`, reviewer `criteria` for `a` only -> `lgtm false`,
     `criteria_gaps` names `b` (`reason: no-verdicts`) — the issue's red-first test; (b) both members covered,
     all `PASS`/`N/A` -> `lgtm true`; (c) a `FAIL` row -> `lgtm false`, `reason: unmet`; (d) single member
     (or no members) with no `criteria` -> `lgtm true` (inert); (e) plan expects `AC1`,`AC2` for `b`, reviewer
     returns `AC1` -> `missing-criterion` naming `AC2`; (f) `groupMembers: [a,b]` with Closes `[a]` -> a
     `V-GIT-01` BLOCK finding naming `b`; (g) a row for a non-member issue is ignored; (h) CLI: `--pr-body-file`
     containing `Closes #1, #2` with `criteria` for #1 only exits 0, prints `"lgtm": false` and names `#2`.
   - `scripts/lib/member-criteria.test.ts`: `parseMemberCriteria` (two members, bullets with `AC<k>:`, section
     absent -> `null`), `auditMemberCriteria` truth table.
   - `scripts/plan-quality-gate.test.ts`: plan with `## Member Criteria` where `### #2` has no `AC` bullet ->
     `member_ac_mapping: false`; fully mapped -> `true`; plan without the section -> key absent in CLI JSON.
   - reviewer validator test: `criteria` row with bad `verdict` / non-numeric `issue` -> error strings; valid row passes.
   — **AC**: each listed test exists in the diff; CI log of the first pushed head (or the red-before-green
   note in the PR body) shows them failing before task 2-5 code lands.
2. **Pure module `scripts/lib/member-criteria.ts`** — export `parseMemberCriteria(planText): Record<number, string[]> | null`,
   `auditMemberCriteria({members, criteria, expected}): CriteriaGap[]`, `type CriteriaGap`. Imports `extractSection`
   from `scripts/plan-quality-gate.ts` only if that does not create an import cycle with the CLI; otherwise
   move `extractSection` unchanged into this module and re-export it from the CLI (existing tests keep importing it from the CLI).
   — **AC**: `bun test scripts/lib/member-criteria.test.ts` (CI) green; module has no I/O and no `process` access;
   `grep -rn "extractSection" scripts --include=*.ts` shows one definition.
3. **`scripts/review-aggregate.ts`** — add optional `criteria?: ...[]` to `ReviewerInput` and `isReviewerInput`
   unchanged; `aggregateReview` gains `members?`, `groupMembers?`, `expectedCriteria?`; add `criteria_gaps` to
   `AggregateOutput`; fold `criteria_gaps.length === 0` into the existing `lgtm` expression next to `unresolved.length === 0`;
   synthesize the `V-GIT-01` finding before `dedupeFindings`. CLI: `--pr-body-file <path>` (members = `closedIssues`),
   `--group-members <a,b,...>`, `--plan-file <path>` (expected criteria); stderr line mirrors the `unresolved_recheck` hint;
   update the usage string. Omitting all three flags leaves behavior byte-identical (existing tests pass unchanged).
   — **AC**: every test from task 1 for this file passes in CI; no pre-existing test in `review-aggregate.test.ts`
   changed; the usage text lists the three flags.
4. **Reviewer schema validation** — `validators/reviewer.ts`: optional `criteria` array validated row by row with
   `validateAcResult` plus `issue: number`, reusing `AC_VERDICTS`. Do not add a constant to `constants.ts`
   (keeps `enum-source.ts` extraction untouched).
   — **AC**: validator tests from task 1 pass in CI; `git diff --stat -- scripts/lib/worker-json/constants.ts` is empty.
5. **`scripts/plan-quality-gate.ts` + marker** — add `member_ac_mapping` (every `### #N` block under `## Member Criteria`
   holds >= 1 `AC<k>:` bullet; at least two members) to the CLI JSON only when the section is present (section-presence
   gating, so existing consumers and the existing exact-shape test are unaffected); add `'member_ac_mapping'` to
   `PLAN_QUALITY_GATE_REQUIRED_MARKERS` so V-PLANGATE-01 pins it in both `planner.md` and `worker-schemas.md`.
   — **AC**: plan-quality-gate tests from task 1 pass in CI; `bun run verify` (CI) V-PLANGATE-01 `ok: true` with the marker in both prose files.
6. **Prose (SSOT once each, cite elsewhere)** — `reviewer-schemas.md` owns the `criteria[]` row definition;
   `worker-schemas.md` owns `criteria_gaps` and the CLI line; `review-core.md` owns the orchestrator action and
   LGTM condition; `audits/07-pr-git-hygiene.md` states the V-GIT-01 per-member rule and the reviewer duty in two bullets
   and cites the schema; `plan-template.md` owns the `## Member Criteria` format; `planner.md` and `phase-review.md`
   get one sentence each. Keep every touched section under its `CONTENT_GATE_BUDGETS` ceiling (re-derive the
   current ceiling from `scripts/lib/build/content-gate-facts.ts`, do not hand-count).
   — **AC**: `grep -c "criteria_gaps" src/references/worker-schemas.md src/references/review-core.md` both >= 1;
   `grep -rn "member_ac_mapping" src/agents/planner.md src/references/worker-schemas.md src/references/plan-template.md`
   hits all three; CI `V-CONTENTGATE-01` and `V-AUDIT-01` stay `ok`.
7. **Regenerate and verify via CI** — `bun run build` (generation, not a test; only because `src/` and `scripts/` changed),
   commit generated trees in the same PR, push, read CI with `gh pr checks <pr> -R CorentinLumineau/blackhole`
   (failures via `gh run view <id> --log-failed`). PR body: `Closes #1793`, `Part of #1679`, `## Proof` with the CI
   job names and statuses. No local test, lint or `verify` run.
   — **AC**: `git status --porcelain` after `bun run build` shows no unstaged generated changes; all required CI checks green on the pushed head, quoted in `worker_json`.

## Sprint Contract
- Behavior: `Closes #a, #b` with criteria for `#a` only -> `lgtm: false`, `criteria_gaps` names `#b`.
- Non-regression: any PR with fewer than two members behaves exactly as before; `--audit-context-file`,
  recheck, verification and convergence paths unchanged.
- Out of scope: grouping engine, `group_*` queue writes, `PR_SIZING_ENGINE_ACTIVE`, wave-plan scripts (S1-S5, S8b).

## Risks and stop conditions
- If importing `extractSection` from `plan-quality-gate.ts` into `member-criteria.ts` creates a cycle, then move it into
  `member-criteria.ts` and re-export; do not duplicate it.
- If a `CONTENT_GATE_BUDGETS` ceiling is hit by the prose additions, then shorten by citing the SSOT section instead of
  restating; never raise a ceiling in this PR.
- If `enum-source.test.ts` or a V-code parity check fails because of the reviewer validator change, then revert the
  validator to a local row check and report it; do not edit `constants.ts` or `blackhole-vcodes.md` (hot file).
- If CI is red on a check unrelated to this diff (trunk-red), then stop and report it with the failing job log; do not fix it in this PR (`V-SCOPE-02`).
