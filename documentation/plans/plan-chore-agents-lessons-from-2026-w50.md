---
type: plan
summary: "Add pre-PR duplicate guard, split-parent ready removal, and Handle target-keyword dedup from 2026-W50 lessons"
status: archived
outcome: implemented
review_trigger: "on issue-close #2148"
created: 2026-12-10
last_updated: 2026-12-10
---

# Plan - Issue #2148

## Objective

Implement a docs/prompts-only update (`execution_mode: docs-only`, no runtime code changes) encoding two checkable guards from the 2026-W50 closed-unmerged PR audit (6 of 8 closed-unmerged PRs in 2026-12-03..2026-12-10):
1. **Pre-PR forge duplicate guard** (`src/agents/implementer.md` § 6 + `src/references/phase-implement.md` § Quality gate (pre-PR)): before `gh pr create`, inspect issue state/labels and open PRs by `#<N>` and primary target file/config keyword; abort without opening a PR and release the claim if `<N>` is closed, lost `ready` after a split, carries another lane's `in-progress:*` label, or an open/just-merged PR already fixes `<N>` or makes the same change to target files/symbols (distinct non-duplicate PRs with file overlap still stack per R-005).
2. **Strip `ready` on split parents & dedup by target keyword** (`src/references/issue-splitting.md` § Parent issue after split + `src/references/phase-handle.md` § Checklist Dedup): remove the forge `ready` label on split parents alongside setting `status: blocked` in `queue.json` and commenting the child issue list; check open PRs in Handle § Dedup by both `#<N>` and primary target file/config keyword (catching non-linked `chore/*` PRs like #1840 and `kaizen/*` PRs like #1984).

Stacked on PR `#2146` (`origin/antigravity/issue-2145`, commit `dda376680`), which brings `src/references/merge-gate.md` within `V-CONTENTGATE-01`.
Pareto: Gain 8, Effort 2 -> Priority = `8 * (11 - 2) = 72` (>= 30).

## Touch-Paths

- `src/agents/implementer.md`
- `src/references/phase-implement.md`
- `src/references/issue-splitting.md`
- `src/references/phase-handle.md`
- `documentation/plans/plan-chore-agents-lessons-from-2026-w50.md`
- `documentation/INDEX.md`

plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact

Updates 4 source prompt/reference files under `src/` (`src/agents/implementer.md`, `src/references/phase-implement.md`, `src/references/issue-splitting.md`, `src/references/phase-handle.md`) and regenerates all committed plugin mirrors per `scripts/lib/build/targets.ts`, plus the carried durable plan `documentation/plans/plan-chore-agents-lessons-from-2026-w50.md` and regenerated `documentation/INDEX.md`. Search-before-write checked `documentation/INDEX.md` and `documentation/plans/` — no prior 2026-W50 lessons doc exists.

## Task Steps

- [ ] **1. Baseline & budget check on `origin/antigravity/issue-2145` (`dda376680`)**: Verify `bun run verify` passes on the base ref and record current LOCs: `src/agents/implementer.md` `## Refactoring & Implementation Workflow` is `92/105` LOC (`V-CONTENTGATE-02` WARN at 88%, leaving `<= 13` lines of headroom under `V-CONTENTGATE-01`); `src/references/phase-implement.md` is `211/606` LOC (`## Quality gate (pre-PR)` `25/267` LOC); `src/references/issue-splitting.md` is `83/606` LOC (`## Parent issue after split` `6/267` LOC); `src/references/phase-handle.md` is `124/606` LOC (`## Checklist` `18/267` LOC).
- [ ] **2. Add pre-PR forge duplicate guard to `src/agents/implementer.md` (§ 6 Verify & Open PR, lines 88-147)**: Add one concise bullet (`4-8` lines; keep `## Refactoring & Implementation Workflow` `<= 102` LOC and well below the `105`-LOC `V-CONTENTGATE-01` ceiling, tightening wrapping in § 6 if needed) immediately before the `Commit, push, and open a PR` bullet (`line 131`). Require running `gh issue view <N> --repo <owner/name> --json state,labels`, `gh pr list --repo <owner/name> --state open --search "#<N>"`, and `gh pr list --repo <owner/name> --state open --search "<keyword>"` (primary touched file or config key, catching non-lane `kaizen/*` and `chore/*` PRs) per `phase-implement.md` § Quality gate (pre-PR); abort without opening a PR and release claim if `<N>` is closed, lacks `ready` after a split, carries another lane's `in-progress:*` label, or an open/just-merged PR already fixes `<N>` or makes the same change to target files/symbols (citing 2026-W50 evidence PRs #1985/#1984, #1961/#1959, #1954/#1953, #1950/#1948, #1885/#1840, #1901/#1884). Preserve all existing `implementer.md` § 6 assertions (`V-TEST-09`, `V-SEC-11`, `V-GIT-01`, `V-INT-02`, `gh pr edit` workaround).
- [ ] **3. Add full Pre-PR forge duplicate guard spec to `src/references/phase-implement.md` (§ Quality gate (pre-PR), lines 180-204)**: Keep the full command block and abort conditions here so `implementer.md` stays within `105` LOC (`V-DRY-01`). Document the three pre-`gh pr create` commands (`gh issue view <N> --repo <owner/name> --json state,labels`, `gh pr list --repo <owner/name> --state open --search "#<N>"`, `gh pr list --repo <owner/name> --state open --search "<keyword>"`), the abort-and-release-claim conditions (closed, split-parent missing `ready`, foreign `in-progress:*`, or open/just-merged PR fixing the same issue or same target-file/symbol change — clarifying distinct non-duplicate PRs stack per R-005), and the 2026-W50 evidence PRs (#1985/#1984, #1961/#1959, #1954/#1953, #1950/#1948, #1885/#1840, #1901/#1884). Keep existing `V-BUILD-01` build → commit → verify sequence unchanged.
- [ ] **4. Require stripping `ready` on split parents in `src/references/issue-splitting.md` (§ Parent issue after split, lines 66-71)**: Update `## Parent issue after split` to require immediately removing the forge `ready` label (`gh issue edit <parent> --repo <owner/name> --remove-label ready`, or REST fallback per `forge-channels.md`) alongside setting `status: blocked` in `queue.json`, and commenting the child issue list on the parent so other lanes cannot claim it (citing #1901/#1884 on #1846/#1870). Preserve all `pr-sizing-docs-contract.test.ts` markers (`separately-revertable`, `size alone`, `pr-sizing-consumer-gate.md`, `## Split triggers`).
- [ ] **5. Expand Handle § Checklist Dedup in `src/references/phase-handle.md` (line 11)**: Update the `Dedup` checklist line (and a brief note if helpful) to check open PRs both by `#<N>` and by primary target file/config keyword (`gh pr list --repo <owner/name> --state open --search "<keyword>"`, covering non-linked `chore/*` PRs like #1840 and `kaizen/*` PRs like #1984) plus split-parent status (missing `ready` / child comment) before routing to Plan/Implement. Preserve `links.check.ts` (`epic-orchestration.md`) and `pr-sizing-docs-contract.test.ts` markers.
- [ ] **6. Carry staged plan, rebuild, and verify (`docs-only`)**: Confirm staged plan lands at `documentation/plans/plan-chore-agents-lessons-from-2026-w50.md` and `documentation/INDEX.md` regenerates; run `bun run build` so all generated dist trees per `scripts/lib/build/targets.ts` are updated (`git status --porcelain` empty after commit); run `bun run verify` (must pass `V-CONTENTGATE-01` including `implementer.md` `<= 105` section LOC, `V-CITE-01/02/03`, `V-DOCHEALTH-01/02/04`, `V-GIT-01`) and `bun test scripts/verify.content-gates.test.ts scripts/pr-sizing-docs-contract.test.ts scripts/verify.agents.test.ts scripts/verify.playbook.test.ts`; confirm `git diff --name-only origin/antigravity/issue-2145` touches only docs/prompts/generated mirrors (no runtime code changes).
