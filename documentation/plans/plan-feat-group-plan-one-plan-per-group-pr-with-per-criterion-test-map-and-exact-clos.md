---
type: plan
summary: "Plan for issue 1854: one plan per group PR with a per-criterion test map, group-check.ts validation and an exact-Closes pr-lint check"
status: archived
outcome: implemented
review_trigger: "on issue-close #1854"
created: 2026-12-03
last_updated: 2026-12-03
issue: 1854
related: [documentation/plans/plan-epic-m1-smarter-grouping-one-plan-per-pr-milestones.md, documentation/plans/plan-feat-review-per-closes-acceptance-criteria-audit-for-multi-issue-prs.md]
---

# Plan - Issue #1854

Pareto: Gain 7, Effort 6, Priority 7 x (11 - 6) = 35 (>= 30). Rollback: `wave_scheduling.pr_sizing.mode: issue` (no group is ever formed, so no group plan is ever written).
Dependency: waits for #1794 (grouping unit, writes `group_members`); this issue reads `group_members` but only through fixtures, so its tests do not need #1794 merged, only its merge order does.

## Objective

Give a group PR (one PR closing several issues) a plan shape a machine can check, and make CI refuse a PR whose `Closes` set drifts from the group:

1. A group plan lists every member under `## Issues`, one `### #N` block per member, each criterion numbered `#N.k` with the test that proves it.
2. `scripts/group-check.ts` validates the plan: every member present, every criterion mapped to a test, hand-written size inside the `pr_sizing` budgets. Each failure message names the offender.
3. `scripts/pr-lint.sh` fails a PR whose body `Closes` set differs from the issues its commits name (one commit per issue).
4. A singleton plan keeps today's shape: no `## Issues` section, `group-check.ts` is never required, the `singleton-dispatch` golden is unchanged.

## Design Decisions

- **One group section, not two.** `## Member Criteria` (`AC<k>:` bullets, read by `parseMemberCriteria`, `plan-quality-gate.ts`, `review-aggregate.ts --plan-file`) already exists. A second per-member format would be a third variant of a solved concern (`V-INT-04`, `V-PAT-05`). So `## Issues` replaces `## Member Criteria` in the template, and `parseMemberCriteria` reads `## Issues` first and the old heading as a fallback for plans written before this change; the criterion id it returns for `#N.k` is `AC<k>`, so the reviewer audit and `member_ac_mapping` keep working unchanged.
- **Criterion line shape** (one regex, `scripts/lib/group-plan.ts`): `- #<N>.<k>: <criterion text> - test: \`<file>[::<test name>]\``. The test cell must be non-empty and name a path (contains `.test.` or `.spec.` or a directory under `e2e/`) so `test: tbd` fails.
- **Size block**: a `## Group Size` section of `- loc: <n>`, `- files: <n>`, `- domains: <n>` bullets, hand-written by the planner. `issues` and `criteria` are counted from `## Issues`, never hand-written (no second source of truth). Budgets come from `readPrSizing(config)` (`max_loc`, `max_files`, `max_issues`, `max_criteria`, `max_domains`). A missing or non-numeric bullet fails naming the key.
- **Members source**: `--members 12,13` (CSV) or `--queue <queue.json> --issue <lead>` reading the lead's `group_members`. Exactly one of the two is required. The lead issue's plan is the group plan.
- **pr-lint members source**: CI has no `.blackhole/` (gitignored), so the independent source is the PR's own commits. Each commit of a group PR names its issue with a closing keyword or `Part of #N` (existing implementer convention); the set of issues named by commit messages must equal the body `Closes` set. Skipped when no commit names an issue (today's PRs). This is the `commit-per-issue` rule from the issue's scope.
- **Alternative rejected**: carrying a `Group:` line in the PR body. It restates `Closes` from the same author, so it cannot disagree with it and the check would be circular (`V-UNFALSIFIABLE-01`).
- **Planner prompt**: the planner (not the checker) decides when a plan is a group plan: when `queue.json` gives the lead issue `group_members` with two or more entries (spawn prompt carries them). Absent or one member: singleton, no `## Issues`.

