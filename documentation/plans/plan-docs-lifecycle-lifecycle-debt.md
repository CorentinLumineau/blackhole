---
type: plan
summary: "Quick-track docs plan for issue #2093: clear documentation/ lifecycle_debt via doc-lifecycle-sweep --apply, trigger resolution, STATUS_ALIASES collapse, and INDEX.md regeneration"
status: archived
outcome: implemented
review_trigger: "on issue-close #2093"
created: 2026-12-08
last_updated: 2026-12-08
related:
  - documentation/plans/plan-docs-lifecycle-doc-lifecycle-sweep-for-foreign-written-and-existing-docs-slice-2.md
  - documentation/investigations/lifecycle-task-and-debt.md
---

# Plan - Issue #2093

## Objective
Clear `documentation/` lifecycle debt (`lifecycle_debt = 92` on `main` at `7d75e3eca6331d272ccf73a9a073961a3799703b`, vs. `93` at issue filing when `#2022` was still open) in **one docs PR split into three folder-band commits** (`plans/`, `audits/` + `architecture/` + `reviews/`, and `documentation/INDEX.md` + carried plan for `#2093`), and verify `bun run verify` passes (`V-DOCHEALTH-01/02/04`).

Live baseline verified on `main` via `scripts/doc-lifecycle-sweep.ts --repo-root /Users/morphism/Documents/git/blackhole --queue /Users/morphism/Documents/git/blackhole/.blackhole/queue.json`:
- **`stale_current` (84, all `plans/*.md`)**: `83` `merged` + `1` `closed` (`plans/plan-guard-parsing-gaps.md`, `#1347`), spanning `83` unique issues (`#811` has two plans: `plan-documentation-index-generation-implementation.md` and `plan-documentation-index-md-serializes-the-campaign-6-rebases-per-11-merges-all-on-on.md`). `ambiguity_ratio = 1/238 ≈ 0.0042 <= 0.1`, so `apply_limit = "all"` (`h1`, `trigger`, and `frontmatter` sources are all eligible for `--apply`).
- **`non_enum` (8)**: `7` `draft` (`documentation/architecture/retrospective-blackhole.md` and `6` `documentation/audits/*.md`) and `1` `final` (`documentation/reviews/review-marketplace-json-path-fix.md`).
- **`archived_open` (0)**: already resolved on `main` (`#2022` merged via PR `#2064`, `queue.json` marks `#2022` `status: "merged"`, and `documentation/plans/plan-feat-release-remove-consumer-release-impositions-and-add-verify-check-adr-063-sl.md` already carries `status: archived` and `outcome: implemented` — **do not** revert `#2022` to `current`).
- **`ambiguous` (1)**: `documentation/plans/plan-feat-stack-use-github-native-stacked-prs-rest-stack-api-with-feature-detection-k.md` (`issues: [1626, 1802]`, `conflicting issues across signals: trigger=#1802; h1=#1626`).

In-PR carry note: when `scripts/carry-staged-artifacts.ts` promotes this issue's staged plan (`documentation/plans/plan-docs-lifecycle-lifecycle-debt.md`), it marks `status: archived` + `outcome: implemented` in place while `#2093` remains `in-flight` in `queue.json` until merge. Consequently, a post-carry sweep inside the PR worktree will temporarily report `archived_open: 1` solely for `plans/plan-docs-lifecycle-lifecycle-debt.md` (`lifecycle_debt: 1`), which clears to `0` upon merge (the same transient state `#2022` had before `#2064` merged).

Pareto: `Gain 4 × (11 - Effort 2) = 36` (`>= 30`, proceed). Owner rulings checked (`documentation/reference/product-principles.md`, `rulings_revision: 9`): `0` conflicts.

## Touch-Paths
- `documentation/plans/**`
- `documentation/audits/analysis-blackhole-adaptive-phase-routing.md`
- `documentation/audits/analysis-blackhole-mercure-synergy.md`
- `documentation/audits/analysis-blackhole-routing-reuse-visibility.md`
- `documentation/audits/analysis-ci-pipeline.md`
- `documentation/audits/autonomous-workflow-parity.md`
- `documentation/audits/documentation-framework-alignment.md`
- `documentation/architecture/retrospective-blackhole.md`
- `documentation/reviews/review-marketplace-json-path-fix.md`
- `documentation/INDEX.md`

