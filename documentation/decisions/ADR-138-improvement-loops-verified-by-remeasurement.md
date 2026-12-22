---
type: adr
summary: "An improvement a pull request claims is re-measured by CI on its merge-base and head, judged by the loop manifest on the base commit; manifests and ledgers are tracked repo content under .blackhole/loops and .blackhole/metrics; trusting recorded numbers and reading the head manifest are rejected"
status: accepted
review_trigger: "on a change to the loop manifest or ledger fields, the improvement-loop-verify exit codes, or a consumer whose metric cannot run in a clean worktree"
created: 2026-12-22
last_updated: 2026-12-22
related:
  - documentation/decisions/ADR-006-kaizen-hunt.md
  - documentation/decisions/ADR-085-initiatives-in-queue-state.md
---

# ADR-138: Improvement loops are verified by re-measurement

## Status

accepted. Issue #2694, decided under `autonomy.mode: full`.

## Context

Kaizen waves find improvements, but nothing checks that a change moved the number it says it moved. An agent rewarded for a number can also reach it by deleting tests, adding suppressions or editing the measuring command. The proof has to come from a run the author does not control.

## Options

1. Check the recorded numbers only: schema, arithmetic, append-only history.
2. Re-measure the head and compare it with the recorded baseline.
3. Re-measure the merge-base and the head, both in clean worktrees on the same runner.

## Decision

Option 3. `scripts/improvement-loop-verify.ts` treats each `kept` ledger line a pull request adds as a claim and reproduces it. The field contract is `src/references/improvement-loop.md`.

- **The manifest is read from the base commit.** Read from the head, a pull request could lower `min_delta` or swap `metric_cmd` for itself. The cost is that a new loop and its first claim need two pull requests.
- **Cheap checks run first.** A broken ledger or a gamed diff is refused without spending a measurement.
- **The diff rules are text patterns.** They always give the same answer for the same diff and need no model. They miss what text cannot show, which stays with the reviewer.
- **The attempt and the check share one gate.** `scripts/improvement-loop.ts attempt` measures, decides and writes the ledger line, so an agent never types a number. For exact counts a series of kept attempts passes the check. For timings the check can still refuse the series, because it measures the whole branch at once; the protocol runs it before the pull request opens.
- **A discarded change is reverted, not dropped.** The issue asked to drop the commit from the milestone branch. A revert gives the same squashed result without rewriting a pushed branch, and keeps the ledger's `commit` reachable during review.
- **An idle campaign files a loop as an issue.** Routing, claiming, milestone grouping and review then work unchanged, instead of a second dispatch path next to them.
- **`metric_paths` is required, even when empty.** Without it, an edit to the measuring script inside a claiming pull request would go unseen.

## Rejected

- **Option 1** proves only that the author can subtract.
- **Option 2** costs half as much, and is the strongest alternative for exact counts. It breaks for timings, where a baseline from another machine makes the difference meaningless, and one rule for both kinds is simpler than two.

## Consequences

A claiming pull request pays for `2 x runs` measurements per loop and guard metric. A metric that needs secrets, a device or production data cannot be verified this way. A repo without `.blackhole/loops/` sees no change. This repo declares `silent-catches` and runs the verifier in `.github/workflows/improvement-loop.yml`.
