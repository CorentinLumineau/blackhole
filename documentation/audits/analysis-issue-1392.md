---
type: analysis
summary: "Pre-plan analysis for issue #1392: maps the planner's single documentation read (owner-rulings ledger) against the unread corpora (plans, audits, ADR indexes), re-reads ADR-012's deferred read path to show #1392 is narrower than the rejected injection designs, and costs three read-path options (prose slug-grep, index read, deterministic matcher)."
status: current
created: 2026-11-29
last_updated: 2026-12-01
review_trigger: "on file change"
issue: 1392
confidence: 78
computed_at_revision: 1
---

# Issue #1392 analysis: planner read-back of the documentation corpus

Base commit 9c70559e. Evidence only; no design decision is made here. Issue counts (393 / 353 / 52) were not re-verified (the worktree holds no `.blackhole/plans` files); the rest of the issue's claims were re-checked below.

## Conventions Catalog

| Pattern | Source | Usage |
|---|---|---|
| Planner reads exactly one doc input today: `documentation/reference/product-principles.md`, gated by `docs_governance.companion_files`, same read drives `rulings_checked_at` / `ruling_conflicts[]` ("never a second read path", V-DRY-01) | `src/agents/planner.md:42` (Step 3) | 1 corpus file |
| Step 4 reads `plans/issue-N-analysis.md` (a `.blackhole` note, not `documentation/`), track-agnostic except Skip | `src/agents/planner.md:44-` | 1 |
| Design Track reads a cited ADR's `## Post-acceptance amendments` before relying on it | `src/references/planner-tracks/04-design-track.md:32,53` | 2 sites |
| `detect-doc-schema.sh` `index` mode reads `documentation/decisions/INDEX.md` for schema detection only, not content | `src/references/planner-tracks/04-design-track.md:100-102,161` | 3 sites |
| Standard-Track Codebase Conventions is `[Standard Only]` (Quick plans never get it) | `src/references/planner-tracks/02-standard-track.md:18` | 1 |
| Plan frontmatter `related: [<path>, ...]` is optional, graph-navigation only | `src/references/doc-governance.md:44,56` | 65 of 147 `documentation/plans/*.md` carry it (82 do not) |
| Concern slug derivation is a shared helper | `scripts/lib/concern-slug.ts` (+ test) | used by carry/staging paths (`artifact-contract.md:37-42`) |
| Root `documentation/INDEX.md` and the decisions INDEX are generated from frontmatter `summary:`; hand-append banned | `ARCHITECTURE.md` Active Constraints (ADR-031); `scripts/generate-doc-index.ts`, `scripts/lib/doc-index-generate.ts` | 2 indexes |
| Staging via Bash heredoc + `.tmp` + atomic `mv`, manifest append through `scripts/stage-manifest.ts` | `src/references/blackhole-state.md:143-` | all thinking agents |
| New agent-prompt content is composed from modules (`src/references/planner-tracks/*`), compiled to one file per agent | ADR-034, ADR-039 (Active Constraints) | planner = 263 LOC + 4 track modules (329 LOC) |

## Architecture Coherence

**Corpora that exist** (counts at base commit): `documentation/plans` 147, `audits` 23, `brainstorms` 3, `investigations` 20, `reviews` 83, `decisions` 65 ADRs, `reference` 3; `ARCHITECTURE.md` 366 lines with `## Active Constraints` at line 309 (9 bullets, each with an ADR or `analyze: issue #N` attribution). Two indexes: `documentation/INDEX.md` 295 lines / ~80 KB (~20K tokens) and `documentation/decisions/INDEX.md` 68 lines / ~37 KB (~9K tokens). Every row is `path | summary | type | status | review_trigger`; summaries are long prose, so a full read is a real context cost.

**What ADR-012 actually defers** (`ADR-012:199-228`, R2 at `:364`). It defers *injecting* Active Constraints and `DESIGN.md` into **worker context**, after three x-architect critics found all three injection designs unsound: (1) relevance is undecidable because INDEX rows are prose with no ADR-to-path schema, so lexical filtering fails as a silent false negative; (2) V-ADA checks are presence-only, so injection has no propagation gate; (3) `ARCHITECTURE.md` body is untrusted/inert display data. Planner-mediation was rejected specifically because it "silently no-ops on Quick track" since Codebase Conventions is `[Standard Only]`. Three prerequisites gate any read-path ADR: a decidable ADR-to-path index (sidecar, never a widened INDEX column), a content-propagation audit, and a fourth design or a demonstration that one is sound for the bounded case.

