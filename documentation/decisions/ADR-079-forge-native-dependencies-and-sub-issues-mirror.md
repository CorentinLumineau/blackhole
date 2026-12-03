---
type: adr
summary: "Forge sync mirrors every non-terminal queue depends_on edge and every epic_parent to GitHub native blocked-by edges and sub-issues by widening the shipped PR-dependency pipeline, with the queue as SSOT, forge sub-issue edges read back into epic_parent only, hard per-sync call caps, and an explicit loud skip on Gitea and GitLab"
status: accepted
review_trigger: "on a forge adding a sub-issue API Gitea or GitLab can use, on a measured rate-limit failure of the sync, or on issue-close #1630"
created: 2026-12-01
last_updated: 2026-12-01
related:
  - documentation/decisions/ADR-027-forge-adapter-interface.md
  - documentation/decisions/ADR-051-stacking-only-overlap-strategy.md
---

# ADR-079: Mirror the queue DAG to native dependencies and sub-issues

## Status

accepted

## Requirements Framing

The owner approved (2026-11-29, again 2026-12-01) that forge sync mirrors every live queue dependency to GitHub native issue dependencies and sub-issues. Closed #1217 already mirrors dependencies of issues that have an open PR (`scripts/lib/pr-dependencies.ts`). Two things remain: `depends_on` edges of issues with no PR yet, and `epic_parent` as sub-issues. The queue stays the single source of truth; no scheduling, merge-gate or review behaviour changes.

## Options + Trade-off Matrix

Weights: Consistency 3, Blast radius 3, Reversibility 2, Effort 2 (1 poor, 5 good).

| Option | Consistency | Blast radius | Reversibility | Effort | Weighted |
|---|---|---|---|---|---|
| A. Widen the shipped pipeline: nullable `DependencyTarget.pr`, a pre-PR branch in `planPrDependencies`, a small sub-issue adapter surface, one CLI | 5 | 3 | 4 | 3 | 44 |
| B. A second script (`native-edges-sync.ts`) with its own planner and merge | 2 | 4 | 5 | 2 | 36 |
| C. Keep the issue-body lines of section 6.5 only | 5 | 5 | 5 | 5 | 40, but fails the approved scope |

Option C scores well on cost and is rejected only because the owner approved the native mirror knowingly at Pareto 21. B duplicates `merge3`, the unavailable/loud-403 rule and the report shape (V-INT-02, V-DRY-01).

## Adversarial Evaluation

Strongest case against A: widening `isOpenPr` couples a PR-shaped planner to non-PR entries and could regress the stacked-PR path. Mitigation: the pre-PR branch is a separate early branch inside the loop that never reaches the stack, restack or cross-repo code, and the existing `pr-dependencies.test.ts` cases run unchanged. Strongest case against mirroring sub-issues at all: a forge tree the queue never schedules by can mislead. Mitigation: read-back lands in `epic_parent` only, which the queue already treats as non-blocking.

## Decision

1. Make `DependencyTarget.pr` nullable. When `pr` is null the body channel is a no-op and only the native channel acts; GitHub and Gitea use `issue`, GitLab has no pre-PR native edge and reports a skipped row.
2. In `planPrDependencies`, entries with no PR and a non-terminal status are planned by a separate branch: native edges only, no stack, no restack, no cross-repo. A forge-added edge is adopted into `depends_on` only when it names a non-terminal queue issue.
3. Add `getSubIssues(parent)`, `addSubIssue(parent, child)`, `removeSubIssue(parent, child)` to `ForgeAdapter`. GitHub implements them; Gitea and GitLab return `{supported: false}` and the CLI prints a skipped row naming the backend.
4. Sub-issue merge is the same three-way shape against `forge_parent.synced`. A forge-added parent is read back as `epic_parent` only; it is never a `depends_on` edge.
5. Per sync: at most 40 pre-PR `blocked_by` reads (oldest `forge_deps.read_at` first), at most 20 epic parents read and 30 sub-issue writes. Skipped work is reported, never dropped, and the next sync resumes oldest-first.
6. Keep one CLI, `scripts/pr-deps-sync.ts`, one report, one queue write through the state-write-guard.

Constraint promoted to `ARCHITECTURE.md` (see Active Constraints): a forge sub-issue edge never becomes a scheduling edge.

## Component Decomposition

```mermaid
flowchart LR
  CLI[pr-deps-sync.ts] --> SYNC[syncPrDependencies]
  SYNC --> PLAN[planPrDependencies pre-PR branch]
  SYNC --> SUB[planSubIssues]
  PLAN --> ADP[ForgeAdapter get/setDependencies]
  SUB --> ADP2[ForgeAdapter sub-issue methods]
  ADP --> DEP[forge-adapter/dependencies.ts]
```

`planSubIssues` is a pure function in `scripts/lib/sub-issues.ts`; the adapter does the I/O.

## Design Principles Validation

| Axis | Score | Why |
|---|---|---|
| SRP | ✓ | planning is pure, adapters do I/O, CLI wires |
| OCP | ~ | `ForgeAdapter` gains three methods, every backend implements them |
| DRY | ✓ | one merge, one unavailable rule, one report |
| KISS | ~ | one nullable field instead of a parallel interface |
| YAGNI | ✓ | no GitLab or Gitea sub-issue emulation, no replace-parent |

## Refactoring Impact Analysis

| Consumer | Classification | Note |
|---|---|---|
| `scripts/lib/forge-adapter/dependencies.ts:92,114` | BREAKING | `bodies.read(target.pr)` must tolerate null |
| `scripts/lib/forge-adapter/github.ts:179,183`, `gitea.ts:257,261`, `gitlab.ts:150,154` | DEPRECATION | pass through; gitlab list needs a null guard |
| `scripts/backlog-hygiene.test.ts:89`, `scripts/lib/campaign-status/forge-fake.ts` | BREAKING | doubles need the three new methods |
| `scripts/lib/pr-dependencies.ts` rows (`pr` nullable) | BREAKING | `pr-deps-sync.test.ts` fixtures |
| `src/references/queue-dag.md:69`, `forge-sync.md` section 6.8 | TRANSPARENT | documentation only |

## Assumption Audit

| Assumption | Mark | Note |
|---|---|---|
| REST sub-issue endpoints exist on the owner's plan | ✓ | 200 on both repos, 2026-11-29 |
| A forge removal with a surviving `Part of` line flaps | ✓ | converges on the queue value, documented |
| 40 reads and 30 writes per sync keep the token under its hourly limit | ~ | worst case under 200 calls per sync; revisit on a measured failure |
| Gitea has no sub-issue API | ~ | verified by absence from its documented surface; the loud skip makes a wrong assumption visible |

## Gate

Owner-approved concept (recorded for body hash `a500f667...`); no autonomous design verdict is claimed: `autonomy.design_autonomy` is not set, so `design-aggregate.ts` was not invoked and no blind critics ran.

## Alternatives Considered

Option B (second script) and Option C (body lines only), as scored above.

## Consequences

Positive: the forge shows every live dependency and the epic tree; a human can add an edge on the forge and the queue follows. Negative: three more adapter methods per backend, a bounded amount of extra REST traffic, and a documented flap when a `Part of` line contradicts a forge removal.
