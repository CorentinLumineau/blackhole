---
issue: #110
plan_base_commit: 9236f96
track: quick
---

# Plan - Issue #110

## Objective
Land three already-written, git-untracked files into a branch + PR to `main`. This is a
**land/commit-only** issue — no content authoring. Verified all three during planning:

- `documentation/decisions/ADR-004-adaptive-phase-routing.md` (264 lines, `status: proposed`)
- `documentation/audits/analysis-blackhole-adaptive-phase-routing.md` (323 lines)
- `documentation/decisions/INDEX.md` (existing file, uncommitted 1-line diff adding the ADR-004 row)

**Verification performed during planning (no defects found — content is complete and
consistent):**

| Check | Result |
|-------|--------|
| ADR-004 "### Re-route checkpoints" section present | Confirmed at line 78, header text exact match, table + prose intact (lines 78–92) |
| ADR-004 frontmatter matches sibling ADR schema (`tracking_initiative`/`status`/`scope`/`supersedes`) | Matches ADR-001/002/003's field set; `status: proposed` is a natural lowercase extension of `accepted`/`superseded` already in use |
| ADR-004 internal link `[ADR-001](ADR-001-five-phase-lifecycle.md)` resolves | Target file exists at that relative path |
| Analysis doc frontmatter matches doc-governance schema (`type`/`status`/`review_trigger`/`created`/`last_updated`/`related`) | Matches sibling `documentation/audits/*.md` files exactly (same 6 fields, same order) |
| Analysis doc internal links (`../decisions/ADR-001-five-phase-lifecycle.md`, x2) resolve | Target file exists at that relative path |
| Analysis doc `status: draft` is a valid, precedented value | Also used by `documentation/architecture/retrospective-blackhole.md` — not a novel/invalid value in this repo, even though it's not one of {current, deprecated, archived} listed in the generic doc-governance rule. Not a defect; no action. |
| INDEX.md row summary matches ADR-004's actual `## Decision` content | "Router-agent adaptive phase routing — single-pass flag contract with re-route checkpoints, flag-derived execution chain (amends ADR-001)" accurately reflects the ADR body (Decision §, Components §, "single-pass" phrasing at line 190 trade-off table) |
| No dangling `TODO`/placeholder text in either doc | `grep -n "TODO\|FIXME\|TBD\|\[PLACEHOLDER\]"` → zero matches in both files |
| Issues #91–#98 (the campaign this ADR grounds) exist on the forge and are largely merged | Confirmed via `gh issue view` — #91, #92, #93, #94, #97 closed; #95, #96, #98 open. This corroborates the issue body's premise: the campaign shipped citing an ADR that was never committed. |

**One non-blocking style note (flag, do not silently rewrite):** ADR-004's `supersedes:`
frontmatter value is `partial (amends ADR-001, does not replace it)` — a prose sentence — where
ADR-002/ADR-003 use a bare ADR id (`supersedes: ADR-002`, `superseded_by: ADR-003`). This is a
deliberate content choice by the ADR's author to express *partial* amendment (a case the
existing bare-id schema has no vocabulary for) — it is not a typo and must not be silently
normalized to `supersedes: ADR-001`, since that would falsely claim full supersession. Leave
as-is; not a defect requiring a fix.

**Discovery — explicitly OUT of scope for this issue, flagging only:** a fourth git-untracked
file exists in the same working tree, `documentation/plans/adr-004-adaptive-routing-campaign.md`
(78 lines, `related:` frontmatter pointing at ADR-004 and the analysis doc, fully written,
describes the #91–#98 issue DAG). Issue #110's body and Touch-Paths list only the three files
above — this campaign-plan doc is not named and must NOT be added to this PR's Touch-Paths
(`V-SCOPE-02`). Recommend the orchestrator file a follow-up issue to land it separately, or fold
it into whichever issue is landing #91's plan artifact. Not actioned here.

## Touch-Paths
- `documentation/decisions/ADR-004-adaptive-phase-routing.md` (new file, git add only — no edits)
- `documentation/audits/analysis-blackhole-adaptive-phase-routing.md` (new file, git add only — no edits)
- `documentation/decisions/INDEX.md` (existing uncommitted 1-line diff — stage as-is)

## Task Breakdown
- [ ] **TDD Baseline Verification**: N/A for this issue — `execution_mode: docs-only` (per
  `worker-schemas.md` / `phase-implement.md`) suppresses the failing-test-first mandate for
  documentation-only Touch-Paths. Instead: run `bun run verify` once on current `main` to confirm
  it is green before branching (baseline-clean check, substituting for the test-suite baseline).
- [ ] **Re-verify file completeness on the worker's own checkout**: Re-run the same checks listed
  in the Objective table above (line-78 section header, frontmatter field parity with sibling
  ADRs/audits, internal link resolution, zero TODO/placeholder matches) against the actual files
  about to be committed — planning-time verification does not substitute for implementer-time
  verification since the files are uncommitted and could theoretically be altered between plan
  and implement.
- [ ] **Create worktree + branch**: `git worktree prune && git fetch --prune`, then a fresh
  worktree on branch `blackhole/issue-110` off current `main` (`V-BRANCH-03`).
- [ ] **Stage exactly the three Touch-Paths files**: `git add documentation/decisions/ADR-004-adaptive-phase-routing.md documentation/audits/analysis-blackhole-adaptive-phase-routing.md documentation/decisions/INDEX.md` — do not run `git add -A`/`git add .` (would also stage the unrelated orphaned campaign-plan file noted above).
- [ ] **Commit**: conventional-commit message, e.g. `docs: land ADR-004 decision doc, audit analysis, and INDEX row (#110)`. No content changes — this is a pure `git add` + commit of pre-written files.
- [ ] **Verify Integrity**: `bun run build && bun run verify` green (explicit AC in the issue body). Confirm no other Touch-Path outside the three files is included in the diff (`git diff main --stat` on the branch).
- [ ] Open PR to `main` with `Closes #110` in the body (`V-GIT-01`).

## Sprint Contract
Done when: the three named files are committed (verbatim, no content edits beyond the two
non-blocking notes above, which are explicitly NOT to be auto-fixed) to `blackhole/issue-110`,
`bun run build && bun run verify` are green on that branch, the PR is opened with `Closes #110`
linkage, and `git diff main --stat` on the branch shows only the three Touch-Paths files
changed (no accidental inclusion of the orphaned campaign-plan doc or any other untracked file).
