---
type: plan
summary: "Design and plan for the planner's advisory documentation read-back: a deterministic matcher script (scripts/doc-related.ts) reusing concern-slug and doc-index-generate that emits related citations and a duplicate-plan signal from planner Step 3, never blocking and never auto-applied; carries ADR-066 text, tasks and acceptance criteria"
status: archived
outcome: implemented
review_trigger: "on issue-close #1392"
created: 2026-11-29
last_updated: 2026-11-29
related:
  - documentation/decisions/ADR-012-shared-artifact-substrate.md
  - documentation/audits/analysis-issue-1392.md
---

# Design Note - Issue #1392

Docs-lifecycle: the planner reads one documentation file (the owner-rulings ledger) and never the
plans, audits, brainstorms, investigations or ADR corpus it is about to add to. Owner decision
2026-11-29 (issue comment) picks option C: a deterministic matcher script. This note designs it and
carries the ADR text (ADR-066, next free number; `documentation/decisions/` tops out at ADR-065) that
the design route stages on approval. It is also the implementation plan (Task Breakdown below).

## Requirements Framing

- **Problem**: duplicate plans and re-decided questions follow from a planner that cannot see prior
  documentation. Verified at base 9c70559e: `src/agents/planner.md:42` (Step 3) is the only corpus
  read; the Design Track's amendments read (`04-design-track.md:32,53`) fires only for an ADR already
  cited.
- **Owner-binding scope** (issue comment): deterministic script reusing `scripts/lib/concern-slug.ts`
  and `scripts/lib/doc-index-generate.ts`; emits an **advisory** `related:` citation and a
  duplicate-plan signal; called from planner Step 3/4; **never blocking, never auto-applied**; every
  track.
- **Constraint from ADR-012** (`:199-228`, R2 `:364`): worker-context injection of Active Constraints
  is deferred behind three prerequisites. This design must stay on the advisory side of that line or
  carry the prerequisites. It does: citations only, no injection, no Active Constraints read.
- **Interpretation to confirm**: "every track" is read as Quick, Standard, Design and Brainstorm.
  Skip Track omits Step 3 by design (deterministic, no codebase analysis), so it is excepted, the
  same carve-out Step 4 already states. Including Skip would change Step 3's own contract.
