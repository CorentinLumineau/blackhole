---
type: plan
summary: "Plan for issue 2618: state-write-guard gains a read-only --check form so bootstrap step 4 validates queue.json and findings-ledger.json instead of printing usage"
status: archived
outcome: implemented
review_trigger: "on issue-close #2618"
created: 2026-12-20
last_updated: 2026-12-20
related: []
---

# Plan: state-write-guard --check (issue 2618)

## Objective
Make bootstrap Phase 0 step 4 actually validate state: add a read-only `--check <queue.json|findings-ledger.json>` form to `scripts/lib/state-write-guard.ts` (same validator, entity key inferred from the file name, exit 1 on invalid, exit 2 on an unknown file name) and point `SKILL.md` step 4 and `blackhole-state.md` § Write protocol at it. Documents the work as implemented in PR #2622.

## Touch-Paths
- `scripts/lib/state-write-guard.ts`
- `scripts/lib/state-write-guard.test.ts`
- `src/SKILL.md`
- `src/references/blackhole-state.md`

plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/SKILL.md` step 4 and `src/references/blackhole-state.md` write protocol (both in Touch-Paths); no other doc affected.

## Task Steps
1. Red-first tests in `state-write-guard.test.ts`: `--check` exits 0 on a valid `queue.json` / `findings-ledger.json`, 1 on empty or malformed content or a ledger without a `findings` key, 2 on any other file name. **AC**: `bun test scripts/lib/state-write-guard.test.ts` passes the new `--check` describe block.
2. Implement `--check` in `parseCliArgs`/`main` with a `CHECK_ENTITY_KEYS` map reusing `QUEUE_ENTITY_KEY` and `LEDGER_ENTITY_KEY` (no new validator). **AC**: the usage line lists both invocation forms.
3. Reword `src/SKILL.md` step 4 and add the in-place validation paragraph to `src/references/blackhole-state.md`. **AC**: both cite `--check <file>`.
