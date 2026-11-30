---
issue: 463
plan_base_commit: 41ae5bb
track: quick
task_type: docs
ui_gate: null
rulings_checked_at: 4
---

# Issue #463 — doc-governance repo self-conformance (root INDEX.md, 8 ADR frontmatter backfills, docs_governance config block)

## Objective

Bring blackhole's own `documentation/` tree and `.blackhole/config.json` into conformance with
the doc-governance obligations `documentation-framework-alignment.md`/#442 identified as absent,
closing the F-00067 → PR #487 release chain. Three independent deliverables, all mechanical
data-migration over an already-conforming tree (owner ruling **R-001**, `active`,
`rulings_revision: 4` — this issue implements R-001, it does not conflict with it):

1. Generate root `documentation/INDEX.md` (currently absent).
2. Backfill `type: adr` frontmatter on the 8 ADRs that lack it (ADR-001, 002, 003, 004, 005,
   006, 010, 014) — their `status:` field is already present and already correct; nothing else
   changes.
3. Add the `docs_governance` block to `.blackhole/config.json` so the rule stops being inert on
   this repo.

Route R-00020 (quick, `task_type: docs`, `security_review_required: false`) is honored —
no re-litigation of track, split, design, or clarification.

**Re-verified counts** (superseding the router's/#442's earlier "54"): **57** `.md` files under
`documentation/` at `41ae5bb`. Of those, **31** are eligible for a root `INDEX.md` row —
`documentation/decisions/**` (21 ADRs + `decisions/INDEX.md`, 22 files) and
`documentation/milestones/_archived/**` (4 files) are excluded by
`scripts/checks/doc-health.check.ts`'s own `findOrphanDocs`/`isDecisionsDoc`/`isArchivedMilestone`
predicates — decisions/ is governed by its own per-folder INDEX + `adr-status.check.ts`, and
archived milestones are frozen. 57 − 22 − 4 = 31. Row-ceiling headroom: 31 / 200 = **15.5%** —
169 rows (84.5%) of margin before `V-DOCHEALTH-03`'s row-ceiling advisory would even consider
firing; no tiering is warranted here.

## Touch-Paths

- `documentation/INDEX.md` (new file)
- `documentation/decisions/ADR-001-five-phase-lifecycle.md` (frontmatter only)
- `documentation/decisions/ADR-002-synthesizer-extraction.md` (frontmatter only)
- `documentation/decisions/ADR-003-synthesizer-removal.md` (frontmatter only)
- `documentation/decisions/ADR-004-adaptive-phase-routing.md` (frontmatter only)
- `documentation/decisions/ADR-005-pr-merge-gate-dependency-ordering.md` (frontmatter only)
- `documentation/decisions/ADR-006-kaizen-hunt.md` (frontmatter only)
- `documentation/decisions/ADR-010-autonomous-thinking-routes.md` (frontmatter only)
- `documentation/decisions/ADR-014-autonomy-default-only-mode.md` (frontmatter only)
- `documentation/audits/analysis-blackhole-mercure-synergy.md` (frontmatter only — add missing
  `review_trigger`, see Task 1 note)
- `documentation/audits/analysis-ci-pipeline.md` (frontmatter only — add missing
  `review_trigger`, see Task 1 note)
- `.blackhole/config.json` — **not** a git-tracked path (`.blackhole/` is repo-gitignored per
  `.gitignore:2`); this edit is local campaign runtime state, will not appear in the PR diff, but
  is a real deliverable of this issue's AC #3 and must still be made and verified this session.

No other files. No `src/**` build-source edits (this issue is entirely consumer-tree/local-state,
not a build-target change) — the `src/**` generated-dist-tree citation convention does not apply.

