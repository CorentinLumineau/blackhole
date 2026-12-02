---
type: plan
summary: "pr-lint accepts the in-progress claim label as equivalent to ready so campaign PRs pass V-GIT-01"
status: archived
outcome: implemented
review_trigger: "on issue-close #1818"
created: 2026-12-02
last_updated: 2026-12-02
---

# Plan: campaign issues pass pr-lint V-GIT-01 without a hand-added ready label

## Objective

Campaign-dispatched issues carry the claim label (`in-progress:claude`) but never `ready`, so the required `pr-lint` (V-GIT-01, `READY_LABEL: ready` in `.github/workflows/pr-lint.yml`) goes red on every campaign PR (#1810, #1816). Make the label rule and the campaign agree with one change.

## Decision (smallest consistent fix): pr-lint accepts the claim label as equivalent

Chosen: `scripts/pr-lint.sh` treats a closing issue as ready when it carries `READY_LABEL` OR any label starting with `READY_CLAIM_PREFIX` (workflow sets `in-progress:`). Rejected: dispatch applying `ready`.

- `ready` is the owner/triage signal, and the claim contract states the claim *keeps* it (`scripts/agent_claim.py` prints "ready kept"; `scripts/pareto-score.ts:51` and `forge-sync.md` read `ready` as triaged-by-owner). Having `claim-labels.ts` write `ready` would let the campaign self-certify readiness, and `release-claims.ts` would have to learn which `ready` it owns (never remove an owner-set one) — new state, new failure modes. It also needs `claim_labels` to name `ready`, which would make stop release it and break the issue for every other consumer.
- Dispatch already applies the claim label before the implementer spawns (`phase-implement.md:16`, `orchestrator-dispatch.md` § Contract claim labels), so the label pr-lint needs is already present at PR time. Zero new campaign write, zero new label state. The campaign dispatch gates (route, concept_approval, queue promotion) are the readiness check that the `ready` label stood for.
- Scope: pr-lint is this repo's own CI script (not in any compiled tree), so no plugin-surface change.

**Owner decision named**: this widens the documented label rule from "closing issue carries `ready`" to "carries `ready` or an `in-progress:` claim". Owner may veto in favour of dispatch-applied `ready`; the plan then swaps to a `claim-labels.ts` change instead. Note: a hand-added `in-progress:*` now also satisfies the lint (as hand-added `ready` always did).

## Touch-Paths

- `scripts/pr-lint.sh`
- `.github/workflows/pr-lint.yml`
- `scripts/pr-lint.test.ts` (new)
- `src/references/orchestrator-dispatch.md` (one sentence, § Contract claim labels), plus all generated dist trees per `scripts/lib/build/targets.ts` (run `bun run build`; no tests run locally)

No owner-gated paths (no `contributor-contract.json` exists in this repo).

## Task Steps

1. RED: add `scripts/pr-lint.test.ts`. Extract nothing: run `bash scripts/pr-lint.sh` is too heavy (stack-check, API). Instead extract the label check into a sourced function `issue_lacks_ready` in `scripts/lib/pr-lint-ready.sh`? Rejected (extra file). Chosen: keep inline, and test via a fake `gh` on PATH that serves `repos/$REPO/pulls/N`, `repos/$REPO` (default_branch), `.../files`, `issues/N` label lists, with `bun` stub exiting 0 for stack-check. Cases: (a) labels `ready` only passes; (b) labels `in-progress:claude`,`blackhole/backlog` with prefix set passes; (c) labels `blackhole/backlog` only fails with `V-GIT-01 ... lack`; (d) `in-progress:claude` with prefix unset fails (back-compat).
   - **AC**: the four cases above are asserted on exit code and on the `lack the` error text; case (b) fails on current main.
2. In `scripts/pr-lint.sh` lines 29-35: add optional `READY_CLAIM_PREFIX`; ready if `grep -qxF "$READY_LABEL"` OR (prefix non-empty AND `grep -qF -- "^"` style prefix match, i.e. `grep -q "^${prefix}"` with the prefix regex-escaped via `grep -F` on `awk index==1`). Update header comment and the error text to name both accepted forms.
   - **AC**: with `READY_CLAIM_PREFIX=in-progress:` an issue labelled only `in-progress:claude` passes; with it unset behaviour is byte-identical to today; error message lists the accepted forms.
3. `.github/workflows/pr-lint.yml`: add `READY_CLAIM_PREFIX: "in-progress:"` under `READY_LABEL: ready`.
   - **AC**: workflow env contains both keys; no other workflow line changes.
4. Docs: in `src/references/orchestrator-dispatch.md` replace the parenthetical "(the merge then needs the label by hand)" with a sentence that this repo's `pr-lint` accepts the claim label as equivalent to `ready` (`READY_CLAIM_PREFIX`), so a claimed issue needs no hand-added `ready`. Run `bun run build` to regenerate trees.
   - **AC**: `grep -c READY_CLAIM_PREFIX src/references/orchestrator-dispatch.md` is 1 and the generated copies under every tree in `targets.ts` carry the same line (`git status` shows only generated copies of that file).
5. Push, read CI on the pushed head (`gh pr checks`), report; do not run tests locally.
   - **AC**: pr-lint and the full required check set green on the PR head; PR body has `Closes #1818`.

## Codebase Conventions

- Script tests spawn the real script with fake binaries on PATH (see `scripts/claim-labels.test.ts` fake adapter style, `scripts/apply-owner-approval.test.ts`); `bun:test`, temp dirs, no network.
- Shell: `set -euo pipefail`, errors via `err`, grep with `-F`/`-x` for label equality (existing line 33).
- V-INT-02: no new label helper elsewhere; `claim_labels` stays the sole claim source. V-KISS-01: one env var, no config key.
- Docs prose lives in `src/references/*.md`; generated trees are never hand-edited.

## Dependency Blast-Radius

`pr-lint.sh` is invoked only by `.github/workflows/pr-lint.yml` (1 consumer); `READY_LABEL` unset path unchanged. No script imports it.

## Pareto

Gain 7 (removes one red required check and a review round per campaign PR), Effort 2: Priority 63 (>= 30).
