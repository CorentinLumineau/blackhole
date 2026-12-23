---
type: adr
summary: "A campaign PR that would conflict with any open PR in the target repo is stacked on it by merge, in every merge_mode, with no config key that turns stacking off; overlap is decided by a merge-tree conflict between the two heads after a shared-file prefilter, children are recovered after a parent merge by a merge that uses the recorded parent tip as merge base, and a campaign-side gate (V-STACK-02) refuses an unstacked overlapping PR"
status: accepted
review_trigger: "on a change to the forge's PR retargeting behavior, or on a request for a stacking toggle"
created: 2026-11-11
last_updated: 2026-12-23
related:
  - documentation/decisions/ADR-027-forge-adapter-interface.md
  - documentation/decisions/ADR-048-github-rest-forge-channel.md
  - documentation/reference/product-principles.md
  - documentation/plans/plan-mandatory-stacking.md
---

# ADR-051: Stacking is the only overlap strategy

## Status

Accepted, 2026-11-11 (owner decision gate on issue #1113, ruling R-005).

## Context

Stacking today covers only queue issues, is decided once at dispatch, and recovers after a parent
merge with a rebase and force-push that the docs forbid. A PR opened later, or against an external
open PR such as the Gitea incident of workflows#159 against #157, conflicts with work the campaign
never saw.

## Decision

1. **Scope.** Overlap is computed against every open PR in the target repo, from the files each PR
   changes. The input is one snapshot per turn.
2. **Predicate (D1).** A shared changed file is a prefilter. A real conflict reported by
   `git merge-tree` between the two heads decides whether to stack. Clean-merging overlaps are not
   stacked.
3. **Topology (D3, D4, D5).** The child stacks on the tip of the lowest-numbered overlapping chain.
   A fork PR is never a base: the issue is deferred, or exempted with a named reason if already
   open. Chain depth is capped at 4 by a code constant, not a config key.
4. **Merge only.** Restack and recovery use merges. Nothing rebases or force-pushes a stacked
   branch. After a parent merge, the child gets a merge whose base is the recorded parent tip, then
   a fast-forward push.
5. **Parent merge method (D2).** A parent with open stacked children is merged with a merge commit
   when the repo allows it, otherwise squash.
6. **Gate (D11).** A campaign-side `stack-check` hard stop (V-STACK-02) at PR open, before review
   and before merge, plus `pr-lint.sh` on this repo. A consumer CI job is a follow-up.
7. **No opt-out (D10, AC 5).** No config key matching stacking exists; a verify check keeps it so.
8. **Escape (D6) and propagation (D7, D8).** An owner-approved unstack after 72 hours of parent
   idleness; lazy fix-round propagation; the LGTM carries over when the child's patch-id is
   unchanged.

## Alternatives Considered

- **Shared file as the predicate.** Simpler and catches semantic coupling, but stacks every PR on
  hot files such as `documentation/INDEX.md` into one chain.
- **A stacking toggle.** Flexible, but it is the opt-out the owner ruled out.
- **Squash everywhere.** Keeps main linear, but forces a child push and CI rerun after every parent
  merge.

## Consequences

- A squash-merged parent still costs each direct child one push and one CI run. A merge-commit
  parent does not.
- External AI reviewers re-review the new child head; the campaign posts diff-equivalence evidence.
- The adapters gain `prFiles` and `prChangeBase`; Gitea support is verified by a live probe
  recorded in the M1 PR.

## Post-acceptance amendments

- **2026-11-18 — D1 refined for regenerated files (#1303, ruling R-005, ADR-055).** A path in
  `REGENERATED_PATHS` (`scripts/lib/stack-overlap.ts`; today only the generated root
  `documentation/INDEX.md`) is no overlap: it is dropped before the shared-file prefilter, and a
  `git merge-tree` conflict whose conflicted paths all lie in it reads as clean. A conflict in any
  other file still stacks, and an empty or unreadable conflicted-path list is never clean. The
  same filter applies at dispatch (`pickStackParent`). Rationale: R-005 exists so every PR merges
  smoothly; stacking unrelated doc-carrying PRs on that one file serialized them behind any
  owner-held parent, while two siblings' sorted index rows either merge textually or are
  regenerated mechanically (ADR-055 § Alternatives). Who regenerates and when: on a clean
  textual merge the sorted rows union correctly; when a sibling merges first into the same gap,
  the later PR goes CONFLICTING and the Step 0.5 `implementer` in conflict-resolution mode runs
  `bun run scripts/generate-doc-index.ts --write` (`merge-conflict-protocol.md` § Classification
  rule, item 1). `V-DOCHEALTH-04` on the PR head and on `main` is the blocking backstop. The
  predicate stays a real merge-tree conflict, with no toggle and no config key; owner-approved
  2026-11-18.
- **2026-12-03 — Native stacked PRs leave D4 unchanged for Blackhole's own actions (#1802, ADR-078).** A PR that is a member of an open GitHub native stack is never retargeted, merges only as the bottom of its stack, and is offered as a stack parent only as the top (`guardNativeMember`, `scripts/lib/native-stack.ts`). These guards narrow what Blackhole does to a stack it does not own; the V-STACK-02 overlap predicate, the stack depth cap and D4 itself are untouched, and nothing creates a native stack or changes the merge transport.
- **2026-12-23 — A stacked PR is not moved to another chain (D3 refined).** A PR has one base, so a PR that overlaps two unrelated chains cannot sit on both: following the overlap that is not in its own chain dropped its parent's work and brought that overlap back on the next check, every turn. While its parent is open, a PR now moves only to a PR stacked above that parent; an overlap in any other chain is reported (`keep`, `pickParent` in `scripts/lib/stack-overlap.ts`). A root the campaign owns is still linearized onto the kept parent. The V-STACK-02 gate accepts the PR meanwhile: it cannot merge before its parent, and the re-check that follows that landing stacks it on what is left.
