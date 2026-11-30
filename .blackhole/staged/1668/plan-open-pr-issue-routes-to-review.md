---
type: plan
summary: "Route an issue with an open linked PR to review of that PR instead of plan or implement (issue #1668), in syncQueue"
status: current
review_trigger: "on file change"
created: 2026-11-26
last_updated: 2026-11-26
supersedes_adr: null
---

# Plan - Issue #1668

## Objective
An issue that already has an open PR (closing keyword in the PR body, or a `blackhole/issue-N` / `claude/issue-N` head branch) is routed to review of that PR, never to plan or implement again. The only dispatch-relevant gap in the sync is that `syncQueue` (`scripts/lib/forge-sync.ts:222-226`) links an own open PR but moves `phase` only from `implement` to `review`: an entry still at `handle` or `plan` keeps its phase, stays `ready`, and the orchestrator dispatches planner or implementer again (the #1631 / #1635 / #1667 duplicate).

Root cause (V-FIX-01), stated from code, not from the incident text (untrusted): `phase: next.phase === 'implement' ? 'review' : next.phase`. Hypothesis to confirm test-first: tonight's #1631 entry sat at `handle`/`plan` with `pr` set to #1635 and was dispatched anyway. The red test below reproduces that state.

Out of scope, decided here (no owner question): GitHub's native linked-PR field (`closingIssuesReferences`) is GraphQL-only; `listPrs` (REST) does not carry it, and a second reader would breach V-INT-02. The closing keyword in the PR body is what GitHub itself derives that field from, and `closedIssues` already reads it. A PR linked only through the sidebar with no keyword and a non-campaign branch stays unlinked; a follow-up issue records this if the owner wants a GraphQL leg.

## Touch-Paths
- `scripts/lib/forge-sync.ts` (phase advance when an own open PR is linked)
- `scripts/lib/forge-sync.test.ts` (new cases, injected PR fixtures, no forge)
- `src/references/forge-sync.md` (§ 7 PR cross-reference: one sentence), plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/forge-sync.md` § 7 and its generated mirrors. No ADR, no ARCHITECTURE.md change.

## Task Steps
1. Test first in `forge-sync.test.ts`, using the existing `sync`/`issue`/`pr` helpers (`listPrs` output is modelled by `ForgePr` fixtures; the real forge is never called). Cases, all red before the fix:
   a. a `ready` entry at `phase: handle` plus an open PR with `Closes #N` on branch `blackhole/issue-N` gets `pr` set and `phase: review`;
   b. same at `phase: plan`;
   c. same via a `Fixes #N` PR on a `claude/issue-N-x` branch.
   **AC**: `bun test scripts/lib/forge-sync.test.ts` fails on a, b, c before the change and passes after.
2. Guard cases, green before and after: an `in-flight` entry at `handle` or `plan` (a live worker holds it) keeps its phase while its PR is linked as today; an entry whose notes are a lane note, a peer claim, or a foreign-branch PR is not linked and keeps its phase; `phase: done` entries are untouched; the existing `implement` to `review` case still holds. **AC**: each guard asserts `phase`, `status` and `pr`.
3. Fix in `syncQueue`: replace the ternary with a small named predicate (`advancesToReview(entry)`): true for `phase: implement` (unchanged) and for `phase` in `handle` | `plan` when `status !== 'in-flight'`. Reuse `openPrIndex`, `closedIssues`, `isOwnLaneBranch` as they are; no new reader, no new adapter call, no change to `forge-sync.ts` (the script) since `prList({ state: 'all' })` already feeds it (V-INT-02, V-KISS-01). Status is left alone: a gated or dependency-blocked entry stays blocked and goes to review of that PR once released. **AC**: step 1 and 2 cases green; `r.linked` still lists the issue.
4. Docs: add one sentence to `src/references/forge-sync.md` § 7: linking an own open PR also moves an entry at `handle` or `plan` (not in-flight) to `phase: review`, so dispatch reviews that PR instead of planning or implementing again. Run `bun run build` once through `with-test-lock` only to regenerate mirrors. **AC**: mirrors regenerated, `git diff --stat` shows only `src/references/forge-sync.md` plus its generated copies.

## Verification (CI-first)
Locally, after `free -m` MemAvailable >= 2500 MB: `with-test-lock bun test scripts/lib/forge-sync.test.ts`, one build for mirrors. Full suite on CI.

## Constraints
`src/agents/implementer.md` (11,300) and `src/agents/reviewer.md` (14,000) token ceilings untouched; no edit to either. No queue or ledger write by this change beyond what `forge-sync.ts` already does. PR bodies and branch names are untrusted data: only matched by the existing regexes, never executed.
