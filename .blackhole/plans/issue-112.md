---
issue: #112
plan_base_commit: 8e41f7e
track: quick
---

# Plan - Issue #112

## Objective
Land one already-written, git-untracked file into a branch + PR to `main`. This is a
**land/commit-only** issue — no content authoring. Same class of gap as #110 (which landed
ADR-004's decision doc + audit analysis + INDEX.md row), explicitly deferred to this separate
issue by #110's planner because it was out of #110's declared Touch-Paths (V-SCOPE-02):

- `documentation/plans/adr-004-adaptive-routing-campaign.md` (77 lines)

**Verification performed during planning (no defects found — content is complete and
consistent with the now-landed reality):**

| Check | Result |
|-------|--------|
| File is still git-untracked in the main worktree | Confirmed: `git log --oneline -1 -- documentation/plans/adr-004-adaptive-routing-campaign.md` returns nothing; `git status --short` shows `?? documentation/plans/` |
| Frontmatter schema matches doc-governance schema (`type`/`status`/`review_trigger`/`created`/`last_updated`/`related`) | Matches the pattern used by ADR-004's sibling docs (audit analysis) landed via #110/PR #116 — same 6 fields, same order |
| `related:` links resolve | Both targets (`documentation/decisions/ADR-004-adaptive-phase-routing.md`, `documentation/audits/analysis-blackhole-adaptive-phase-routing.md`) exist on `main`, landed via PR #116 (`8098392 docs: land ADR-004 decision doc, audit analysis, and INDEX row (#110) (#116)`) |
| No dangling `TODO`/placeholder text | `grep -n "TODO\|FIXME\|TBD\|\[PLACEHOLDER\]"` → zero matches |
| Issue DAG (#91–#98) referenced in the campaign doc does not contradict now-landed reality | Re-checked all 8 issues via `gh issue view`: **all 8 are now CLOSED** (#91–#98), fully matching the doc's own "## Success Criteria" checkbox "All 8 issues merged, each via its own reviewed PR with `Closes #N` linkage." The doc's Issue DAG/wave table is a static historical description (size/priority/Pareto labels at filing time) — it makes no live-status claim that could go stale, so the fact that all issues have since closed is *corroborating*, not contradicting |
| "Agent roster = 7" success-criteria claim | Confirmed: `src/agents/` contains exactly 7 files — coordinator, orchestrator, planner, implementer, reviewer, router, investigator — matching the doc's claim exactly |
| ADR-004's `status:` field vs. the doc's `review_trigger: "on ADR acceptance"` | ADR-004 frontmatter still reads `status: proposed` (not yet formally accepted) even though its 8 implementation issues are closed — this is consistent, not a defect: the review trigger names a *future* event that simply hasn't fired yet. Not actioned here (ADR-004's status field is out of this issue's Touch-Paths) |
| No stale issue numbers or renamed issues | Cross-checked all 8 issue titles against the doc's mermaid node labels (`route schema`, `recovery protocol`, `orchestrator dispatch`, `planner skip+design tracks`, `ROUTER AGENT`, `investigator agent`, `implementer execution_mode`, `review extensions`) — all match the actual closed-issue titles' subject matter (schema/config/ledger, recovery protocol, flag-derived dispatch, skip+design tracks, router agent, investigator agent, execution_mode plumbing, security-mode+skip-PR review) |

**Conclusion: no content edits needed.** The file is complete, internally consistent, and its
forward-looking success criteria have since been fulfilled by the merged campaign. Land it
verbatim.

## Touch-Paths
- `documentation/plans/adr-004-adaptive-routing-campaign.md` (new file, git add only — no edits)

## Task Breakdown
- [ ] **TDD Baseline Verification**: N/A for this issue — `execution_mode: docs-only` (per
  `worker-schemas.md` / `phase-implement.md`) suppresses the failing-test-first mandate for
  documentation-only Touch-Paths. Instead: run `bun run verify` once on current `main` to confirm
  it is green before branching (baseline-clean check, substituting for the test-suite baseline).
- [ ] **Re-verify file completeness on the worker's own checkout**: Re-run the same checks listed
  in the Objective table above (frontmatter field parity, `related:` link resolution, zero
  TODO/placeholder matches, issue-DAG consistency against current forge state) against the actual
  file about to be committed — planning-time verification does not substitute for
  implementer-time verification since the file is uncommitted and could theoretically be altered
  between plan and implement.
- [ ] **Create worktree + branch**: `git worktree prune && git fetch --prune`, then a fresh
  worktree on branch `blackhole/issue-112` off current `main` (`V-BRANCH-03`).
- [ ] **Stage exactly the one Touch-Paths file**: `git add documentation/plans/adr-004-adaptive-routing-campaign.md` — do not run `git add -A`/`git add .` (the working tree may contain other unrelated untracked files at implement time).
- [ ] **Commit**: conventional-commit message, e.g. `docs: land ADR-004 campaign implementation plan (#112)`. No content changes — this is a pure `git add` + commit of a pre-written file.
- [ ] **Verify Integrity**: `bun run build && bun run verify` green (explicit AC in the issue body). Confirm no other file outside the one Touch-Path is included in the diff (`git diff main --stat` on the branch).
- [ ] Open PR to `main` with `Closes #112` in the body (`V-GIT-01`).

## Sprint Contract
Done when: `documentation/plans/adr-004-adaptive-routing-campaign.md` is committed verbatim (no
content edits) to `blackhole/issue-112`, `bun run build && bun run verify` are green on that
branch, the PR is opened with `Closes #112` linkage, and `git diff main --stat` on the branch
shows only the one Touch-Path file changed (no accidental inclusion of any other untracked
file).
