---
type: plan
summary: "Add a release-contract card to the launch gate: confirm, edit or keep undeclared"
status: archived
outcome: implemented
review_trigger: "on issue-close #2292"
created: 2026-12-12
last_updated: 2026-12-12
---

# Plan: launch-gate release-contract card (issue #2292)

## Objective
When `release` is undeclared in `.blackhole/config.json`, the launch gate shows one extra question (a `Release contract` row) built from the discovered PR trailers and the proposed bump (#2289, `scripts/release-trailers.ts`). Options: **Confirm** (write the proposed `release` block), **Edit** (write the owner's block) and **Keep undeclared** (write nothing). Written blocks must pass `readReleaseContract`.

Decisions (stated assumptions, no owner question needed):
- The row exists only when the contract is undeclared and valid. Declared and invalid states stay with the existing display-only `Release contract:` warning line (`releaseContractLine`), unchanged, so no new row duplicates it.
- The proposed block is `{ version_bump: <current model, default at-cut>, pr_trailers: <discovered trailer names> }`. The "proposed bump" of #2289 (`proposeVersionBump`) is shown in the row value and consequence text only; `release.version_bump` is a model (`per-pr`/`at-cut`), not a bump size, so the size is never written.
- Keep undeclared re-asks on the next launch (no suppression state). Adding suppression is out of scope; noted as a follow-up, not filed unless the owner asks.
- Pareto: Gain 4, Effort 3 (every piece has a precedent: `usageCapsPatch`, `writeJsonAtomic`, the `options` field of `LaunchRow`), Priority 4 x 8 = 32 (>= 30). The issue label carried 28 at Effort 4; this plan's lower effort estimate rests on those precedents.

Threat screen and UI gate: `security_review_required=false` and `ui=false`, so both are inert (no stamp).

## Touch-Paths
- `scripts/lib/campaign-status/types.ts` (add `release_contract` to `LAUNCH_ROW_KEYS`)
- `scripts/lib/campaign-status/launch-config-rows.ts` (claim, label, `releaseContractRow`, `releaseContractPatch`)
- `scripts/lib/campaign-status/launch-summary.ts` (assemble the row from a new optional input, `ADJUST` text)
- `scripts/lib/release-discovery.ts` (new: extracted git-log read shared with `release-trailers.ts`)
- `scripts/release-trailers.ts` (use the extracted helper; behavior unchanged)
- `scripts/campaign-status.ts` (read discovery into the summary input; new `release-contract` subcommand that writes config)
- `scripts/lib/campaign-status/cli.ts` (usage text)
- `scripts/lib/campaign-status/launch-config-rows.test.ts`, `scripts/lib/campaign-status/launch-summary.test.ts`, `scripts/campaign-status.test.ts`, `scripts/lib/release-discovery.test.ts` (new)
- `src/references/launch-gate.md`, `src/references/config-template.md` plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
- `src/references/launch-gate.md`: the line-93 `Release contract:` bullet (add: when undeclared, a question row follows), the Questions table (new `Release contract` row: Adjust opens the Edit form, writes via `campaign-status.ts release-contract`), the card-count sentence (a full gate may carry a fifth question).
- `src/references/config-template.md`: the `release` row at line 357 changes its Launch summary cell from `Other config` to `Release contract`, which `scripts/checks/status-coverage.check.ts` enforces against `LAUNCH_ROW_CLAIMS`.
- Check `src/references/coordinator-dashboard.md` for a `Release contract` mention and align it if it lists launch rows.

## Task Steps
1. Tests first (red). In `launch-config-rows.test.ts`: `releaseContractRow` returns `adjustable: true` with the three options for an undeclared config plus a proposal, and `null` for a declared or invalid config. `releaseContractPatch`: confirm returns the proposed block; edit returns the owner block; keep returns `null`; an invalid edit (bad trailer name, duplicate, bad `version_bump`) throws with the `release.` key path. In `launch-summary.test.ts`: `gateCards` yields one question for the row with options `Confirm`, `Edit`, `Keep undeclared`, first option carrying the `rowPreview`. In `campaign-status.test.ts`: the `release-contract` subcommand against a temp campaign dir (see AC4).
2. `scripts/lib/release-discovery.ts`: move the first-parent log read and `discoverTrailers` / `proposeVersionBump` composition out of `scripts/release-trailers.ts` into `readReleaseDiscovery(repoRoot, model)`; `release-trailers.ts` calls it (V-DRY-01, V-INT-02). Its output JSON stays byte-identical.
3. `types.ts`: add `'release_contract'` after `'kaizen_staging'` in `LAUNCH_ROW_KEYS`. `launch-config-rows.ts`: `LAUNCH_ROW_CLAIMS.release_contract = ['release']`, label `Release contract`.
4. `launch-config-rows.ts`: `releaseContractRow(config, discovery)` (pure, discovery injected) and `releaseContractPatch(answer, proposal)` where answer is `{ kind: 'confirm' } | { kind: 'edit'; release: Record<string, unknown> } | { kind: 'keep' }`. Validate every returned block with `readReleaseContract({ release: block })` and rethrow its message (same shape as `usageCapsPatch`).
5. `launch-summary.ts`: accept an optional `release` input in `buildLaunchSummary`, append the row after `kaizen_staging` when `releaseContractRow` is non-null, add the `ADJUST` entry for the Edit option description.
6. `scripts/campaign-status.ts`: in the summary path read `readReleaseDiscovery(repoRoot, model)` (a git failure yields no row, never aborts the launch) and pass it in; add `release-contract --answer <confirm|edit|keep> [--release-json <json>] [--campaign-dir <dir>]`: confirm and edit merge the block into `config.json` via `writeJsonAtomic` (all other keys kept); keep writes nothing and exits 0; an invalid answer exits 2 with the key-path message. Update the usage text in `cli.ts`.
7. Docs per Documentation Impact. Run `bun run build` (the `src/references` edits regenerate dist trees) and `bun run verify`.

## Acceptance Criteria (machine-verifiable)
- **AC1**: `bun test scripts/lib/campaign-status/launch-summary.test.ts` passes a test asserting that for an undeclared config with a discovery input, `gateCards` includes a question with `row: 'release_contract'` whose option labels are exactly `['Confirm', 'Edit', 'Keep undeclared']`, and that a declared or invalid `release` yields no such question.
- **AC2**: `bun test scripts/lib/campaign-status/launch-config-rows.test.ts` passes tests that `releaseContractPatch` confirm and edit results satisfy `readReleaseContract({ release })` with `declared === true`, and that keep returns `null`.
- **AC3**: a test asserts `releaseContractPatch` throws a message starting `release.` for an edit block with an invalid `pr_trailers` entry and for an invalid `version_bump`.
- **AC4**: `bun test scripts/campaign-status.test.ts` passes tests of `campaign-status.ts release-contract` on a temp campaign dir: `--answer confirm` and `--answer edit --release-json ...` leave `config.json` with the expected `release` block and every pre-existing key unchanged; `--answer keep` leaves `config.json` byte-identical (scope: that temp dir; exemption: none).
- **AC5**: `bun run scripts/release-trailers.ts` output is unchanged by the extraction (existing `release-trailers` tests still pass; scope: `scripts/release-trailers.ts`, exemption: none).
- **AC6**: `grep -n "Release contract" src/references/launch-gate.md` hits the Questions table, and `src/references/config-template.md`'s `release` row names `Release contract` as its Launch summary cell; `bun run verify` passes (includes `status-coverage.check.ts`).

## Test Strategy
Pure functions (`releaseContractRow`, `releaseContractPatch`, `gateCards`) are unit-tested with injected inputs; the config write is tested against a real temp directory through the subcommand's `main` (no mocking of `writeJsonAtomic`). Red before green for each.

## Quality Notes
- `needs_build`: true (`src/references/*.md` edits, `scripts/**` mirrored by build targets). Not under `templates/hooks/**`, so no plugin-cache bump.
- Touch-Paths completeness: adding a `LAUNCH_ROW_KEYS` entry requires its `LAUNCH_ROW_CLAIMS`, `LAUNCH_ROW_LABELS` entries and the config-template Launch summary cell, all listed above.
- Out of scope: discovery logic (#2289), doctor (#2290), merge-risk (#2291), suppressing the card after Keep undeclared.
