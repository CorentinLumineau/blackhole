---
type: adr
summary: "Feature-detect GitHub native stacked PRs per repo in scripts/lib/native-stack.ts and record stack_api in run-context.json; fail closed to manual stacking whenever stack_api is not available, enforce bottom-PR-only merges, and add no opt-out config key (V-STACK-03)."
status: accepted
review_trigger: "on landing Slice 2 write-probe results (#1742) or extending scripts/lib/native-stack.ts in Slice 3 (#1743)"
created: 2026-12-01
last_updated: 2026-12-01
related:
  - documentation/decisions/ADR-055-regenerated-files-exempt-from-stack-overlap.md
  - documentation/decisions/ADR-051-stacking-only-overlap-strategy.md
  - documentation/audits/analysis-issue-1626.md
  - documentation/investigations/research-github-native-stacked-prs-rest-api.md
---

# ADR-078 — Native Stacked PRs Feature Detection

## Status

Accepted — 2026-12-01 (owner concept-approved 2026-11-29 for issue `#1626`: "native stacked PRs with feature detection; bottom-PR-only merges").

## Context

Manual PR stacking in blackhole uses `PATCH` base retargeting, `parent_tip_sha` capture, and squash-replay merges (`ADR-051`, `ADR-055`). GitHub provides a REST `/stacks` API that can automate linear-chain restacking server-side, but availability across repository visibility/plans, token permissions, and non-GitHub forges cannot be assumed without probing.

## Decision

1. **Single seam (`scripts/lib/native-stack.ts`)**: All native-stack detection and future REST stack operations live in `scripts/lib/native-stack.ts`, calling GitHub REST exclusively through `runGhApi` (`scripts/lib/forge-adapter/cli.ts`, `ADR-027`).
2. **Per-repo feature detection in `run-context.ts`**: At bootstrap/run-context resolution, `probeStackApi()` issues a read-only `GET repos/<owner>/<repo>/stacks?per_page=1` probe (only when `forge` is `github`, `repo` matches a valid `owner/repo` slug, and `forge_channel` is `gh` or `rest`) and records `stack_api: { status: 'available' | 'unavailable' | 'unknown', reason: string | null }` in `.blackhole/run-context.json`.
3. **Fail-closed manual fallback**: `useNativeStack(stackApi)` returns `true` only when `stackApi.status === 'available'`. On `unavailable`, `unknown`, non-GitHub forges, or non-linear topologies (Slices 3–4), blackhole keeps the existing manual stacking path (`R-005`).
4. **Bottom-PR-only merges**: Native stack merges occur strictly from the bottom PR upward, preserving `V-STACK-02` overlap enforcement and `V-STACK-03` (no `stack*` opt-out config key).

## Alternatives Considered

| Option | Why not |
|---|---|
| Assume GitHub `/stacks` is available on all GitHub repos without probing | Breaks on GitHub Enterprise / restricted tokens / non-GitHub forges; violates feature-detection requirement |
| Add a `stack.native` config toggle | Violates `ADR-051` / `V-STACK-03` ("no config key with a `stack` segment") |
| Replace manual stacking immediately without Slice 2 write probe | `U1`–`U4` (server-side restack on `merge-async`, sync merge, `PATCH` base, token scopes) are unverified for write paths |

## Consequences

- Slice 1 ships zero-risk feature detection without altering current manual stack creation or merge execution until Slice 2 (`#1742`) settles unknowns `U1`–`U4` and Slice 3 (`#1743`) extends `scripts/lib/native-stack.ts`.
- Any `run-context.json` consumer can inspect `stack_api.status` deterministically without repeating live probes.
