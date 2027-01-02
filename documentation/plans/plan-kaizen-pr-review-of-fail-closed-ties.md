---
type: plan
summary: "Break equal-timestamp last_review ties fail-closed in prReviewOf (issue 4161)"
status: current
review_trigger: "on file change"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: fail-closed tie-breaking in `prReviewOf`

Issue #4161.

## Goal

Ensure `prReviewOf` (`scripts/lib/campaign-status/queue.ts`) never fails open on equal-timestamp or missing/unparseable-`at` `last_review` ties across multi-issue PR entries.

## Touch paths

- `scripts/lib/campaign-status/queue.ts` — add secondary severity comparator (`rethink` > `changes_requested` > any other non-`approved` status > `approved`) when `time(b) === time(a)`.
- `scripts/lib/campaign-status/queue.test.ts` — TDD unit tests covering equal-timestamp ties, missing/unparseable `at`, and strictly newer `approved` winning over older blocking verdicts.
- Bundled plugin mirrors updated by `bun run build` (`.cursor/scripts/lib/campaign-status/queue.ts`, `plugins/blackhole/scripts/lib/campaign-status/queue.ts`, `plugins/blackhole-claude/scripts/lib/campaign-status/queue.ts`).
- `documentation/INDEX.md` (via `bun run scripts/generate-doc-index.ts`).

## Verification

- `bun test scripts/lib/campaign-status/queue.test.ts scripts/lib/land/gates-local.test.ts`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
