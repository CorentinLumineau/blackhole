---
type: plan
summary: "M11 plan: read-only pilot comparison reader (initiative milestone PRs vs singleton PRs) plus the consumer-gate runbook contract for initiative milestones; part of #2174"
status: current
review_trigger: "on milestone completion"
created: 2026-12-11
last_updated: 2026-12-11
plan_base_commit: 8fdd57f78ce02b514a17016e05b348ce5150df90
related:
  - documentation/milestones/_active/open-backlog-burndown/README.md
  - documentation/milestones/_active/open-backlog-burndown/discovery.md
---

# Plan: M11 Pilot comparison reader and runbook

Track: Standard. Base: `initiative/open-backlog-burndown-m8` (M8 head `8fdd57f78ce0`, taken from the
initiative checkpoint; `git rev-parse` was not available to this planner, so the implementer re-checks
the tip before cutting the branch). Resolves: part of #2174 (`Part of #2174`, never `Closes`).

## Objective

Add a read-only reader that prints the comparison table of initiative-milestone PRs against singleton PRs
(lines, files, issues, review rounds, CI reds, post-merge BLOCK findings, `pr_sizing_escape`) from forge
facts and `queue.json`, and state the consumer-gate contract for initiative milestones in
`documentation/runbooks/pr-sizing-consumer-gate.md`.

