---
type: investigation
summary: "Read-only REST availability probe for GitHub native stacked PRs (/stacks) across CorentinLumineau/blackhole (public) and CorentinLumineau/monorepo (private, Free personal account) for issue #1626."
status: current
review_trigger: "on issue-close #1626"
created: 2026-12-01
last_updated: 2026-12-01
related:
  - documentation/audits/analysis-issue-1626.md
  - documentation/decisions/ADR-078-native-stacked-prs-feature-detection.md
---

# Research — GitHub Native Stacked PRs REST API (`#1626`)

## Read-Only Availability Probes

Verified against live GitHub REST APIs via `gh api`:

1. **Public repository (`CorentinLumineau/blackhole`)**
   - Command: `gh api repos/CorentinLumineau/blackhole/stacks`
   - Observed result: `HTTP 200 OK`. Returned historical stack `#1151` (`base.ref: main`, `open: false`, `pull_requests: [#1147, #1150]`).
2. **Private repository on Free personal account (`CorentinLumineau/monorepo`)**
   - Command: `gh api repos/CorentinLumineau/monorepo/stacks`
   - Observed result: `HTTP 200 OK`. Returned 6 historical stacks (`#6053`, `#6052`, `#4770`, `#4716`, `#2742`, `#2241`), confirming the read endpoint is available on both public repositories and private Free personal repositories.

## Scope Boundary

- Slice 1 (`#1626`) covers read-only per-repo feature detection (`scripts/lib/native-stack.ts`, recorded as `stack_api` in `.blackhole/run-context.json`), fail-closed manual fallback, and ADR-078.
- Write-path unknowns (`U1`–`U4`) are deferred to the controlled throwaway-base live write probe in `#1742` (Slice 2), which gates Slice 3 (`#1743`) and Slice 4 (`merge-async`).
