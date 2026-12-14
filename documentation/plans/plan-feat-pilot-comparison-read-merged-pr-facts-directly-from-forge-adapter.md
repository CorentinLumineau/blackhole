---
type: plan
summary: "Let pilot-comparison read merged PR facts from the forge adapter when --prs is omitted"
status: archived
outcome: implemented
review_trigger: "on issue-close #2378"
created: 2026-12-14
last_updated: 2026-12-14
---

# Plan - Issue #2378

## Objective
Let `bun run scripts/pilot-comparison.ts` run without `--prs`: it reads the merged PRs through the configured forge adapter (repo and forge from `<campaign-dir>/config.json`) and `queue.json`/`findings-ledger.json` under `--campaign-dir` (default `.blackhole`), then prints the same comparison table and `pr_sizing_escape` footer. `--prs <file>` keeps its exact current behavior. No new state file is written.

Facts: the adapter's `ForgePr` (`scripts/lib/forge-adapter/types.ts:28`) carries `number`, `title`, `body`, `headRefName`, `mergedAt` but not additions/deletions/changedFiles/statusCheckRollup. Forge mode therefore fills only those fields of `PilotPrFact`; lines, files and CI reds render `n/a` (never `0`), which `buildComparison` already supports (`scripts/lib/pilot-comparison.ts:12`, test "unread facts are n/a"). Widening `ForgePr` is out of scope (a separate issue).

## Touch-Paths
- `scripts/pilot-comparison.ts`
- `scripts/pilot-comparison.test.ts`
- `scripts/lib/pilot-comparison.ts`
- `documentation/runbooks/pr-sizing-consumer-gate.md`

## Documentation Impact
`documentation/runbooks/pr-sizing-consumer-gate.md` `## Initiative milestones`: document the flag-less forge mode and that lines/files/CI reds are `n/a` in it; keep `pilot-comparison.ts`, `gh pr list`, `consumer_gate_ready`, `pr_sizing.mode` (asserted by the "runbook contract" test, `scripts/pilot-comparison.test.ts:96-108`).

## Task Steps
1. `scripts/lib/pilot-comparison.ts`: add `pilotFactsFromForge(adapter: ForgeAdapter, limit?: number): Promise<PilotPrFact[]>`. It calls `adapter.prList({ state: 'all', limit: MERGED_PR_LIMIT })` (reuse the constant from `scripts/lib/campaign-status/forge.ts:15`; do not reimplement `fetchMergedPrs`, `V-INT-02`), keeps `state === 'MERGED' && mergedAt`, and maps to `{ number, title, headRefName, mergedAt, body }`. It lets adapter errors propagate (no `null` for "not read": the CLI must fail, not print an empty table).
2. `scripts/pilot-comparison.ts`: make `--prs` optional. Add `--campaign-dir <dir>` (default `.blackhole`); `--queue`/`--ledger` still override, defaulting to `<campaign-dir>/queue.json` and `<campaign-dir>/findings-ledger.json`. When `--prs` is absent: read `<campaign-dir>/config.json` (exit 1 if missing, or if it has no `repo`), resolve forge with `resolveForgeForRepo(path.dirname(path.resolve(campaignDir)), config.forge)` as `scripts/campaign-status.ts:147` does, build `createForgeAdapter({ repo, forge })`, `await` the facts, then `buildComparison`. Make `main` async; exit 1 with `pilot-comparison: <message>` on adapter failure. Update the `usage` string and header comment. When `--prs` is present nothing else changes (same code path, same exit codes).
3. Tests in `scripts/pilot-comparison.test.ts` (offline, fake adapter; no network): unit-test `pilotFactsFromForge` with a stub `ForgeAdapter` (merged kept, open/closed-unmerged dropped, fields mapped, size facts undefined; rejection propagates). Feed its output to `buildComparison` and assert `n/a` for lines/files/ci_reds. CLI tests via `Bun.spawnSync` on a temp campaign dir: missing `config.json` exits 1; `config.json` without `repo` exits 1; `--prs` mode output unchanged (existing tests stay green untouched). To test the CLI forge path without a network, extract the forge-mode body as an exported `runForgeMode(campaignDir, adapter?)` taking an injectable adapter, and call it directly from a test.
4. Update the runbook section (Documentation Impact).

## Acceptance Criteria
- **AC**: `bun test scripts/pilot-comparison.test.ts -t "pilotFactsFromForge"` passes: a stub adapter returning one MERGED, one OPEN and one CLOSED PR yields exactly the merged one with `number`, `title`, `headRefName`, `mergedAt`, `body` mapped, and a rejecting `prList` makes the call reject.
- **AC**: `bun test scripts/pilot-comparison.test.ts -t "forge mode"` passes: `runForgeMode` with a stub adapter and a temp campaign dir prints a table plus a `pr_sizing_escape:` line and leaves the dir's file list and contents unchanged (no new state files).
- **AC**: `bun test scripts/pilot-comparison.test.ts -t "forge mode errors"` passes: a campaign dir without `config.json`, and one whose `config.json` has no `repo`, each make the CLI exit 1 with a `pilot-comparison:` message on stderr.
- **AC**: `bun test scripts/pilot-comparison.test.ts` keeps every pre-existing test (`CLI` leaves-inputs-untouched, `exit codes`, `runbook contract`) green without edits to their bodies; `pilot-comparison.ts --prs <file>` output is byte-identical to before.
- **AC**: `grep -n "campaign-dir" documentation/runbooks/pr-sizing-consumer-gate.md` returns a line inside `## Initiative milestones`.

## Codebase Conventions
- Forge reads go through `createForgeAdapter` (`scripts/lib/forge-adapter/index.ts`) and `resolveForgeForRepo` (`scripts/lib/forge-detection.ts:115`), as `scripts/campaign-status.ts:147-149` does; never shell out to `gh`.
- A fact not read is `null`/`n/a`, never `0` (`scripts/lib/pilot-comparison.ts:12`).
- Tests use `withTempDir` (`scripts/lib/test-fixtures.ts`); no network, no `gh` in tests.
- Comments: rationale once at the definition; no issue numbers in source comments (`V-DOC-05`/`V-DOC-06`).

## Touch-Paths Completeness Advisory
None.
