---
type: analysis
summary: "Evidence pass for issue #1357 Slice 1 (state-protection awareness and ADR-081): conventions in scripts/doctor.ts and scripts/lib/, single-writer state paths, and non-overlapping boundaries with open PR #1982"
status: current
created: 2026-12-07
last_updated: 2026-12-07
review_trigger: "on file change"
---

# Analysis: issue #1357 — OS-level sandbox awareness (Slice 1)

Read-only analysis at `origin/main` (`72439c20c`), incorporating `.blackhole/designs/issue-1357.md` and the owner's 2026-11-29 concept approval.

## Convention catalog

| Concern | Convention | Evidence |
|---|---|---|
| Lib / CLI split | Pure logic in `scripts/lib/state-protection.ts`; caller wiring in `scripts/doctor.ts` (ADR-003) | `scripts/lib/peer-campaigns.ts`, `scripts/doctor.ts` |
| JSON reads | Use `readJsonFile` from `scripts/lib/fs.ts`, never raw `JSON.parse(fs.readFileSync(...))` (`V-JSONREAD-01`) | `scripts/doctor.ts:9`, `scripts/lib/concept-approval.ts:3` |
| Doctor checks | `D-<AREA>-NN` (`D-SANDBOX-01`), `severity: 'WARN'` so unsupported hosts stay exit 0 | `scripts/doctor.ts:19-20, 173-210` |
| Reference SSOT | Edit `src/references/blackhole-state.md` and run `bun run build` so all generated trees stay in sync | `scripts/build.ts`, `scripts/checks/build.check.ts` |
| ADR shape & index | Classic ADR (`## Status`, `## Context`, `## Decision`, `## Alternatives Considered`, `## Consequences`), `status: accepted`, exact `INDEX.md` cells | `scripts/checks/adr-shape.check.ts`, `scripts/checks/adr-status.check.ts` |
| Tests | Colocated `scripts/lib/state-protection.test.ts` and `scripts/doctor.test.ts` using `bun:test` | `scripts/doctor.test.ts` |

## Single-writer state paths

Protected files inside each campaign `.blackhole/` directory (distinct from worker-writable `.blackhole/plans/`, `.blackhole/staged/`, `.blackhole/designs/`):

- `queue.json`
- `findings-ledger.json`
- `config.json`
- `owner-decisions.json`
- `pending-decisions.json`
- `decide-baseline.json`
- `archive`

Peers sharing the same git clone are discovered via `scripts/lib/peer-campaigns.ts` (`readRegistryEntries` / `detect` in `<git-common-dir>/blackhole/campaigns/`).

## Stack-check boundary

Open PR `#1982` (`cursor/issue-1981`) modifies `scripts/campaign-status.ts`, `scripts/lib/campaign-status/overview.ts`, `scripts/lib/campaign-status/report.ts`, and `src/references/blackhole-state.md` (lines 39, 64, 405). Implementing Slice 1 awareness in `scripts/doctor.ts` (`D-SANDBOX-01`) and placing `## State Protection Posture` at the end of `src/references/blackhole-state.md` avoids `V-STACK-02` merge-tree conflicts with PR `#1982`.

## Performance baselines

Filesystem stat/read of at most one local settings JSON file plus `<git-common-dir>/blackhole/campaigns/*.json`; sub-millisecond with zero network or subprocess calls when settings/peers are passed directly in unit tests.
