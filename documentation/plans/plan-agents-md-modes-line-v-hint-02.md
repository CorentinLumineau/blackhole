---
type: plan
summary: "AGENTS.md modes line lists every SKILL.md mode, guarded by a new V-HINT-02 check beside V-HINT-01"
status: archived
outcome: implemented
review_trigger: "on issue-close #1983"
created: 2026-12-04
last_updated: 2026-12-04
---
# Plan: AGENTS.md modes line lists every SKILL.md mode, guarded by V-HINT-02 (#1983)

## Objective

The root `AGENTS.md` modes line (line 27) omits `catchup`, `stop` and `decide`, which the `src/SKILL.md` `## Modes` table defines. Fix the line, and add a `V-HINT-02` check beside `V-HINT-01` that fails when the line and the table disagree by first word, so the drift cannot return silently. Pareto: Gain 4 x (11 - Effort 2) = 36, at or above the 30 gate.

## Touch-Paths

- `AGENTS.md` (hand-edited root companion file, line 27 only; see Codebase Conventions)
- `scripts/checks/skill-modes-hint.check.ts` (add `agentsModes`, `findAgentsModesDrift`, `checkAgentsModesLine`; extend `runChecks`)
- `scripts/verify.skill-modes-hint.test.ts` (new V-HINT-02 tests; update the real-repo `runChecks` expectation)

No `src/**` build source changes, so no generated dist trees are affected.

## Documentation Impact

`AGENTS.md` is itself the documentation fix. No other doc restates the modes line (verify with `git grep -n 'campaign-audit' -- '*.md'` at implement time and report, do not fix, any hit outside Touch-Paths).

## Task Steps

1. Red first: add the V-HINT-02 unit tests (below) and run only `scripts/verify.skill-modes-hint.test.ts`; they fail because the exports do not exist yet.
2. In `skill-modes-hint.check.ts`, add `agentsModes(doc)`: find the line matching `^\*\*`blackhole`\*\*\s+—\s+modes:` and return the first word of each backticked item on it (`hunt [kind]` yields `hunt`), deduplicated, in order; return `[]` when no such line exists.
3. Add `findAgentsModesDrift(agentsDoc, skillDoc)` using `modesTableModes(skillDoc)` as the SSOT (reuse, do not re-parse the table). Return `AGENTS.md has no "blackhole" modes line` when `agentsModes` is empty, `src/SKILL.md has no Modes table rows` when the table is empty, else both directions: `mode "<m>" is in the Modes table but not in the AGENTS.md modes line` and `the AGENTS.md modes line lists "<m>", which the Modes table does not have`. Comparison is by first word, order-insensitive.
4. Add `checkAgentsModesLine()` reading `AGENTS.md` and `src/SKILL.md` through the existing `read`, returning `{ id: 'V-HINT-02', ok: false, detail }` on drift, else `{ id: 'V-HINT-02', ok: true }`. Append it to `runChecks`. Update the header comment to name V-HINT-02 in one line (reference `modesTableModes` by name, no restated rationale).
5. Edit `AGENTS.md:27` to: ``**`blackhole`** — modes: `run`, `catchup`, `status`, `handle`, `plan`, `implement`, `review`, `hunt [kind]`, `stop`, `decide`, `campaign-audit` ``.
6. Registration sites: `git grep -nF 'V-HINT-01'` on `origin/main` finds only the check file and its test. V-HINT-01 has no row in `src/references/blackhole-vcodes.md`, no entry in `scripts/lib/build/facts.ts`, and `scripts/verify.ts` glob-discovers `*.check.ts`, so V-HINT-02 needs no registration beyond `runChecks`. Mirror this: add NO vcodes-table row. `V-CITE-03` (`vcode-citation.check.ts`) only requires a row for ids in a family the table already owns, and the V-HINT family is not in the table; a row would also force a `VCODE_TABLE_ROW_COUNT` bump and a rebuild of five generated copies, which is out of scope.

## Acceptance Criteria

Each is machine-verifiable.

- **AC1**: `AGENTS.md` line 27 lists exactly the first words of the `src/SKILL.md` Modes table (`run catchup status handle plan implement review hunt stop decide campaign-audit`). Test: `findAgentsModesDrift(read('AGENTS.md'), read('src/SKILL.md'))` returns `[]`.
- **AC2**: `runChecks()` on the real repo equals `[{ id: 'V-HINT-01', ok: true }, { id: 'V-HINT-02', ok: true }]`.
- **AC3** (red-before-green, V-UNFALSIFIABLE-01): `findAgentsModesDrift` on an AGENTS.md fixture missing `decide` returns `['mode "decide" is in the Modes table but not in the AGENTS.md modes line']`, and on a fixture with an extra `sleep` returns the `lists "sleep"` message. These tests are written and observed failing (export missing, then wrong output) before step 2-4, and the check also fails on the pre-fix real `AGENTS.md` (verify by running the new check against `git show origin/main:AGENTS.md` content in a test fixture string copied from the issue excerpt).
- **AC4**: a doc with no `blackhole` modes line returns `AGENTS.md has no "blackhole" modes line`, never a silent pass; an empty Modes table returns the no-rows message.
- **AC5**: `agentsModes` reduces `hunt [kind]` to `hunt`, ignores non-backticked text on the line, and ignores other lines that merely contain backticked words.

## Test Plan

Extend `scripts/verify.skill-modes-hint.test.ts` (same `describe`/`skill()` helper style as V-HINT-01): `describe('agentsModes')` for AC5, `describe('findAgentsModesDrift')` for AC3 and AC4 plus an aligned no-drift case, and update the `runChecks on the real repo` test for AC2. No new test file. Per `ci-first-verification`, do not run the suite locally: at most the single spec file through `with-test-lock`; CI is the verification evidence.

## Execution Strategy & Stop Conditions

- If `agentsModes` cannot isolate the `blackhole` line without matching other AGENTS.md lines, then stop and narrow the regex rather than loosening the comparison.
- If a registration site for V-HINT-01 other than the check file and its test turns up at implement time, then mirror it for V-HINT-02 and list it under Touch-Paths in the PR body.

## Codebase Conventions

- `AGENTS.md` at the repo root is hand-edited, not generated: it is absent from `scripts/lib/build/targets.ts`, and only `scripts/lib/companion-file-sync.ts` reads a template of it for consumer repos. Edit it directly. `ground-truth.check.ts` (V-DOCTABLE-01) reads it for the agent roster table only, so editing line 27 does not affect it.
- Check modules live at `scripts/checks/<domain>.check.ts`, export `runChecks(): CheckResult[]`, and are glob-discovered by `scripts/verify.ts`; `CheckResult` and `read` come from `./check-utils.ts`.
- Reuse `modesTableModes` (V-INT-02); compare by first word exactly as V-HINT-01 does. Keep drift messages table-side first, like `findHintDrift`.
- Comment discipline: one canonical rationale in the file header; no issue numbers in source comments (V-DOC-06). The regression test names may carry the issue number.
- Tests are bun:test files named `scripts/verify.<domain>.test.ts`.

## Quality Gate Results

Quick track; Standard-only checks not evaluated. touch_paths_declared: PASS. schema_baseline: PASS (no schema change).