**Coherence of #1392 with that deferral.** The issue's proposal is narrower than what ADR-012 rejected: a planner-side lookup that produces *citations* (`related:`) and a duplicate-plan signal, not constraint injection into worker prompts. Two of the three critic objections carry over (lexical false negatives; untrusted-content handling); the Quick-track no-op does not if the step sits in Step 3/4 (track-agnostic, Skip excepted) rather than in the Standard Track module. The false-negative failure mode is benign when the output is additive and advisory: a miss degrades to today's behaviour. A design that makes the read *blocking* or that auto-applies Active Constraints would re-enter ADR-012's rejected space and needs the prerequisites. Prerequisite 1 (sidecar index) is not needed for advisory citation but is for any decidable relevance claim.

**Stale cite to flag.** ADR-012 cites `reviewer.md:114` for the untrusted-content doctrine and `core.check.ts:729-814` for the 5-field contract; `reviewer.md` is now modular (audit-module loaders at lines ~108-116) and the line no longer matches. A design ADR must re-anchor the doctrine rather than copy the old cite.

**Overlap/duplication risks (V-INT / V-DRY).** `planner.md:42` already states "never a second read path"; a new corpus read should extend Step 3's single read rather than add a parallel one. `scripts/lib/concern-slug.ts` and `scripts/lib/doc-index-generate.ts` already parse frontmatter and derive slugs; a new matcher must reuse them (V-INT-02). `INDEX.md` is generated, so the planner must only read it, never append (ADR-031 constraint). `planner-tracks/*` are compiled via `INCLUDE_MARKER_SITES`; new prose in a module needs no new declaration, but a new module directory would (ADR-034, ADR-039). Any added read of `documentation/` is ordinary repo content, so it is gated by `docs_governance.companion_files` like the rulings read.

## Candidate read-path options

| Option | What it does | Cost | Main risk |
|---|---|---|---|
| A. Slug-grep inside Step 3 (prose only) | Planner derives concern tokens from issue title, greps `summary:` lines and filenames across `documentation/{decisions,plans,audits,brainstorms,investigations}`, reads top ~5 hits (summary plus ADR amendments), writes `related:` in plan frontmatter and flags a near-duplicate plan | ~15-25 lines in `planner.md` Step 3; no new code or tests; ~2-6K tokens per plan | LLM-executed lexical match is non-deterministic and unverifiable; false negatives silent (benign if advisory) |
| B. Index read (mercure x-plan style, `x-plan/SKILL.md:47`) | Read `documentation/decisions/INDEX.md` (and optionally root INDEX) in full, pick relevant rows | Prose only; ~9K tokens (decisions) or ~29K (both) per plan, growing linearly with corpus; mercure reads audits/brainstorms/decisions plus ARCHITECTURE Active Constraints plus the INDEX | Cost scales with corpus; relevance is judged from long prose summaries, ADR-012's "undecidable relevance" objection applies directly |
| C. Deterministic matcher script | New `scripts/doc-related.ts` (reusing `concern-slug.ts` and the `doc-index-generate.ts` frontmatter parser) scores corpus docs by token overlap against title/summary/`related:` graph, emits ranked JSON; planner calls it in Step 3 and cites results | New script + unit tests + verify wiring + a short planner paragraph; roughly 1 module and a test file; ~1-2K tokens per plan | Highest build cost; still lexical (same false-negative class) but testable and auditable, can feed a reviewer check (presence of `related:` for non-trivial plans) |

Measured evidence relevant to choosing: only 65 of 147 existing plans carry `related:`, so a `related:` graph walk (a possible Option C input) is sparse today and would improve only as citations accumulate; the decisions INDEX is already small enough that Option B on decisions alone is affordable, while the root INDEX is not.

## Performance Baselines

- Root INDEX ~80,043 bytes; decisions INDEX ~37,634 bytes (`wc -c`). Token figures above are 4 bytes/token estimates, not measurements.
- Planner is configured `effort: medium`, 1M model (`scripts/checks/agents.check.ts:41`); no per-plan token baseline for the planner exists in the repo that I found, so the per-plan cost columns are estimates.

## Gaps and uncertainty

- Not measured: duplicate-plan frequency (the issue's 393/353/52 figures), so the benefit side of the Pareto score (gain=7) is unverified.
- Not decided: whether the plan must cite (blocking) or may cite (advisory); this determines whether ADR-012 prerequisites 1-2 apply.
- Mercure `x-plan/SKILL.md:47,51` read at plugin 9.18.0; it may differ from the version the issue audited.
