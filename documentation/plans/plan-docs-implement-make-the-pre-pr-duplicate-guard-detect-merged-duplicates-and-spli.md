---
type: plan
summary: "Make the pre-PR duplicate guard detect merged duplicates and split parents (#2151)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2151"
created: 2026-12-10
last_updated: 2026-12-10
---

# Plan - Issue #2151

## Objective
Make the pre-PR forge duplicate guard in `src/references/phase-implement.md` § Quality gate (pre-PR) actually checkable: (1) add a merged-PR query over a recent window so a "just-merged" duplicate is found; (2) name the split-parent signal and state that a claimed issue lacking `ready` does not abort. Pareto: gain 4, effort 1, priority 40 (>= 30).

## Touch-Paths
- `src/references/phase-implement.md` (the `**Pre-PR forge duplicate guard**` paragraph only, lines ~204-217)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Not touched: `src/agents/implementer.md` (it only points to the guard; stays under `IMPLEMENTER_TOKEN_CEILING` 11300).

## Documentation Impact
None — the touched file is itself the playbook documentation; no companion doc restates the guard's commands (`grep -rn 'state open --search' src documentation` shows only this paragraph).

## Task Steps
1. In the guard's command block, add a third `gh pr list` line: `gh pr list --repo <owner/name> --state merged --search "<keyword> merged:>=<YYYY-MM-DD>"` with the window stated as the last 7 days, and make the `#<N>` search use `--state all`-equivalent coverage by adding the same `--state merged --search "#<N>"` form (one extra line).
2. Replace "lost the `ready` label after a split" with a decidable split-parent signal: the issue is a split parent when queue.json holds entries whose `epic_parent` is `<N>`, or a comment on `<N>` lists child issues (`gh issue view <N> --json comments`); only then abort. State that a claimed issue (own lane's `in-progress:*` label, `orchestrator-dispatch.md` claim labels; pr-lint `READY_CLAIM_PREFIX`) legitimately lacks `ready` and never aborts on that alone.
3. Keep the abort sentence's "open or just-merged PR" wording; it is now backed by the added merged query. Do not grow the section past ~32 lines (budget below).
4. Run `bun run build`, commit source plus regenerated output together, then `bun run verify`.

## Content-gate budget check (V-CONTENTGATE-01)
`phase-implement.md` ADR-021 A3 watch threshold is 59 LOC per `##` section (`scripts/lib/build/facts.ts`); § Quality gate (pre-PR) is currently 24 lines (180-203), so adding ~6-8 lines stays well under. Verify with `bun run verify` (content-gates check).

## Acceptance Criteria
- **AC1**: `grep -c 'state merged' src/references/phase-implement.md` >= 1 within the guard paragraph, and the merged query carries a bounded window (`merged:>=` or "last 7 days" text present in that paragraph).
- **AC2**: the guard paragraph contains the strings `epic_parent` (or "child-list comment") and a sentence stating a claimed issue without `ready` does not abort; the phrase "lost the `ready` label after a split" no longer appears (`grep -c` returns 0).
- **AC3**: `git diff --stat origin/main -- src/agents/implementer.md` is empty and `bun run verify` passes (token ceiling, content-gate, build drift).
- **AC4**: no remaining `--state open`-only guard where the abort text claims "just-merged" (`grep -n 'just-merged' src/references/phase-implement.md` is adjacent to a `--state merged` command).

## Quality Gate Results
Quick track: `touch_paths_declared` PASS; `schema_baseline` PASS (no schema change); `ac_mapping`, `critical_files_exist`, `mitigation_concrete` not applicable (no Task Breakdown / Critical Files / Execution Strategy sections on Quick Track).