Out of scope, by the milestone definition (they wait for pilot evidence, so #2174 stays open): per-initiative
budget keys, any change to `pr_sizing.mode`, recording the owner decision.

Acceptance criteria (the #2174 issue body could not be read by this planner; criteria are taken from the
milestone definition and the implementer must map any further checkbox in the issue body to a test):

| # | Criterion | Test |
|---|-----------|------|
| AC1 | The reader emits one row per PR group (`initiative`, `singleton`) with lines, files, issues, review rounds, CI reds, post-merge BLOCK findings | `pilot-comparison.test.ts` "aggregates both groups" |
| AC2 | A PR is an initiative PR when a queue entry linked to it carries `initiative`, or its head branch matches `initiative/`; everything else merged is a singleton | "classifies by queue initiative field and branch" |
| AC3 | `pr_sizing_escape` is reported with the existing `computePrSizingEscapeRate` semantics, not re-derived | "escape column matches computePrSizingEscapeRate" |
| AC4 | An unread fact (no CI data, no PR facts) renders `n/a`, never `0`; a queue without initiatives prints an explicit "no initiative PRs" row | "unread facts are n/a" |
| AC5 | The reader writes no file and no state (no `.tmp`, no queue or ledger mutation) | "leaves inputs untouched" |
| AC6 | Bad usage exits 2, a missing input exits 1 | "exit codes" |
| AC7 | The runbook has an initiative-milestone section naming the contract, the comparison command and the gate it does not change | docs-contract assertion in the same test file |

## Task Breakdown

1. T1 (test first). Create `scripts/pilot-comparison.test.ts` with the AC1-AC7 cases. Fixtures are inline
   objects: merged PR facts, a queue with `initiative` entries and `group_members`, a ledger with BLOCK
   findings after `mergedAt`. CLI cases spawn `bun scripts/pilot-comparison.ts` against temp files. Red first.
2. T2. Create `scripts/lib/pilot-comparison.ts`: a pure `buildComparison(input)` returning
   `{initiative, singleton}` groups plus `render(table)` for markdown. Types are local and narrow
   (`PilotPrFact`, a queue subset with optional `initiative` and `milestone_id`) per the narrow-config-type
   convention. Reuse, do not reimplement:
   - post-merge BLOCK count: call `computePrSizingEscapeRate` (`scripts/lib/campaign-status/pr-sizing-escape.ts:65`)
     with a one-PR catalog and sum `post_merge_regressions` of both buckets, so `isBlockFinding` and
     `regressionsAfterMerge` stay private and unmodified (V-INT-02, V-DRY-01);
   - review rounds: `rounds_to_lgtm`, falling back to `review_iteration`, of the queue entry whose `pr` equals the PR.
   - `pr_sizing_escape` row: the `computePrSizingEscapeRate` result over the whole input, printed under the table.
3. T3. Create `scripts/pilot-comparison.ts`: thin CLI. `parseFlags` / `requireFlag`
   (`scripts/lib/argv-flags.ts`), `readJsonFile`, `import.meta.main` try/catch, usage exit 2, failure exit 1,
   same shape as `scripts/review-noise-report.ts`. Flags: `--prs <file>` (JSON array of PR facts, produced by
   the `gh pr list` command in the runbook), `--queue <path>` (default `.blackhole/queue.json`), `--ledger <path>`
   (default `.blackhole/findings-ledger.json`), `--json`. No network call, no state write: forge data enters as
   a file, which keeps the reader off every adapter and adds no `ForgePr` field.
4. T4. Edit `documentation/runbooks/pr-sizing-consumer-gate.md`: add `## Initiative milestones` stating (a) an
   initiative milestone PR is graded by the same per-PR contract as a grouped PR, with the `consumer_gate_ready`
   and `ac_tag_pattern` attestations unchanged, (b) the comparison command and the `gh pr list --json
   number,title,headRefName,additions,deletions,changedFiles,mergedAt,body,statusCheckRollup` call that feeds it,
   (c) the table is evidence only: it never changes `pr_sizing.mode` and an owner reverses `mode: issue` with it.
   Bump `last_updated`. The `summary` stays unchanged, so `documentation/INDEX.md` needs no row edit; run
   `bun run scripts/generate-doc-index.ts --check` to prove it.
5. T5. `bun run build` to regenerate `plugins/blackhole/scripts` and `plugins/blackhole-claude/scripts`
   copies of the two new scripts; never hand-edit them. Run the new test, the neighbouring
   `pr-sizing-escape.test.ts`, `pr-sizing-docs-contract.test.ts`, and `bun run verify`.

CI reds source: `statusCheckRollup` entries with conclusion `FAILURE` on the PR head in the supplied facts
(a final-state count; the runbook says so). Absent rollup renders `n/a`.

## Critical Files

| File | Change | Why |
|------|--------|-----|
| `scripts/pilot-comparison.test.ts` | new | T1 |
| `scripts/lib/pilot-comparison.ts` | new | T2 pure comparison and renderer |
| `scripts/pilot-comparison.ts` | new | T3 CLI |
| `documentation/runbooks/pr-sizing-consumer-gate.md` | edit | T4 contract |
| `plugins/blackhole/scripts/{pilot-comparison.ts,lib/pilot-comparison.ts}` and the same two under `plugins/blackhole-claude/scripts/` | generated | T5, `bun run build` only |

Do not touch `scripts/lib/campaign-status/pr-sizing-escape.ts`, `pr_sizing` config keys, `config-template.md`,
`scripts/lib/pr-sizing.ts` or `owner-decisions.json`.

## Codebase Conventions

| Touchpoint | Convention | Source | Required by |
|------------|------------|--------|-------------|
| argv | `parseFlags` / `requireFlag` | `scripts/lib/argv-flags.ts:15,32` | V-ARGV-01, V-INT-02 |
| CLI exit | `import.meta.main` try/catch; usage exit 2, failure exit 1 | `scripts/apply-owner-approval.ts:81-93`, `scripts/review-noise-report.ts` | V-INT-01 |
| JSON read | `readJsonFile(path, label)` | `scripts/lib/fs.ts:53` | V-INT-02 |
| Report CLI shape | thin CLI over a pure `scripts/lib/*.ts` builder and markdown renderer | `scripts/review-noise-report.ts`, `scripts/lib/review-noise-report.ts` | V-INT-03 |
| Escape semantics | reuse `computePrSizingEscapeRate`; no second BLOCK-severity definition | `scripts/lib/campaign-status/pr-sizing-escape.ts:65` | V-INT-02 |
| Narrow types | local subset types, no shared monolith, no new `UsageError` (four exist) | `scripts/forge-scope.ts:14-18` | V-KISS-01 |
| Build trees | edit `scripts/` only, regenerate with `bun run build` | `blackhole-protocol.md` | V-INT-02 |
| Docs | runbook edited in place (no new file, no date suffix); lifecycle frontmatter kept | `doc-governance.md` | V-DOC-GOV-01..04 |

## Dependency Blast-Radius

| Changed File | Downstream Consumers | Blast Radius |
|--------------|----------------------|-------------|
| `scripts/lib/pilot-comparison.ts` (new) | `scripts/pilot-comparison.ts`, its test, two generated copies | LOW |
| `scripts/pilot-comparison.ts` (new) | two generated copies, the runbook command line | LOW |
| `documentation/runbooks/pr-sizing-consumer-gate.md` | `pr-sizing-docs-contract.test.ts` (reads sibling docs), `documentation/INDEX.md` row (summary unchanged) | LOW |

**Overall blast radius**: LOW. Nothing existing is modified except one runbook; new code only reads.

## Blast Radius

| Surface | Outside the diff | Why it matters |
|---------|------------------|----------------|
| Callers | none: the new modules have no importer | no regression path |
| Consumers | `computePrSizingEscapeRate` is imported by `report.ts` and `types.ts`; the reader only calls it | unmodified, so `campaign-status --json` is unchanged |
| Config | none: no config key, so V-CONFIG-02/03/04 do not apply | |
| Data | reads `queue.json` and the ledger, writes nothing | single-writer invariant holds |
| CI | `bun run verify` globs `scripts/checks/*`; a new script needs no registration | |

**Safety fact** (required): `pr-sizing-escape.ts` stays unmodified and its only importers are `report.ts` and
`types.ts` — proven by a Grep for `regressionsAfterMerge|isBlockFinding|pr-sizing-escape` across the worktree, which
returned only `pr-sizing-escape.ts` (lines 20, 41, 52, 96), `report.ts:16`, `types.ts:3,455`, its test and the generated
copies under `plugins/`. The implementer re-runs `bun test scripts/lib/campaign-status/pr-sizing-escape.test.ts` and
quotes the passing output in the PR body `## Blast-Radius Evidence` as `executed: <command> → <result>`.

## Execution Strategy

**Pattern**: Sequential (T1 to T5 share one new module; one implementer).

| Agent | Task(s) | Model | Delegation Contract |
|-------|---------|-------|---------------------|
| implementer | T1-T5 | sonnet | **Objective**: ship the reader and the runbook section. **Output format**: one PR, `Part of #2174` (never `Closes`), Conventional Commits, a `## Blast-Radius Evidence` block. **Scope**: exactly the Critical Files table. **Tool guidance**: tests first, `bun test` on the affected files, `bun run build` then `bun run verify`. **Stop condition**: tests and verify green, PR open; halt and report if a needed file is outside the table. |

**Parallelization**: none; the milestone is under the 12-file budget so it stays one unit.

## Sizing

| Measure | Estimate | Budget |
|---------|----------|--------|
| Authored files | 4 (test, lib, CLI, runbook) | 12 |
| Files including generated copies | 8 | 12 |
| Authored changed lines | ~300 (test ~110, lib ~110, CLI ~35, runbook ~45) | 600 |
| Lines if the 4 generated copies count | ~590 | 600 |
| Issues / domains | 1 / 2 (scripts, documentation) | 5 / 3 |

Margin is thin only if generated copies count. If the implementer measures over 600, drop `--json` and its test
first, then the `pr_sizing_escape` footer, and say so in the PR body; never grow the PR.

## Risk Assessment

| Risk | Severity | Mitigation |
|------|----------|------------|
| M7/M8 queue fields (`initiative`, `milestone_id`) differ in name from the reader's local type | MEDIUM | T2 reads them from the M8 branch types before writing the local type; the test fixture uses the real field names |
| Forge facts (`additions`, `changedFiles`, `statusCheckRollup`) absent in a consumer's export | LOW | every column renders `n/a` when unread (AC4) |
| Over-reach into budgets or `pr_sizing.mode` | MEDIUM | explicit Do-not-touch list above; a diff touching `config-template.md` fails review |

## Sprint Contract

### Machine-verifiable
- [ ] `bun test scripts/pilot-comparison.test.ts` passes (red before T2/T3)
- [ ] `bun test scripts/lib/campaign-status/pr-sizing-escape.test.ts scripts/pr-sizing-docs-contract.test.ts` passes
- [ ] `bun run build` leaves a clean tree except the four generated copies
- [ ] `bun run verify` exits 0; `bun run scripts/generate-doc-index.ts --check` exits 0
- [ ] `git diff --stat origin/initiative/open-backlog-burndown-m8` shows at most 12 files and 600 lines

### Human-verifiable
- [ ] The comparison table on the M1-M10 PRs reads clearly and every unread cell says `n/a`
- [ ] The runbook section states that the table is evidence only and changes no budget or mode