## Touch-Paths

New:
- `scripts/group-check.ts`, `scripts/group-check.test.ts`
- `scripts/lib/group-plan.ts` (parse `## Issues`, `## Group Size`; pure checks), `scripts/lib/group-plan.test.ts`
- `scripts/lib/group-closes.ts` (pure: closing-keyword extraction from a text, set diff with message), `scripts/lib/group-closes.test.ts`
- `scripts/lib/fixtures/group-plans/` (`complete.md`, `missing-member.md`, `unmapped-criterion.md`, `over-budget.md`)

Edited:
- `scripts/lib/member-criteria.ts`, `scripts/lib/member-criteria.test.ts` (`## Issues` first, `## Member Criteria` fallback; `#N.k` -> `AC<k>`)
- `scripts/pr-lint.sh`, `scripts/pr-lint.test.ts` (exact-Closes check; fake `gh` gains a `/commits` case placed before the `/pulls/` case)
- `scripts/plan-quality-gate.ts` and its test only if `member_ac_mapping` needs the new heading (it calls `parseMemberCriteria`, so expected untouched)
- `src/agents/planner.md` (Step 7 group-plan sentence and Step 8 `group-check.ts` invocation line)
- `src/references/planner-tracks/02-standard-track.md` (one bullet: group plan)
- `src/references/plan-template.md` (`## Issues`, `## Group Size`; `## Member Criteria` removed from the template)
- `src/references/queue-dag.md` (describe the group plan next to the `group_*` field rows)
- `src/references/worker-schemas.md` (one `plan_quality` line: `group_check` is a separate CLI, not a `failing_checks` key; `member_ac_mapping` text updated to the new heading)
- `scripts/pr-sizing-docs-contract.test.ts` (one test: queue-dag and plan-template describe the group plan)
- `documentation/**`: this plan's staged copy only (carried at implement time; INDEX row regenerated from its `summary`)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerate with `bun run build`, never hand-edited)

Not touched: `scripts/lib/pr-sizing.ts` (read only), `scripts/lib/campaign-status/**`, `e2e/**` (the golden must stay byte-identical), `.github/workflows/pr-lint.yml` (the script already runs with full history; a `fetch-depth` or commits read is done by REST inside the script).

## Documentation Impact

- `src/references/plan-template.md` and `src/references/queue-dag.md`: required by the issue (AC 4).
- `src/references/worker-schemas.md`, `src/agents/planner.md`, `02-standard-track.md`: heading rename, group-check step.
- No new `documentation/` file beyond the carried plan; search-before-write done: `documentation/plans/` holds the M1 epic plan and the per-Closes audit plan, neither covers the group plan checker.

## Critical Files

- `scripts/pr-lint.sh`
- `scripts/lib/member-criteria.ts`
- `scripts/plan-quality-gate.ts`
- `scripts/lib/pr-sizing.ts`
- `src/references/plan-template.md`

## Codebase Conventions

- Bun + TypeScript, `.ts` import suffixes, co-located `*.test.ts` (`bun:test`); every new script needs a paired test (`new-file-test-pairing.check.ts`).
- Flags: `parseFlags` from `scripts/lib/argv-flags.ts` (`V-ARGV-01` allowlist is closed, `group-check.ts` is not on it, still use it). JSON via `readJsonFile` (`scripts/lib/fs.ts`); temp dirs via `withTempDir` (`scripts/lib/test-fixtures.ts`). Do not hand-roll (`V-INT-02`).
- Section parsing: reuse `extractSection` from `scripts/lib/member-criteria.ts`; do not copy it.
- CLI shape: copy `scripts/plan-quality-gate.ts` (JSON on stdout, exit 0 pass, 1 fail with one `::error`-style line per finding on stderr, 2 usage). Documented invocations carry the `--cwd` pin matching `--repo-root` (`V-CWDPIN-01` applies only to `TARGET_SCRIPTS`; add `group-check.ts` there only if it takes `--repo-root`; it takes `--config` instead, so no pin entry).
- Playbook prose runs scripts by path `scripts/<file>.ts`, never a package alias (`V-INVOKE-01`).
- pr-lint.sh uses REST (`gh api`) only and `err`/`warn` helpers; keep one `err "V-GIT-01: ..."` per failure.
- Prose edits in `src/`, then `bun run build` for the dist trees. No issue numbers in source comments (`V-DOC-06`); a regression test may carry its issue number in its name.
- Never freeze a `facts.ts` count in this plan; if `bun run verify` reports a fact changed (a new `.ts` script bumps an `EXPECTED_CHECK_COUNT`-style or content-gate figure), re-derive it from the live parser at implement time.
- The planner.md and 02-standard-track.md content gates (`V-CONTENTGATE-01`) are tight: add at most two sentences to planner.md and one bullet to the track module; verify against `CONTENT_GATE_BUDGETS` live.