- **Out of scope**: reviewer-side check that `related:` is present (V-DOC-GOV-01 judgment audit could
  later read the script's output as its mechanical fact), a sidecar ADR-to-path index, any blocking
  mode, `reviews/` corpus (generated from the ledger, high volume, low planning value).
- No `route` object consulted; requirements come from the issue body and owner comment.

## Options + Trade-off Matrix

| Option | What it does | Determinism and testability | Cost per plan | Quick-track coverage | ADR-012 fit | Build effort |
|---|---|---|---|---|---|---|
| A. Prose slug-grep in Step 3 | Planner greps summaries and filenames itself | 1: LLM-run lexical match, nothing to test | 2-6K tokens, variable | 5 (Step 3 is track-agnostic) | 4 | 5 (about 20 lines) |
| B. Read decisions INDEX (mercure style) | Planner reads about 37 KB of ADR rows and judges relevance | 2: relevance judged from long prose | about 9K tokens, grows with corpus | 5 | 2: hits ADR-012's "undecidable relevance" objection head-on | 5 |
| **C. Matcher script (chosen, owner decision)** | `scripts/doc-related.ts` scores corpus docs, emits ranked JSON; planner cites what it judges relevant | 5: pure function, fixture-tested, auditable | about 1-2K tokens, bounded by `--limit` | 5 (invoked from Step 3, not the Standard module) | 5: output is paths and scores only, no corpus prose reaches the planner unless it opens a file | 2 (new lib, CLI, test files, check, prompt edit) |

Weighted view (primary only; the two blind critics were not run, see Gate): C wins on determinism and
on keeping untrusted corpus text out of context, loses on effort.

**Strongest case for A (stated before dismissing it)**: the benefit is unmeasured. The issue's
393/353/52 counts were not re-verified, and the matcher is lexical, so it shares A's false-negative
class. A costs 20 lines and no maintained code. Why C anyway: a false negative degrades to today's
behaviour in both, but only C is regression-testable, only C has a stable output a reviewer can later
audit, and the owner has already weighed this. **Mitigation for the unmeasured benefit**: Task 4
records the matcher's output for three real issue titles in the PR body, so the owner can see
precision before a reviewer check is ever built on it.

**ADR citation check (issue #775)**: ADR-012 has no `## Post-acceptance amendments` section
(grep at base), so nothing to acknowledge; its Future Work section is cited for what it says, not for
a consequence it does not state. ADR-031 (Active Constraints bullet: generated indexes) is cited only
for "never hand-append". Recorded citations: `{adr: ADR-012, option: A/B, amendment_acknowledged: n/a, none present}`.

### Matcher specification (the decision)

- **Query**: `deriveConcernSlug(title, issue)` split on `-`, then lowercase tokens of length at
  least 3, a small closed stopword list, and plural-`s` trimming on tokens longer than 4. Reuses
  `concern-slug.ts` for title cleanup (size/priority prefixes) instead of a second normaliser.
- **Corpus**: `.md` under `documentation/{decisions,plans,audits,brainstorms,investigations}`,
  excluding `INDEX.md`. Rows come from `doc-index-generate.ts`'s own row builder (`docIndexRow`, to
  be exported: it already derives `summary`, `type`, `status` with an H1 fallback, and
  `buildDocIndexRows` excludes `decisions/` so that directory needs the exported builder). Docs with
  `status` of `deprecated` or `superseded` are skipped.
- **Score** in [0,1]: `sum over query tokens found in doc of w / (2 * |query|)`, where `w` is 2 when
  the token is in the filename stem (with `plan-` and `ADR-NNN-` prefixes stripped) and 1 when only in
  `summary`. Related list: score at least `RELATED_MIN_SCORE` (0.3), top `--limit` (default 5),
  ties by path byte order. Constants exported and tested.
- **Duplicate-plan signal**: among `documentation/plans/` docs only, Jaccard similarity between query
  tokens and filename-stem tokens at least `DUPLICATE_MIN_JACCARD` (0.6), excluding this issue's own
  `planTargetPath(title, issue)` so a re-plan never flags itself. At most one hit (highest, then path).
- **Output** (stdout JSON): `{ advisory: true, corpus_size, query_tokens, related: [{path, type, status, score, matched}], duplicate_plan: {path, jaccard} | null }`. No summary text is emitted, so no corpus prose enters planner context unless the planner opens a file (then the existing inert-display-data doctrine applies: `src/references/audit-modules/10-companion-file-audit.md:17` and `27-doc-governance-judgment-audit.md:35`, which re-anchor the stale `reviewer.md:114` cite in ADR-012).
- **Contract**: read-only, always exit 0 when it can run (missing `documentation/` gives an empty result), exit 2 with usage on bad flags. The planner treats a non-zero exit as "skip, note nothing". Never writes a file.
- **Planner use**: in Step 3, extending the ruling-ledger read's gate (`docs_governance.companion_files`, absent or false: skip). The planner opens the top hits it judges relevant (for an ADR, reads `## Post-acceptance amendments` first), then lists the paths it actually cites under the plan's frontmatter `related:` (already an optional documented key, `doc-governance.md:44,56`). A non-null `duplicate_plan` becomes one prose line under `## Objective` ("Possible duplicate of <path>: advisory"); it never changes `status`, never adds `[NEEDS CLARIFICATION]`, never blocks. Output is advisory and the planner may discard any entry.

## Adversarial Evaluation

Blind critics (two parallel `planner` invocations, `design-aggregate.ts` input) were **not run**: this
spawn has no `Agent` tool, and `autonomy.design_autonomy` is absent from `.blackhole/config.json`,
so the verdict path is the unconditional-blocked one regardless. Self-adversarial pass instead:

- *"It will rot into noise"*: top-5 cap, 0.3 floor, plan-only duplicate signal, deprecated docs
  skipped; the planner, not the script, decides what is cited.
- *"Lexical false negatives are the exact ADR-012 objection"*: yes, and accepted: output is additive,
  a miss equals today's behaviour. A blocking or injecting mode is a different decision and stays
  gated by ADR-012's three prerequisites (recorded in the ADR Consequences).
- *"Prompt-injection through corpus text"*: the script emits no prose; files the planner opens are
  inert display data per the re-anchored doctrine.
- *"Filename tokens on plans are long truncated slugs"* (80 chars, e.g. the `...planning-as-` cut):
  Jaccard on stems tolerates truncation, and the summary leg of the score covers the rest. Test
  fixture includes a truncated-slug plan.

## Component Decomposition

Multi-component: pure matcher, thin CLI, verify check, prompt edit.

```mermaid
flowchart LR
  P[planner.md Step 3] -->|bun run --cwd| C[scripts/doc-related.ts CLI]
  C --> L[scripts/lib/doc-related.ts matcher]
  L --> S[concern-slug.ts deriveConcernSlug / planTargetPath]
  L --> D[doc-index-generate.ts docIndexRow]
  V[checks/doc-related.check.ts] -.grounds.-> P
  V -.grounds.-> C
```

Responsibilities: `lib/doc-related.ts` scoring and corpus load (pure given a docs dir);
`doc-related.ts` flag parsing via `parseFlags` and JSON print; the check guards that the planner
prompt still names the script and its advisory markers; `planner.md` owns the use policy.

## Design Principles Validation

| Axis | Score | Note |
|---|---|---|
| SRP | ✓ | Matcher, CLI, check, prompt each own one concern. |
| OCP | ✓ | Corpus folder list is one constant; a new folder is a one-line add. |
| DRY / V-INT-02 | ✓ | Reuses `concern-slug.ts`, `docIndexRow` (one `export`), `walkMdFilesAbs`, `parseFlags`; no second normaliser, parser or walker. |
| KISS / V-KISS-01 | ~ | Two constants and a closed stopword list; no stemming library, no sidecar index. |
| YAGNI | ✓ | No blocking mode, no reviewer check, no `reviews/` corpus, no Active Constraints read. |
| Pattern | ✓ | Same shape as `design-aggregate.ts`: pure core plus CLI plus grounding check. |

## Refactoring Impact Analysis

| Consumer | Classification | Note |
|---|---|---|
| `scripts/lib/doc-index-generate.ts` `docIndexRow` (private to exported) | TRANSPARENT | Adding `export` changes no call site. |
| `scripts/checks/argv-flags-adoption.check.ts` `TARGET_SCRIPTS` | DEPRECATION | New CLI must be added or the closed allowlist silently stops covering new `parseFlags` adopters. |
| `src/agents/planner.md` Step 3 (and compiled `plugins/**`, `.claude/**`, `.cursor/**`, `codex-*`, `skills/**`) | TRANSPARENT | Additive paragraph; generated trees rebuilt by `bun run build`. |
| `src/references/plan-template.md` frontmatter | TRANSPARENT | Adds optional `related:` line; no check reads frontmatter key order. |
| `documentation/decisions/ADR-012-shared-artifact-substrate.md` | TRANSPARENT | Gains a `## Post-acceptance amendments` entry pointing at the advisory read; decision text unchanged (V-ADR-06 sanctioned mechanism). |
| `src/references/doc-governance.md:56` `related` row | TRANSPARENT | One clause: planner populates it advisorily. |
| `scripts/checks/new-file-test-pairing.check.ts` | TRANSPARENT | New files ship paired tests. |
| `scripts/verify.ts` glob discovery | TRANSPARENT | New `*.check.ts` is auto-discovered, no registry edit. |

## Assumption Audit

| Assumption | Mark | Note |
|---|---|---|
| Title tokens carry enough concern signal | ~ | Titles like "docs-lifecycle: ..." are long; short titles under-match. Advisory, so benign. |
| `docIndexRow` summaries exist for most docs | ✓ | H1 fallback guarantees a non-empty row. |
| Duplicate plans share filename tokens | ~ | Slug truncation and renamed concerns break it; Jaccard 0.6 tuned on fixtures only. |
| Benefit (gain 7) is real | ◐ | Duplicate frequency never measured; Task 4's PR-body measurement is the first data. |
| Skip Track exception is acceptable | ~ | Owner said "every track"; see decision block. |
| ADR-066 is the free number | ✓ | `ls documentation/decisions` tops at 065; no staged or open-PR claim found. The implementer re-checks V-ADR-05 at carry. |

## Gate

### What the owner needs to decide (R-003 executive summary)

- **What**: you chose a script that looks up related plans, ADRs and audits when the planner starts
  an issue, and notes them as suggestions only. The design is ready; this gate is the design
  approval, not a new question.
- **Why**: the Design Track always stops for a human, and this spawn could not run the two blind
  critic reviews (no way to launch them, and automatic design approval is not switched on in
  `.blackhole/config.json`). Nothing is wrong with the design; the safety check is simply
  unrun.
- **Evidence**: planner reads one doc file today (`src/agents/planner.md:42`); ADR-012
  (`:199-228`) only defers a bigger idea, injecting rules into worker prompts, which this does not do.
- **Per-option consequence**: (1) **Approve as written, Skip Track excluded** (recommended): one PR,
  about an afternoon, advisory only. (2) **Approve and include Skip Track**: also changes Step 3's
  Skip carve-out, which is a bigger prompt change; the strongest case for it is that a Skip-track
  rationale plan is itself a document that could duplicate an earlier one. (3) **Run the critic
  review first**: costs one more planner round, buys the unrun check. Not recommending A or B again:
  they were weighed above and A's only edge is size.

### Verdict

`status: blocked`, `failing_checks: ["design_pending_approval"]` (unconditional per Design Track;
`design-aggregate.ts` not invoked because the config gate is off). On `resume_context: design_approved`
the orchestrator-driven promotion stages ADR-066 and its decisions-INDEX row from the ADR text below,
verbatim.

### ADR-066 draft (staged on approval, not before)

Filename `ADR-066-planner-advisory-documentation-read-back.md`. Frontmatter: `type: adr`,
`summary: "The planner looks up related plans, ADRs, audits, brainstorms and investigations through a deterministic matcher script and cites them advisorily; the lookup never blocks, is never auto-applied and emits paths and scores only, so it stays outside ADR-012's deferred worker-context injection"`,
`status: accepted`, `review_trigger: "on making the lookup blocking or injecting its output into worker context, on adding a corpus folder, or on a measured false-negative rate that makes the matcher useless"`,
`created`/`last_updated: 2026-11-29`, `related: [ADR-012, ADR-031, ADR-034, ADR-039]`. Body uses the
`designTrack` heading shape (the eight `##` headings of this note) so `adr-shape.check.ts` matches; the
**Decision** statement inside `## Options + Trade-off Matrix`/`## Gate` is: "The planner runs
`scripts/doc-related.ts` in Step 3 on every track except Skip and may cite its hits under `related:`.
The output is advisory: it never blocks a plan, is never applied without planner judgment, and carries
no corpus prose. Blocking use, worker-prompt injection or Active Constraints consumption remain
ADR-012 Future Work and need its three prerequisites first." Cross-Cutting Heuristic (Trigger A):
Breadth NO (planner only), Stakes NO (advisory), Foreclosure YES: 1/3, so no `ARCHITECTURE.md`
bullet is staged.

## Touch-Paths

- `scripts/lib/doc-related.ts` (new)
- `scripts/lib/doc-related.test.ts` (new)
- `scripts/doc-related.ts` (new CLI)
- `scripts/doc-related.test.ts` (new)
- `scripts/lib/doc-index-generate.ts` (export `docIndexRow` only)
- `scripts/checks/doc-related.check.ts` (new)
- `scripts/checks/doc-related.check.test.ts` (new)
- `scripts/checks/argv-flags-adoption.check.ts` (add one `TARGET_SCRIPTS` entry)
- `src/agents/planner.md` plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/plan-template.md` (optional `related:` frontmatter line)
- `src/references/doc-governance.md` (one clause on the `related` row)
- `documentation/decisions/ADR-012-shared-artifact-substrate.md` (amendments entry only)
- `documentation/decisions/ADR-066-planner-advisory-documentation-read-back.md` and its
  `documentation/decisions/INDEX.md` row (carried from staging, not hand-written by the implementer)
- Owner-gated paths: none. There is no `contributor-contract.json` in this repo; nothing under
  `.github/workflows/**`, `.blackhole/queue.json` or `.blackhole/findings-ledger.json` is touched.

## Codebase Conventions

- Pure core plus thin CLI plus grounding check, as `scripts/design-aggregate.ts` (+ test +
  `checks/design-track.check.ts`). Check ids follow the non-formal grounding namespace precedent
  (`V-DESIGN-01/02` are not rows in `blackhole-vcodes.md`); the implementer confirms
  `vcode-citation.check.ts` accepts the new id before choosing it.
- CLI flags only through `scripts/lib/argv-flags.ts` `parseFlags`/`requireFlag` (V-ARGV-01).
- Tree walk, frontmatter parse and row building only through `check-common.ts` `walkMdFilesAbs` and
  `doc-index-generate.ts`; slug through `concern-slug.ts` (V-INT-02).
- Tests: `bun:test`, colocated `*.test.ts` as `scripts/lib/concern-slug.test.ts`; fixture corpus built
  in a temp dir, never the live `documentation/` tree.
- Comments: one canonical rationale at the definition, no issue numbers in source (V-DOC-05/06).
- Generated indexes: never hand-append (ADR-031); ADR row arrives via carry from the staged fragment.
- Prompt edits land in `src/agents/planner.md` only; `bun run build` regenerates every target.

## Task Breakdown

1. **Matcher lib (test first).** Write `scripts/lib/doc-related.test.ts` red, then
   `scripts/lib/doc-related.ts`. **AC**: `bun test scripts/lib/doc-related.test.ts` passes with cases
   for: query tokenisation (prefix stripping, stopwords, plural trim); filename weight 2 vs summary
   weight 1 exact scores on a fixture; `RELATED_MIN_SCORE` boundary; deterministic tie order; skip of
   `deprecated`/`superseded`; plan-only duplicate Jaccard at `DUPLICATE_MIN_JACCARD` boundary; own
   `planTargetPath` excluded; truncated-slug plan matched; missing docs dir gives
   `{corpus_size: 0, related: [], duplicate_plan: null}`.
2. **Export `docIndexRow`.** **AC**: `bun test scripts/lib/doc-index-generate.test.ts` still passes and
   `grep -n "export const docIndexRow" scripts/lib/doc-index-generate.ts` matches; no other edit in
   that file.
3. **CLI.** `scripts/doc-related.ts` with `--title`, `--issue`, `--repo-root` (default cwd),
   `--limit`; add to `TARGET_SCRIPTS`. **AC**: `bun test scripts/doc-related.test.ts` passes (stdout
   JSON shape, exit 0 on empty corpus, exit 2 on missing `--title`, no file written: temp dir listing
   unchanged) and `bun test scripts/checks/argv-flags-adoption.check.ts`-covering suite or
   `bun run verify` reports V-ARGV-01 ok.
4. **Real-corpus sanity (measurement, not a test).** **AC**: PR body contains the CLI output for three
   real titles (including #1392's own, which must list ADR-012 and ADR-031-class docs or the PR states
   why not) and the threshold constants unchanged unless the output justifies it.
5. **Planner prompt, plan template, doc-governance clause.** Add to `src/agents/planner.md` Step 3 one
   paragraph: command line with `${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?...}}`, gate on
   `docs_governance.companion_files`, cite-only-what-you-opened, `related:` and the one-line duplicate
   note, "advisory, never blocking, never auto-applied", Skip exception inherited from Step 3.
   Add the optional `related:` line to the plan-template frontmatter blocks and the doc-governance
   clause. **AC**: `grep -c "scripts/doc-related.ts" src/agents/planner.md` is at least 1 and
   `grep -n "never auto-applied" src/agents/planner.md` matches; `bun run build` exits 0.
6. **Verify wiring.** `scripts/checks/doc-related.check.ts` (two legs: the planner prompt names
   the script plus the advisory markers via `findMissingGateMarkers` on `read('src/agents/planner.md')`;
   the CLI file exists and imports `parseFlags`). **AC**: `bun test scripts/checks/doc-related.check.test.ts`
   passes including a failing fixture (marker removed gives `ok: false`); `bun run verify` is green.
7. **ADR-012 amendment.** Add a `## Post-acceptance amendments` section with one entry: a narrower,
   advisory, non-injecting planner read now exists (ADR-066); R2's "no consumer" premise is amended
   for that read only; the Future Work prerequisites still bind injection. Also re-anchor the stale
   `reviewer.md:114` citation to `src/references/audit-modules/10-companion-file-audit.md:17` in that
   entry. **AC**: `bun run verify` has no V-ADR-0x finding and `grep -c "ADR-066" documentation/decisions/ADR-012-shared-artifact-substrate.md` is at least 1.
8. **Carry and rebuild.** Implementer carry-step lands ADR-066 and its decisions-INDEX row from
   staging; run `bun run build` twice. **AC**: second `bun run build` leaves `git status --porcelain`
   unchanged from after the first; `ls documentation/decisions | grep -c '^ADR-066'` is 1
   (V-ADR-05); `bun run verify` green.

**One-PR check**: about 4 new source files, 4 new test files, 5 small edits and generated trees.
Reviewable as one PR; if the generated-tree diff is large, it is mechanical. No split proposed.

## Execution Strategy

Order: 2, 1, 3, 4, 6, 5, 7, 8. Local verification is scoped test files, `bun run build` twice and
`bun run verify`; never the full `bun test` suite. Release note: after merge the next release carries
the new planner step, which is what the owner's "run blackhole with the new version" depends on.

## Quality Gate Results (advisory, Design Track)

- touch_paths_declared: PASS
- schema_baseline: PASS (no schema or queue change)
- design_pending_approval: BLOCKING (unconditional; critics unrun, `design_autonomy` off)
- ADVISORY touch_paths_ssot_gap: new `scripts/checks/*.check.ts` and CLI each paired with a test in
  Touch-Paths; `TARGET_SCRIPTS` companion listed.

## Rollback

Revert the PR; the planner returns to its single-read behaviour. No state, queue or schema change.