## Documentation Impact
Primary target is `documentation/` (`plans/`, `audits/`, `architecture/`, `reviews/`, and `documentation/INDEX.md`), with `execution_mode: docs-only` and zero `src/` or `scripts/` edits. Search-before-write verified against `documentation/INDEX.md` and `documentation/plans/` (`scripts/doc-related.ts` returned `duplicate_plan: null`; related lifecycle docs cited in `related:`). Durable plan body is staged at `.blackhole/staged/2093/plan-docs-lifecycle-lifecycle-debt.md` for `implementer` carry into `documentation/plans/` (`status: archived`, `outcome: implemented`) with automatic `documentation/INDEX.md` regeneration (`detect-doc-schema.sh` confirmed `schema=blackhole`).

## Task Steps
1. **Baseline Sweep & `docs-only` Drift-Check (`execution_mode: docs-only`)**:
   - Run `bun run --cwd <worktree-abs> scripts/doc-lifecycle-sweep.ts --repo-root <worktree-abs> --queue <main-repo-root>/.blackhole/queue.json` (pass `--queue` explicitly because `.blackhole/` exists only in `<main-repo-root>`, not the worktree) and record baseline bucket counts (`stale_current`, `non_enum`, `archived_open`, `ambiguous`, `lifecycle_debt`).
   - Confirm `documentation/plans/plan-feat-release-remove-consumer-release-impositions-and-add-verify-check-adr-063-sl.md` already has `status: archived` and `outcome: implemented` for merged `#2022`; leave it unchanged.
   - Read `documentation/plans/plan-feat-stack-use-github-native-stacked-prs-rest-stack-api-with-feature-detection-k.md` (`:1-25`) to verify its H1 (`# Plan - Issue #1626`), `review_trigger: "on issue-close #1802"`, and `## Scope Amendment` (`#1626` shipped in PR `#1748`; `#1802` follow-up slice shipped in PR `#1862`; both merged).
   - Record the `docs-only` **Drift-Check Table** (`Doc claim | Current code state | Drift type | Required action`) and **Example Verification** confirmations for the PR body (`src/references/gates/06-execution-mode.md`).
2. **Commit 1 (`plans/`) — Archive `stale_current` Plans & Resolve `#1626`/`#1802` Ambiguity**:
   - Run `bun run --cwd <worktree-abs> scripts/doc-lifecycle-sweep.ts --repo-root <worktree-abs> --queue <main-repo-root>/.blackhole/queue.json --apply --repo CorentinLumineau/blackhole` (pass both `--queue` and `--repo` explicitly in the worktree so `sweepDocLifecycle` reads `<main-repo-root>/.blackhole/queue.json` and `resolveApplyRepo` does not fail without `<worktree-abs>/.blackhole/config.json`).
   - Inspect the JSON output (`applied`, `unconfirmed`, `skipped`): archive only what `--apply` confirms on the forge; record every `unconfirmed` entry and its `reason` (if any) for the PR body without hand-editing unconfirmed rows.
   - Resolve the `ambiguous` plan (`documentation/plans/plan-feat-stack-use-github-native-stacked-prs-rest-stack-api-with-feature-detection-k.md`): update `review_trigger: "on issue-close #1802"` to `review_trigger: "on issue-close #1626"` so trigger and H1 (`# Plan - Issue #1626`) agree on `#1626`, while preserving `status: archived`, `outcome: implemented`, and `## Scope Amendment` (`#1802` traceability).
   - Stage and commit **only** `documentation/plans/` (`git -C <worktree-abs> add documentation/plans/` — leave `documentation/INDEX.md` unstaged for Commit 3): `docs(plans): archive stale current plans and resolve #1626/#1802 trigger conflict`.