## Database/API Schema Changes

No database. Interface baselines (`V-API-01`), additive:

**Plan file** (group plans only):

```markdown
## Issues
### #12
- #12.1: <criterion text> - test: `scripts/foo.test.ts::name of the test`
- #12.2: <criterion text> - test: `e2e/scenarios/x`

## Group Size
- loc: 340
- files: 7
- domains: 2
```

**CLI** `bun run scripts/group-check.ts --plan-file <p> (--members <csv> | --queue <queue.json> --issue <lead>) [--config <config.json>]`
(`--config` defaults to `.blackhole/config.json` under the cwd; an absent file means `PR_SIZING_DEFAULTS`).
stdout JSON `{ ok: boolean, findings: { code, message }[] }`; codes: `missing-member` (`issue #N is a group member but has no ### #N block`), `extra-member` (block for a non-member), `no-criteria` (`#N lists no criteria`), `unmapped-criterion` (`#N.k has no test`), `bad-criterion-id` (`#N.k` under the wrong member or non-sequential), `size-missing` (`## Group Size has no <key>`), `over-budget` (`<key> <value> exceeds <budget> (wave_scheduling.pr_sizing.<budget key>)`). Exit 0 ok, 1 findings, 2 usage or unreadable input. Fewer than two members: exit 0 with `{ ok: true, findings: [] , skipped: "singleton" }` (a singleton is never refused).

**pr-lint**: new failure line `V-GIT-01: PR body Closes {#a #b} differs from the issues its commits name {#a #c}: missing {#c}, extra {#b}.` The check is skipped when no commit names an issue.

`parseMemberCriteria` return type unchanged (`Record<number, string[]> | null`).

## Dependency Blast-Radius

| Consumer | Classification | Verification |
|---|---|---|
| `parseMemberCriteria` -> `plan-quality-gate.ts`, `review-aggregate.ts` | TRANSPARENT (id mapping `#N.k` -> `AC<k>`, old heading still read) | executed: `bun test scripts/lib/member-criteria.test.ts scripts/plan-quality-gate.test.ts` locally scoped, then CI |
| `scripts/pr-lint.sh` (run by `.github/workflows/pr-lint.yml` for every PR) | TRANSPARENT for singleton PRs (check skipped without commit-named issues) | executed: `scripts/pr-lint.test.ts` singleton cases unchanged and green |
| `plan-template.md` readers (`planner.md`, `worker-schemas.md`, docs contract test) | WRAPPER | reasoned: heading rename only, `pr-sizing-docs-contract.test.ts` pins it |
| `e2e/scenarios/singleton-dispatch/golden/**` | TRANSPARENT | executed: `scripts/e2e.test.ts` green with no golden diff |

## Execution Strategy & Stop Conditions

- If `git diff --name-only origin/main` lists any file under `e2e/scenarios/*/golden/`, then abort and revert it: singleton behaviour must stay byte-identical.
- If an existing `scripts/pr-lint.test.ts` case (singleton `Closes #7`, no commits) changes outcome, then stop and fix the skip rule before adding group cases.
- If `parseMemberCriteria` returns a different result for a plan using the old `## Member Criteria` heading, then revert the parser edit and keep the old path first.
- If `bun run verify` reports a content-gate budget exceeded for `planner.md` or `02-standard-track.md`, then cut the added prose to fit; never raise a ceiling.
- If the PR grows past 400 changed lines excluding generated trees, then stop and split the pr-lint half into its own issue.

