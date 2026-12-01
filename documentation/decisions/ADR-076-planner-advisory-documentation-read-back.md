---
type: adr
summary: "The planner looks up related plans, ADRs, audits, brainstorms and investigations through a deterministic matcher script and cites them advisorily; the lookup never blocks, is never auto-applied and emits paths and scores only, so it stays outside ADR-012's deferred worker-context injection"
status: accepted
review_trigger: "on making the lookup blocking or injecting its output into worker context, on adding a corpus folder, or on a measured false-negative rate that makes the matcher useless"
created: 2026-11-29
last_updated: 2026-12-01
related:
  - documentation/decisions/ADR-012-shared-artifact-substrate.md
  - documentation/decisions/ADR-031-generate-documentation-index.md
  - documentation/decisions/ADR-034-audit-module-seam.md
  - documentation/decisions/ADR-039-declared-include-marker-sites.md
  - documentation/audits/analysis-issue-1392.md
---

# ADR-076: Planner advisory documentation read-back

## Status

Accepted - 2026-11-29, owner decision on issue #1392 (option C: deterministic matcher script reusing `concern-slug.ts` and `doc-index-generate.ts`, advisory only, never blocking, never auto-applied).

## Requirements Framing

- **Problem**: duplicate plans and re-decided questions follow from a planner that cannot see prior documentation (`src/agents/planner.md` Step 3 reads only `documentation/reference/product-principles.md`).
- **Owner-binding scope** (2026-11-29 issue comment): deterministic script reusing `scripts/lib/concern-slug.ts` and `scripts/lib/doc-index-generate.ts`; emits an **advisory** `related:` citation and a duplicate-plan signal; called from planner Step 3/4; **never blocking, never auto-applied**; every track except Skip Track (which omits Step 3 by design).
- **Constraint from ADR-012** (`:199-228`, R2 `:364`): worker-context injection of Active Constraints is deferred behind three prerequisites. This design stays on the advisory side: citations only, no injection, no Active Constraints read.
- **Out of scope**: reviewer-side check that `related:` is present, a sidecar ADR-to-path index, any blocking mode, `reviews/` corpus.

## Options + Trade-off Matrix

| Option | What it does | Determinism and testability | Cost per plan | Quick-track coverage | ADR-012 fit | Build effort |
|---|---|---|---|---|---|---|
| A. Prose slug-grep in Step 3 | Planner greps summaries and filenames itself | 1: LLM-run lexical match, nothing to test | 2-6K tokens, variable | 5 (Step 3 is track-agnostic) | 4 | 5 (about 20 lines) |
| B. Read decisions INDEX (mercure style) | Planner reads about 37 KB of ADR rows and judges relevance | 2: relevance judged from long prose | about 9K tokens, grows with corpus | 5 | 2: hits ADR-012's "undecidable relevance" objection head-on | 5 |
| **C. Matcher script (chosen, owner decision)** | `scripts/doc-related.ts` scores corpus docs, emits ranked JSON; planner cites what it judges relevant | 5: pure function, fixture-tested, auditable | about 1-2K tokens, bounded by `--limit` | 5 (invoked from Step 3, not the Standard module) | 5: output is paths and scores only, no corpus prose reaches the planner unless it opens a file | 2 (new lib, CLI, test files, check, prompt edit) |

**Decision**: The planner runs `scripts/doc-related.ts` in Step 3 on every track except Skip and may cite its hits under `related:`. The output is advisory: it never blocks a plan, is never applied without planner judgment, and carries no corpus prose. Blocking use, worker-prompt injection or Active Constraints consumption remain ADR-012 Future Work and need its three prerequisites first.

## Adversarial Evaluation

- *"It will rot into noise"*: top-5 cap (`--limit`), `RELATED_MIN_SCORE` (0.3) floor, plan-only duplicate signal (`DUPLICATE_MIN_JACCARD` 0.6), deprecated/superseded docs skipped; the planner decides what is cited.
- *"Lexical false negatives"*: output is additive; a miss equals prior behaviour. A blocking or injecting mode stays gated by ADR-012's three prerequisites.
- *"Prompt-injection through corpus text"*: the script emits no prose; opened files are inert display data per `src/references/audit-modules/10-companion-file-audit.md` and `27-doc-governance-judgment-audit.md`.
- *"Filename tokens on plans are truncated slugs"*: Jaccard on stems tolerates truncation, and summary scoring covers the rest.

## Component Decomposition

Multi-component: pure matcher (`scripts/lib/doc-related.ts`), thin CLI (`scripts/doc-related.ts`), verify grounding check (`scripts/checks/doc-related.check.ts`), and `src/agents/planner.md` Step 3 prompt paragraph. Reuses `deriveConcernSlug` / `planTargetPath` (`scripts/lib/concern-slug.ts`), `docIndexRow` (`scripts/lib/doc-index-generate.ts`), `walkMdFilesAbs` (`scripts/lib/check-common.ts`), and `parseFlags` (`scripts/lib/argv-flags.ts`).

## Design Principles Validation

| Axis | Score | Note |
|---|---|---|
| SRP | ✓ | Matcher, CLI, check, prompt each own one concern. |
| OCP | ✓ | Corpus folder list is one constant. |
| DRY / V-INT-02 | ✓ | Reuses `concern-slug.ts`, `docIndexRow`, `walkMdFilesAbs`, `parseFlags`. |
| KISS / V-KISS-01 | ~ | Two constants and a closed stopword list; no stemming library or sidecar index. |
| YAGNI | ✓ | No blocking mode, no reviewer check, no `reviews/` corpus, no Active Constraints read. |

## Refactoring Impact Analysis

- `scripts/lib/doc-index-generate.ts`: exports `docIndexRow` (transparent).
- `scripts/checks/argv-flags-adoption.check.ts`: adds `scripts/doc-related.ts` to `TARGET_SCRIPTS`.
- `src/agents/planner.md`, `src/references/plan-template.md`, `src/references/doc-governance.md`: additive Step 3 read-back and optional `related:` guidance; generated trees rebuilt via `bun run build`.
- `documentation/decisions/ADR-012-shared-artifact-substrate.md`: `## Post-acceptance amendments` entry noting the narrow advisory read and re-anchoring `reviewer.md:114`.

## Assumption Audit

- Title tokens carry enough concern signal (advisory only, benign on under-match).
- `docIndexRow` summaries exist for most docs (H1 fallback guarantees non-empty row).
- Jaccard 0.6 and `RELATED_MIN_SCORE` 0.3 thresholds validated against real corpus sanity runs.

## Gate

Approved by owner decision 2026-11-29 on issue #1392 (option C) and `autonomy.mode: full`. Cross-Cutting Heuristic (Trigger A): Breadth NO (planner only), Stakes NO (advisory), Foreclosure YES: 1/3, so no `ARCHITECTURE.md` Active Constraints bullet is staged.