Explicitly **out of scope** (do not touch): the 6 files already over the 400-line ceiling
(splitting them is issue #442's own stated out-of-scope carve-out, inherited here); the 3 missing
canonical folders (`investigations/`, `assessments/`, `runbooks/` — belongs to a different leg of
#442, not enumerated in #463's own AC checklist); `documentation/reviews/review-marketplace-json-path-fix.md`'s
pre-existing `status: final` (outside the `current|deprecated|archived` enum — a pre-existing
defect `doc-health.check.ts` does not detect since it only checks presence, not enum membership;
flag in the PR description, do not fix — V-SCOPE-01, not this issue's concern); issue #464 and
#490 (explicitly excluded from this plan's scope by the spawn prompt).

## Documentation Impact

Omitted — `docs_governance.enabled` is absent from `.blackhole/config.json` at plan time (this
issue is what adds the block), so the Standard/Quick-track Documentation Impact bullet's own gate
condition is unmet.

## Codebase Conventions

- **Root INDEX row format**: `| path | summary | type | status | review_trigger |`, 5 columns,
  cited from `src/references/doc-governance.md` § INDEX.md Maintenance (do not restate the
  schema independently) — row `path` values are relative to `documentation/` itself (e.g.
  `audits/mercure-sync.md`), distinct from `decisions/INDEX.md`'s bare-filename convention.
- **ADR frontmatter shape**: `type: adr` is the first frontmatter key, before `status:` — see
  `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md` and
  `documentation/decisions/ADR-021-durable-artifact-staging.md` for the already-conforming
  pattern to match.
- **ADR status enum**: `accepted | superseded | deprecated` (NOT the generic
  `current | deprecated | archived`) — `.claude/rules/doc-governance.md` § ADR Status Enum,
  enforced by `scripts/checks/adr-status.check.ts`. Do not touch `status:` on any of the 8 ADRs —
  see Task 2's per-ADR table; only `type:` is being added.
- **`docs_governance` block schema**: fixed by `src/references/config-template.md` — use its
  literal example verbatim, do not invent field names or ordering.

## Task Steps

### Task 1 — Generate `documentation/INDEX.md`

Create `documentation/INDEX.md` with a `# Documentation Index` heading and the 5-column table
(see Codebase Conventions above), one row per eligible file. All 31 files below already carry
`type:`/`status:` frontmatter (re-verified this session — no frontmatter change needed on 29 of
them); write each row's `summary` as a fresh one-line description of the doc's content (do not
copy the frontmatter verbatim into the summary column).

**Two files are missing `review_trigger:` in frontmatter** (verified via per-file frontmatter
read, not sampling): `audits/analysis-blackhole-mercure-synergy.md` and
`audits/analysis-ci-pipeline.md`. Both are `type: analysis`, matching the sibling
`audits/analysis-blackhole-adaptive-phase-routing.md`/`audits/analysis-blackhole-routing-reuse-visibility.md`
pattern — add `review_trigger: "on ADR acceptance"` to both files' frontmatter (same value as
those siblings) so the INDEX row's 5th column has a real, non-empty, consistent value rather than
a placeholder.

Eligible paths (relative to `documentation/`), with existing `type` | `status` |
`review_trigger` (frontmatter values as of `41ae5bb`, unchanged except the 2 rows marked `[ADD]`):

| path | type | status | review_trigger |
|---|---|---|---|
| `architecture.md` | reference | current | "on build target change" |
| `architecture/adaptive-routing.md` | architecture | current | "on ADR-004 amendment" |
| `architecture/retrospective-blackhole.md` | retrospective | draft | "on major version release" |
| `audits/analysis-blackhole-adaptive-phase-routing.md` | analysis | draft | "on ADR acceptance" |
| `audits/analysis-blackhole-mercure-synergy.md` | analysis | draft | **[ADD]** "on ADR acceptance" |
| `audits/analysis-blackhole-routing-reuse-visibility.md` | analysis | draft | "on ADR acceptance" |
| `audits/analysis-ci-pipeline.md` | analysis | draft | **[ADD]** "on ADR acceptance" |
| `audits/architecture-coherence.md` | analysis | current | "on release" |
| `audits/autonomous-workflow-parity.md` | analysis | draft | "on ADR acceptance" |
| `audits/build-tree-install-resolution.md` | analysis | current | "on release" |
| `audits/documentation-framework-alignment.md` | analysis | draft | "on mercure release" |
| `audits/mercure-companion-files-gap-analysis.md` | analysis | current | "on protocol change" |
| `audits/mercure-parity-matrix.md` | reference | current | "on release" |
| `audits/mercure-parity-surface.md` | research | current | "on ADR acceptance" |
| `audits/mercure-sync.md` | analysis | current | "on mercure release" |
| `audits/platform-build-verification.md` | audit | current | "on release" |
| `brainstorms/implement-side-quality-parity.md` | brainstorm | deprecated | "on ADR acceptance" |
| `brainstorms/mercure-parity-program.md` | brainstorm | current | "on ADR acceptance" |
| `plans/adr-004-adaptive-routing-campaign.md` | plan | current | "on ADR acceptance" |
| `plans/adr-006-kaizen-hunt-campaign.md` | plan | current | "on ADR acceptance" |
| `plans/plan-adr-007-drift-proof-toolchain-reseating.md` | plan | current | "on ADR acceptance" |
| `plans/plan-campaign-config-confirmation-gate.md` | plan | current | "on ADR acceptance or Bootstrap preflight change" |
| `plans/plan-pr-merge-gate-dependency-ordering.md` | plan | current | "on file change" |
| `plans/plan-routing-visibility-reuse-gate.md` | plan | current | "on ADR acceptance" |
| `plans/story-driven-conformance.md` | plan | current | "on ADR acceptance or kaizen hunt-kind change" |
| `reference/check-utils-blast-radius.md` | reference | current | "on check-utils.ts or scripts/checks/*.check.ts import change" |
| `reference/decision-log.md` | reference | current | "on file change" |
| `reference/product-principles.md` | reference | current | "on new ruling" |
| `reviews/release-v0.13.1-to-head-audit.md` | review | current | "on release" |
| `reviews/review-campaign-config-confirmation-gate.md` | review | current | "on ADR-015 change" |
| `reviews/review-marketplace-json-path-fix.md` | review | final | "on release" |

Note: some `type` values (`audit`, `architecture`, `retrospective`) sit outside
`src/references/doc-governance.md`'s baseline enum (`brainstorm|research|analysis|plan|reference|implementation|review|runbook`)
— this is R-001's explicit license ("where blackhole needs a documentation category mercure
lacks, it is added rather than suppressed"), already adopted by these files pre-issue. Preserve
them as-is; do not normalize to the baseline enum.

**AC** (grep/script-verifiable):
- `documentation/INDEX.md` exists and its table has exactly 31 data rows (header + separator +
  31 = 33 total `|`-prefixed lines).
- `find documentation -name "*.md" ! -path "documentation/decisions/*" ! -name "INDEX.md" ! -path "documentation/milestones/_archived/*" | wc -l` equals `31`, matching the row count above.
- `grep -c 'review_trigger:' documentation/audits/analysis-blackhole-mercure-synergy.md documentation/audits/analysis-ci-pipeline.md` reports `1` for each (frontmatter now present).
- `bun test scripts/verify.doc-health.test.ts` — full green, in particular no `V-DOCHEALTH-01`
  (dangling row) or `V-DOCHEALTH-02` (orphan file) failures. **Resource-frugal gate before
  running**: check `free -m` MemAvailable (≥2500MB) and `cut -d' ' -f1 /proc/loadavg` ÷ `nproc`
  (<2.0) first; prefer `with-test-lock bun test scripts/verify.doc-health.test.ts` if on PATH.
- PR description includes a `## Doc-Tree Health (V-DOCHEALTH-03)` section quoting that check's
  `detail` output verbatim (the over-400-line-ceiling file list — expect ~6, re-verify count
  rather than trusting the #442-era number) and states splitting them is out of scope for this
  PR (issue AC #5) — reviewer-verified, not grep-checkable.

### Task 2 — Backfill `type: adr` on the 8 ADRs

Add a single `type: adr` line as the **first** key inside each file's existing frontmatter block
(matching ADR-007/ADR-021's convention). Do **not** touch `status:`, `scope:`, `supersedes:`,
`related:`, `tracking_initiative:`, or any in-body `## Status` section — all 8 already carry a
correct `status:` value.

Per-ADR `status` value and its source (decision for the "one thing to decide explicitly" ask —
**use each ADR's own existing frontmatter value verbatim; do not apply a uniform default**):

| ADR | `status` (unchanged) | Source |
|---|---|---|
| ADR-001-five-phase-lifecycle.md | `accepted` | Already in file's own frontmatter; matches `documentation/decisions/INDEX.md` row 5 (`adr \| accepted`). No in-body `## Status` section to cross-check. |
| ADR-002-synthesizer-extraction.md | `superseded` | Already in file's own frontmatter (`superseded_by: ADR-003` also present); matches `INDEX.md` row 6. No in-body `## Status` section. |
| ADR-003-synthesizer-removal.md | `accepted` | Already in frontmatter (`supersedes: ADR-002`); matches `INDEX.md` row 7. No in-body `## Status` section. |
| ADR-004-adaptive-phase-routing.md | `accepted` | Already in frontmatter; matches `INDEX.md` row 8. No in-body `## Status` section. |
| ADR-005-pr-merge-gate-dependency-ordering.md | `accepted` | Already in frontmatter; matches `INDEX.md` row 9. No in-body `## Status` section. |
| ADR-006-kaizen-hunt.md | `accepted` | Already in frontmatter; matches `INDEX.md` row 10. No in-body `## Status` section. |
| ADR-010-autonomous-thinking-routes.md | `accepted` | Already in frontmatter; matches `INDEX.md` row 14. **Cross-checked** against in-body `## Status` section (line 14: "Accepted — 2026-07-16 (all five rollout milestones merged: PRs #295–#299)") — leading token "Accepted" agrees case-insensitively (`V-ADR-03`). |
| ADR-014-autonomy-default-only-mode.md | `accepted` | Already in frontmatter; matches `INDEX.md` row 18. **Cross-checked** against in-body `## Status` section (line 13: "Accepted — 2026-07-22") — leading token "Accepted" agrees case-insensitively (`V-ADR-03`). |

**AC** (grep/script-verifiable):
- `grep -L '^type: adr$' documentation/decisions/ADR-001-five-phase-lifecycle.md documentation/decisions/ADR-002-synthesizer-extraction.md documentation/decisions/ADR-003-synthesizer-removal.md documentation/decisions/ADR-004-adaptive-phase-routing.md documentation/decisions/ADR-005-pr-merge-gate-dependency-ordering.md documentation/decisions/ADR-006-kaizen-hunt.md documentation/decisions/ADR-010-autonomous-thinking-routes.md documentation/decisions/ADR-014-autonomy-default-only-mode.md` — empty output (all 8 now have the line).
- `git diff --stat` on these 8 files shows only a 1-line addition each — no `status:` line
  touched (verifies the "unchanged" claim in the table above).
- `bun test scripts/verify.adr-status.test.ts` — full green, no `V-ADR-01/02/03` regressions
  (adding `type:` must not perturb the status checks). Same resource-frugal gate as Task 1.
- `bun test scripts/verify.doc-health.test.ts`'s `V-DOC-GOV-02` result `detail` (if non-empty)
  no longer lists any of the 8 ADR paths above.

### Task 3 — Add `docs_governance` block to `.blackhole/config.json`

Add, verbatim from `src/references/config-template.md`'s example (do not reorder or rename
fields):

```json
"docs_governance": { "enabled": true, "companion_files": true, "docs_impact_routing": true, "write_governance": true, "severity_overrides": {} }
```

as a top-level sibling key in `.blackhole/config.json` (alongside `repo`, `target_branch`,
`merge_mode`, etc.). This file is gitignored (`.gitignore:2` — `.blackhole/`) so this change is
local campaign state, not part of the PR diff; verify and leave it in place for the running
campaign.

**AC**: `jq '.docs_governance' .blackhole/config.json` returns a non-null object with exactly the
5 keys `enabled, companion_files, docs_impact_routing, write_governance, severity_overrides`, and
`jq '.docs_governance.enabled' .blackhole/config.json` returns `true`. **State-safety note**:
never validate this file with a bare `jq empty` after a redirect-based write — use the Write tool
or `.tmp` + `mv` per `blackhole-state.md` § Write protocol; confirm content with `jq
'.docs_governance'` (content-bearing), not existence-only.

## Execution Strategy (Stop Conditions)

- If `bun test scripts/verify.doc-health.test.ts` reports `V-DOCHEALTH-01` (dangling row) or
  `V-DOCHEALTH-02` (orphan file) failures after Task 1, do not proceed to Task 2/3 — the row
  list above was computed from a `find` scan at `41ae5bb`; if the working tree has since
  diverged (new doc added/removed), re-derive the eligible-file list from a fresh `find` rather
  than trusting the table, and re-run this check before declaring Task 1 done.
- If any of the 8 ADRs' in-body `## Status` section (where present) does not case-insensitively
  agree with its frontmatter `status:` after the `type:` insertion, stop and escalate — this
  would indicate a pre-existing corruption `git diff` should already have surfaced; do not
  silently "fix" a status mismatch by editing the ADR's substantive Status prose.
- If `.blackhole/config.json` fails `jq empty` (validate before any read-modify-write, per
  `blackhole-state.md` § Write protocol step 1) — treat as Permanent/Corruption per the error
  classification, stop, and escalate rather than overwriting blind.

## Sprint Contract

Per-task AC above is the definition of done for each task; no task in this plan relies on the
blanket "all tests and linters pass" fallback. Overall PR is done when: `documentation/INDEX.md`
exists with 31 rows resolving via `bun test scripts/verify.doc-health.test.ts` (green, no
V-DOCHEALTH-01/02 findings); all 8 ADRs carry `type: adr` with `status:` unchanged, verified via
`bun test scripts/verify.adr-status.test.ts` (green); `.blackhole/config.json`'s
`docs_governance` block is present and `enabled: true`; the PR description reports the current
V-DOCHEALTH-03 over-ceiling file list with splitting explicitly deferred as out of scope.