## Task Breakdown

- [ ] **T1 Red tests: group-check fixtures**: write `scripts/lib/group-plan.test.ts` and `scripts/group-check.test.ts` with fixtures complete, missing member, unmapped criterion, over budget; run the two files scoped and see them fail (module absent). — **AC**: `bun test scripts/group-check.test.ts` fails with a module-not-found or assertion error before T2, and the fixtures directory has the four plans.
- [ ] **T2 Implement `group-plan.ts` and `group-check.ts`**: parser for `## Issues` / `## Group Size`, pure `checkGroupPlan({planText, members, sizing})`, CLI per the baseline above. — **AC**: a fixture missing member #13 exits 1 with a message containing `#13`; an unmapped criterion exits 1 with a message containing `#12.2`; the complete fixture exits 0 with `ok: true`; the over-budget fixture names `loc` and `max_loc`.
- [ ] **T3 Red then green: exact-Closes in pr-lint**: add `group-closes.ts` + test (closing-keyword extraction reused from the same regex pr-lint.sh uses, set diff), then the pr-lint.sh block and `pr-lint.test.ts` cases (equal sets pass, extra Closes fails, missing Closes fails, no commit-named issue skips, singleton unchanged). — **AC**: `scripts/pr-lint.test.ts` has a case where body `Closes #1 #2` and commits name #1 and #3 and the exit is non-zero with output naming `#2` and `#3`; the existing singleton case is unchanged and green.
- [ ] **T4 Reconcile the member-criteria parser**: `## Issues` first, `## Member Criteria` fallback, `#N.k` -> `AC<k>`; extend `member-criteria.test.ts`. — **AC**: a plan using `## Issues` yields `{12: ['AC1','AC2']}`; a plan using the old heading yields the same result as before; both covered by tests.
- [ ] **T5 Docs and prompts**: `plan-template.md` (`## Issues`, `## Group Size`), `queue-dag.md` (group plan paragraph beside `group_*` rows), `planner.md` Step 7 and 8, `02-standard-track.md` bullet, `worker-schemas.md` lines, docs-contract test; run `bun run build`. — **AC**: `scripts/pr-sizing-docs-contract.test.ts` asserts `queue-dag.md` and `plan-template.md` both contain `## Issues` and `group-check.ts`; `bun run build` run twice leaves no diff.
- [ ] **T6 Singleton regression**: confirm no golden or singleton plan shape changed. — **AC**: `git diff --name-only origin/main` shows no path under `e2e/`; `scripts/e2e.test.ts` and `scripts/plan-quality-gate.test.ts` green on CI.
- [ ] **T7 CI verification**: push once, read the CI run on the pushed head (no local full suite). — **AC**: the `verify` and `test` jobs on the pushed head are green, job names and status quoted in the completion evidence.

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
| `touch_paths_ssot_gap` | ADVISORY: `scripts/lib/campaign-status/types.ts` is not touched; `group_*` fields are already registered. If `group-check.ts` takes `--repo-root`, add it to `TARGET_SCRIPTS` (`cwd-pin-guard.check.ts`). |

## Scope Amendments

- `scripts/lib/group-closes.ts` reuses `closedIssues` from `scripts/lib/campaign-status/merged.ts` for the closing-keyword leg instead of a local pattern; only the `Part of #N` pattern stays local.
- The commit-set check applies to group PRs only: a body closing at most one issue is never compared with its commits, and `scripts/pr-lint.sh` no longer reads the commits for it.
- `group-check.ts` with `--queue --issue <lead>` exits 2 when the lead has no queue entry; only a present entry with fewer than two members is `skipped: singleton`.
- `group-check.ts` compares the hand-written `## Group Size` `files` and `domains` with `measurePlan` (`scripts/lib/unit-size.ts`) on the plan's own `## Touch-Paths`, and reports a `size-mismatch` finding naming both values. A plan with no `## Touch-Paths` section is not compared. This adds the finding code `size-mismatch` to the CLI list above.
