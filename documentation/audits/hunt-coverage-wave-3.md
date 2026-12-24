---
type: analysis
summary: "Improvement hunt report: coverage, wave 3"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: coverage
wave: 3
territory:
  bands_scanned: ["scripts/lib/*.ts"]
  exhausted: false
---

## Findings

Each finding was checked by running the specs with the cited code changed, or by a new spec against the real code.

### F1: CONFIRMED: forge sync marks an open issue merged for good when its own read fails

- **file:line**: `scripts/lib/forge-sync.ts:600`
- **severity**: MEDIUM, gain 5, effort 1. Issue #3128
- **wrong output**: status `merged`, phase `done` for an open issue that an older merged PR names; its dependents are released.
- **verified by**: a spec with a failing issue read and a merged PR.

### F2: CONFIRMED: no spec fails when the asynchronous stack merge stops pinning the head commit

- **file:line**: `scripts/lib/native-stack.ts:384`
- **severity**: MEDIUM, gain 4, effort 1. Issue #3130
- **gap**: without `sha` in the request, a push after the review would be merged. The code is correct.
- **verified by**: the specs pass with `sha` removed.

### F3: CONFIRMED: with more than 20 epics, the sub-issue sync reads the same 20 parents forever

- **file:line**: `scripts/lib/sub-issues.ts:86`
- **severity**: MEDIUM, gain 4, effort 2. Issue #3131
- **wrong output**: the same 20 parents on every sync of 25 epics.
- **verified by**: a spec with two syncs over 25 parents.

### F4: CONFIRMED: no spec protects a ledger row deleted locally from coming back in a state fast-forward

- **file:line**: `scripts/lib/state-fast-forward.ts:92`
- **severity**: LOW, gain 3, effort 1. Issue #3132
- **gap**: the queue has a spec for it, the findings ledger has none. The code is correct.
- **verified by**: the specs pass with the `inBase` condition removed.

## Below the filing floor

- `scripts/lib/carry-staged-artifacts.ts:552`: an `append_row` on `<package-root>/ARCHITECTURE.md` throws (gain 2, effort 1).
- `scripts/lib/carry-staged-artifacts.ts:223`: a constraint that does not end in `(ADR-NNN)` is dropped without a word (gain 2, effort 1).
- `scripts/lib/companion-file-sync.ts:182`: repairing a `CLAUDE.md` to `AGENTS.md` to `docs/agents.md` link chain makes a link loop (gain 2, effort 1).
- `scripts/lib/audit-findings.ts:157`: a `$$` or `$&` in a finding title is changed (gain 2, effort 1).
- `scripts/lib/agy-usage.ts:27`: "Resets in 6 days" is read as now (gain 2, effort 1).
- No spec for the read-back in `sub-issues.ts:178`, the decisions lock in `state-fast-forward.ts:175`, and a truncated list in `scripts/claim.ts:167`.
- `scripts/lib/state-fast-forward.ts:63`: a root key that only an older incoming queue has is dropped (gain 1, effort 1).

## Scope of this pass

Read: 23 files directly in `scripts/lib`, among them `state-branch`, `state-write-guard`, `forge-sync`, `carry-staged-artifacts`,
`native-stack`, `usage-budget` and `decision-journal`, and the `forge-sync`, `claim`, `release-claims`, `stage-document` and five
`record-*` commands in `scripts`. Not read: `scripts/lib/record-*.ts`, `lib/stage-document.ts`, `lib/rulings-ledger.ts` and `lib/claim-ref.ts`.
