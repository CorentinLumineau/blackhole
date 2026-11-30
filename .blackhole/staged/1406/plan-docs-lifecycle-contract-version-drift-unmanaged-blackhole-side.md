---
type: plan
summary: "Declare a supported mercure range and warn on version drift via V-MPARITY-03 and doctor D-MERCURE-01"
status: current
review_trigger: "on issue-close #1406"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan: declare a supported mercure range and warn on drift (V-MPARITY-03, D-MERCURE-01)

## Objective
Blackhole declares the mercure version range its documentation/V-code contract was reviewed against, and warns (never blocks) when the vendored snapshot, the sync record, or the installed mercure plugin falls outside it. A missing source (no snapshot, no installed mercure, and today no mercure `schema_version`) is a silent skip, never a failure. Owner comment: none; the issue body is binding.

## Touch-Paths
- `scripts/lib/build/facts.ts` (one declared `MERCURE_SUPPORTED_RANGE`, next to `MERCURE_VCODE_SNAPSHOT_STALE_DAYS`)
- `scripts/lib/mercure-version.ts` (new: `parseMercureVersion`, `isMercureVersionSupported`; pure) and `scripts/lib/mercure-version.test.ts` (new)
- `scripts/checks/vcode-parity.check.ts` (add advisory `V-MPARITY-03`) and `scripts/verify.vcode-parity.test.ts` (new cases)
- `scripts/doctor.ts` (add WARN `D-MERCURE-01`, reading `plugins['mercure@mercure']` in `installed_plugins.json`) and `scripts/doctor.test.ts`
- `src/references/blackhole-vcodes.md` (row `V-MPARITY-03`, WARN) and `scripts/lib/build/facts.ts` `VCODE_TABLE_ROW_COUNT` (137 to 138)
- `documentation/audits/mercure-sync.md` (document the range and when to bump it; `last_reviewed_mercure_version` stays machine-compared)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerate with `bun run build`; no hand edits)

No owner-gated paths: this repo has no `contributor-contract.json`; no workflow, secret or gate-code path is touched.

## Out of scope (needs a mercure checkout, none on this host)
Refreshing `documentation/audits/mercure-vcode-snapshot.json` and `documentation/audits/documentation-framework-alignment.md` against 9.18.0 requires reading the private mercure repo. That is the maintainer's `prj-mercure-sync` run (`scripts/lib/mercure-vcode-snapshot.ts --mercure-root <path>`), not part of this PR; the new warning is what surfaces it. Consuming a mercure `schema_version` waits for the mercure-side issue (G-04); the range check is written so adding it later is one more input, not a rewrite (not built now: YAGNI).

## Documentation Impact
`src/references/blackhole-vcodes.md` (new row), `documentation/audits/mercure-sync.md`; generated copies follow from the build. `README.md` doctor check list only if it enumerates `D-*` ids (implementer greps; edit only then).

## Codebase Conventions
- Advisory idiom: `ok: true` hardcoded with findings in `detail`, exactly like `V-MPARITY-01/02` (`vcode-parity.check.ts`), because `scripts/verify.ts` has no severity tiering and CI cannot refresh the snapshot.
- Declared-fact constant in `scripts/lib/build/facts.ts` (same shape as `MERCURE_VCODE_SNAPSHOT_STALE_DAYS`); never duplicate the numbers in tests or docs by hand beyond one cited reference.
- Doctor check shape: `DoctorCheck {id, severity: 'WARN', ok, detail}`; file-absent returns `ok: true` (see `checkPluginVersionDrift`, which also owns the `installed_plugins.json` read; reuse its read pattern, `readJsonFile`, V-INT-02).
- Range is compared on `major.minor.patch` numerics only; unparsable version strings yield a WARN detail, not a throw.

## Task Steps
1. Tests first (`scripts/lib/mercure-version.test.ts`): `9.16.1` and `9.18.0` supported, `9.15.9` and `9.19.0` not, `v9.16.1` (sync-record `v` prefix) parsed, `garbage` unparsable.
   - **AC**: `bun test scripts/lib/mercure-version.test.ts` fails before step 2 (module missing) and passes after.
2. Add `MERCURE_SUPPORTED_RANGE = { min: '9.16.0', max: '9.18.99' }` to `facts.ts` and the pure helpers in `scripts/lib/mercure-version.ts`.
   - **AC**: `bun run typecheck` passes; `grep -rn "9\.16\.0" scripts --include=*.ts` outside tests matches exactly once (the constant).
3. `V-MPARITY-03` in `vcode-parity.check.ts`: detail when the snapshot `mercure_version` is outside the range, or `mercure-sync.md` `last_reviewed_mercure_version` (strip `v`) differs from the snapshot's; `ok: true` always; snapshot/sync file absent returns plain `ok: true`. Tests in `scripts/verify.vcode-parity.test.ts` cover in-range clean, out-of-range detail, record-mismatch detail, absent skip, and `ok` stays `true` in every case.
   - **AC**: `bun test scripts/verify.vcode-parity.test.ts` passes, including a test asserting `result.ok === true` for the out-of-range case.
4. `D-MERCURE-01` in `doctor.ts` (WARN): installed mercure version outside the range returns `ok: false` with `detail` naming both versions and "re-run prj-mercure-sync"; no `mercure@mercure` row returns `ok: true`. Wire into `runDoctorChecks` next to `checkPluginVersionDrift`.
   - **AC**: `bun test scripts/doctor.test.ts` passes with cases in-range, out-of-range, absent, unreadable-file; `exitCodeFromChecks` stays 0 for a failing `D-MERCURE-01` alone (WARN never blocks).
5. Add the `V-MPARITY-03` table row (WARN, site `scripts/checks/vcode-parity.check.ts`), bump `VCODE_TABLE_ROW_COUNT`, document the range in `mercure-sync.md`.
   - **AC**: `grep -c "V-MPARITY-03" src/references/blackhole-vcodes.md` returns `1`; `bun run verify` exits 0 (quote output).
6. `bun run build` twice, then `bun run verify`.
   - **AC**: second build adds no diff (`git status --short` identical); `git status --short` shows only Touch-Paths plus generated trees.

## Scope notes
Locally run only the scoped test files above, one at a time, after the memory floor check. CI runs the full suite. Warning at campaign start is `bun run doctor` (the launch-gate preflight), not a new hook.