3. **Commit 2 (`audits/` + `architecture/` + `reviews/`) — Collapse 8 `non_enum` Statuses via `STATUS_ALIASES`**:
   - Apply `normalizeStatusInContent` (`scripts/lib/doc-status-vocabulary.ts` `STATUS_ALIASES` — line-level frontmatter edit leaving `last_updated` and body intact) to all 8 `non_enum` files:
     - `draft` -> `current`: `documentation/architecture/retrospective-blackhole.md`, `documentation/audits/analysis-blackhole-adaptive-phase-routing.md`, `documentation/audits/analysis-blackhole-mercure-synergy.md`, `documentation/audits/analysis-blackhole-routing-reuse-visibility.md`, `documentation/audits/analysis-ci-pipeline.md`, `documentation/audits/autonomous-workflow-parity.md`, `documentation/audits/documentation-framework-alignment.md`.
     - `final` -> `current` + `outcome: final`: `documentation/reviews/review-marketplace-json-path-fix.md`.
   - Run a pre-carry sweep (`bun run --cwd <worktree-abs> scripts/doc-lifecycle-sweep.ts --repo-root <worktree-abs> --queue <main-repo-root>/.blackhole/queue.json`) and confirm `non_enum: []`, `ambiguous: []`, `archived_open: []`, and `lifecycle_debt === unconfirmed.length` (`0` if all closed issues were confirmed).
   - Stage and commit **only** those 8 files under `documentation/architecture/`, `documentation/audits/`, and `documentation/reviews/`: `docs(audits,architecture,reviews): collapse non-enum lifecycle statuses via STATUS_ALIASES`.
4. **Commit 3 (`documentation/INDEX.md` + Carried Plan) — Carry Staged Plan, Regenerate `INDEX.md`, and Verify**:
   - Run `bun run --cwd <worktree-abs> scripts/carry-staged-artifacts.ts --manifest <main-repo-root>/.blackhole/staged/2093/manifest.json --repo-root <worktree-abs> --staging-root <main-repo-root>` to carry `documentation/plans/plan-docs-lifecycle-lifecycle-debt.md` (`status: archived`, `outcome: implemented`) and regenerate `documentation/INDEX.md`.
   - Run `bun run --cwd <worktree-abs> scripts/generate-doc-index.ts --write` and `bun run --cwd <worktree-abs> scripts/generate-doc-index.ts --check` to verify `documentation/INDEX.md` matches the live tree.
   - Re-run `bun run --cwd <worktree-abs> scripts/doc-lifecycle-sweep.ts --repo-root <worktree-abs> --queue <main-repo-root>/.blackhole/queue.json` and confirm `non_enum: []`, `ambiguous: []`, `stale_current` contains only any forge-unconfirmed rows, and `archived_open` contains at most `plans/plan-docs-lifecycle-lifecycle-debt.md` while `#2093` is `in-flight`.
   - Stage and commit `documentation/INDEX.md` and `documentation/plans/plan-docs-lifecycle-lifecycle-debt.md`: `docs(index): promote staged plan for #2093 and regenerate documentation/INDEX.md`. Confirm `git -C <worktree-abs> status --porcelain` is empty and `git -C <worktree-abs> diff --name-only origin/main..HEAD` stays strictly within `## Touch-Paths` (`V-SCOPE-02`).
   - Run `bun run --cwd <worktree-abs> build` (no-op for `documentation/**`-only diff) and, serially with `MemAvailable >= 2000MB` (`.blackhole/config.json` `resource_policy.testlock_carveout`), run `bun run --cwd <worktree-abs> verify` (confirming `V-DOCHEALTH-01/02/04` and `V-DOCHEALTH-03` no longer reporting `status outside current|deprecated|archived`), plus `bun run --cwd <worktree-abs> test scripts/verify.doc-health.test.ts scripts/doc-lifecycle-sweep.test.ts`.
   - Open PR with `Closes #2093`, the `docs-only` Drift-Check Table & Example Verification, Reuse Check (`V-INT-02`), Improvement Record, `Carried Artifact: documentation/plans/plan-docs-lifecycle-lifecycle-debt.md (new_file, from plan)`, and pre-carry / post-carry `doc-lifecycle-sweep` outputs (listing every `unconfirmed` row and reason, if any).
