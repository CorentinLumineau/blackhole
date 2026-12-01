---
type: audit
summary: "Pre-plan analysis for issue #1626: maps GitHub native stacked PRs feature detection and rollout slices, defines open unknowns U1-U4 for Slice 2 (#1742), and preserves the manual fallback path under R-005."
status: current
review_trigger: "on issue-close #1626"
created: 2026-12-01
last_updated: 2026-12-01
related:
  - documentation/investigations/research-github-native-stacked-prs-rest-api.md
  - documentation/decisions/ADR-078-native-stacked-prs-feature-detection.md
  - documentation/decisions/ADR-055-regenerated-files-exempt-from-stack-overlap.md
---

# Issue #1626 Analysis — GitHub Native Stacked PRs

## Context

Blackhole currently builds and repairs PR stacks manually by setting PR bases, retargeting via `PATCH /repos/{owner}/{repo}/pulls/{n}`, capturing `parent_tip_sha`, and running squash-replay merges (`scripts/stack-check.ts`, `scripts/stack-repair.ts`, `scripts/lib/stack-overlap.ts`). GitHub's native stacked PRs REST API (`/stacks`, `/stacks/{n}/add`, `merge-async`) can offload linear-chain restacking server-side when available, while manual stacking remains required for non-GitHub forges, repositories where the endpoint is unavailable, and non-linear/tree topologies.

## Open Unknowns (`U1`–`U4`, settled by Slice 2 `#1742`)

Before Slice 3 (`#1743`) creates or extends native stacks in production campaigns, the live throwaway-base probe in `#1742` must settle four empirical unknowns:

| ID | Unknown | Probe check in `#1742` |
|---|---|---|
| `U1` | Server-side restack on `merge-async` | Squash-merge bottom PR of a 2-PR stack via `merge-async`; observe whether the child PR is automatically retargeted and rebased, whether its head SHA changes, and whether `CONFLICTING` occurs. |
| `U2` | Sync `PUT /pulls/{n}/merge` behavior | Merge a bottom stack member synchronously via `PUT /pulls/{n}/merge`; observe whether native restack still triggers or breaks the stack. |
| `U3` | `PATCH /pulls/{n}` base on a stack member | Attempt `PATCH` on `base` of a PR belonging to an active stack; observe whether GitHub rejects it, dissolves the stack, or updates membership. |
| `U4` | Stack lookup and token permissions | Verify `GET /stacks?pull_request=N` on an open stack and determine minimum token permissions (`pull_requests: write`, `contents: write`) across public and private Free personal repositories. |

## Four-Slice Rollout

1. **Slice 1 (`#1626`)**: Per-repo read-only feature detection in `scripts/lib/native-stack.ts`, persisted as `stack_api` in `.blackhole/run-context.json`, fail-closed `useNativeStack()` fallback, and ADR-078.
2. **Slice 2 (`#1742`)**: Live write probe on a throwaway `stack-probe/base` branch settling `U1`–`U4` (gates Slices 3 and 4).
3. **Slice 3 (`#1743`)**: Extend `scripts/lib/native-stack.ts` with `POST /stacks` and `POST /stacks/{n}/add` for linear chains at Step 3b, with per-child manual fallback on trees/fan-outs/errors.
4. **Slice 4**: Bottom-PR-only `merge-async` integration (per owner decision 2026-11-29) while preserving `V-STACK-02` and `V-STACK-03` invariants.
