---
type: plan
summary: "Plan for issue 2056: retire wave_scheduling.rationale like the other owner-note config keys"
status: archived
outcome: implemented
review_trigger: "on issue-close #2056"
created: 2026-12-08
last_updated: 2026-12-08
related: [documentation/plans/plan-chore-config-retire-config-keys-that-only-feed-a-status-page-row-2037-slice-c.md]
---


# Plan - Issue #2056

## Objective
Retire `wave_scheduling.rationale` per the owner decision (PD-43, 2026-12-08): it joins `src/references/retired-config-keys.json` like its sibling owner-note keys (#2037 slices B/C), leaves the `config-template.md` field table, and the live campaign's existing note text is recorded with `scripts/campaign-record.ts decision`. The keep-as-note option is rejected. No code reads the key (verified: no `scripts/**` reader; only a test fixture sets it as a leftover).

Pareto gate: gain=2 effort=1 priority=20 is under 30, waived because the owner decided this issue explicitly (PD-43); recorded here so the waiver is visible.

## Touch-Paths
- `src/references/config-template.md` (delete the `wave_scheduling.rationale` field row; add the key to the existing retired row for `wave_scheduling.shard_by_touch_path` / `batched_checks_pr`)
- `src/references/retired-config-keys.json` (add `"wave_scheduling.rationale"` between `wave_scheduling.pr_sizing.weights` and `wave_scheduling.shard_by_touch_path`, keeping the list sorted)
- `scripts/verify.retired-config-keys.test.ts` (add `wave_scheduling.rationale` to `RETIRED_KEYS_SNAPSHOT`, amended at review round 1, F-01469)
- `scripts/legacy-config-retired-keys.test.ts` (add `rationale` to the existing `wave_scheduling` legacy fixture so a leftover note is proven to load and be ignored)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/config-template.md` is the documentation touched. `documentation/plans/plan-launch-gate-config-coverage.md` and `documentation/audits/analysis-issue-450.md` mention the key historically and stay unchanged (point-in-time records).

## Task Steps
1. In `src/references/config-template.md`, delete the table row that begins with the `wave_scheduling.rationale` field cell.
2. In the same file, in the Retired config keys row whose key cell starts with `wave_scheduling.shard_by_touch_path`, add `wave_scheduling.rationale` to the key cell; the reason text (no reader acted on it; leftover note ignored and listed under Other config; record one worth keeping with `scripts/campaign-record.ts decision`) already applies.
3. In `src/references/retired-config-keys.json`, add `"wave_scheduling.rationale"` in sorted position.
4. In `scripts/legacy-config-retired-keys.test.ts`, add a `rationale` string to the `wave_scheduling` object in the legacy fixture (near line 135); the existing assertions (config loads, no launch row shows the note) must still hold.
5. Record the live note from the campaign dir with `bun run --cwd <plugin root> scripts/campaign-record.ts decision --text "<note text from .blackhole/config.json wave_scheduling.rationale, prefixed 'wave_scheduling.rationale (retired, #2056):'>" --refs 2056`. This writes `owner-decisions.json`, not a repo file. Do not hand-edit `.blackhole/config.json` (single-writer state, gitignored).
6. Run `bun run build` so the generated trees pick up the two reference files.

## Acceptance Criteria
- **AC**: `jq -e '.keys | index("wave_scheduling.rationale")' src/references/retired-config-keys.json` exits 0, and `jq -e '.keys == (.keys|sort)' src/references/retired-config-keys.json` exits 0.
- **AC**: `grep -c '^| `wave_scheduling.rationale` |' src/references/config-template.md` prints `0`, and `grep -c 'wave_scheduling.rationale' src/references/config-template.md` prints `1` (the retired row only).
- **AC**: `scripts/verify.retired-config-keys.test.ts` (V-CONFIG-04) and `scripts/legacy-config-retired-keys.test.ts` pass on the pushed head in CI (no local full-suite run).
- **AC**: `jq -e '.decisions[] | select(.text|test("wave_scheduling.rationale"))' .blackhole/owner-decisions.json` exits 0 after step 5.

## Quality notes
- V-INT-02/V-KISS-01: reuses the existing retirement mechanism and campaign-record path; no new code.
- Sweep scope: `grep -rn "wave_scheduling.rationale" src scripts`; exemptions: the retired row, the retired JSON key, the legacy test fixture.
