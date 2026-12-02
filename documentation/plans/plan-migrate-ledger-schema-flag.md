---
type: plan
summary: "Plan: add --ledger <abs path> to migrate-ledger-schema.ts for consumer ledgers"
status: archived
outcome: implemented
review_trigger: "on issue-close #1746"
created: 2026-12-01
last_updated: 2026-12-01
---

# Plan - Issue #1746

## Objective
Add `--ledger <abs path>` to `scripts/migrate-ledger-schema.ts` (default unchanged) so consumer repos hitting `state-write-guard.ts`'s legacy-status refusal can migrate their own `.blackhole/findings-ledger.json`, and update the guard refusal text and `src/references/findings-ledger.md` to name it.

## Touch-Paths
- `scripts/migrate-ledger-schema.ts`
- `scripts/migrate-ledger-schema.test.ts`
- `scripts/lib/state-write-guard.ts`
- `scripts/lib/state-write-guard.test.ts`
- `src/references/findings-ledger.md`
- Built plugin outputs regenerated via `bun run build`
- `documentation/plans/plan-migrate-ledger-schema-flag.md`
- `documentation/INDEX.md`

## Approach
1. Parse `--ledger <abs path>` in `scripts/migrate-ledger-schema.ts` using `parseFlags` and `unknownFlagKeys` (`./lib/argv-flags.ts`), exiting non-zero with a single clear stderr line on unknown flags, missing `--ledger` value, non-absolute path, or missing/unreadable/directory path.
2. When `--ledger` is provided, derive `archiveDir = path.join(path.dirname(livePath), 'archive')` and leave the plugin's own `.blackhole/findings-ledger.json` untouched.
3. Update `LEDGER_MIGRATE_REMEDY` in `scripts/lib/state-write-guard.ts` and `src/references/findings-ledger.md` line 50 to name `--ledger <abs path>`.
4. Add subprocess & unit tests in `scripts/migrate-ledger-schema.test.ts` and `scripts/lib/state-write-guard.test.ts`.
