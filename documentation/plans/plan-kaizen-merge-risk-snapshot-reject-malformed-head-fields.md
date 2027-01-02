---
type: plan
summary: "Reject non-string headRef and non-boolean headIsFork in parseMergeRiskSnapshot instead of silently coercing to undefined and failing open to automerge"
status: archived
outcome: implemented
review_trigger: "on issue-close #4021"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#4021"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #4021

## Objective

Make `parseMergeRiskSnapshot` fail closed whenever `headRef` is present and not a non-empty string or `headIsFork` is present and not a boolean, preventing malformed merge-risk snapshots from silently coercing to `undefined` and failing open to `own_pr: true, automerge: true` (CLI exit `0` instead of exit `2`). Omitted (`undefined`) `headRef` and `headIsFork` remain allowed.

## Touch-Paths

- `scripts/lib/merge-gate/merge-risk.ts`
- `scripts/lib/merge-gate/merge-risk.test.ts`
- `scripts/merge-risk.test.ts`
- Built script sync outputs from `bun run build` (`.cursor/scripts/`, `plugins/blackhole/scripts/`, `plugins/blackhole-claude/scripts/`)
- `documentation/plans/plan-kaizen-merge-risk-snapshot-reject-malformed-head-fields.md`
- `documentation/INDEX.md`

## Documentation Impact

No user-facing documentation or reference contract changes: `scripts/merge-risk.ts` already documents `--files` as `{ files: [{path, status}], patches?, headRef?, headIsFork? }` and exit `2` for malformed inputs. `documentation/INDEX.md` is regenerated to register this archived plan.

## Verification

- `bun test scripts/lib/merge-gate/merge-risk.test.ts scripts/merge-risk.test.ts` (TDD red before fix; all green after fix)
- `bun run typecheck`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --write && bun run scripts/generate-doc-index.ts --check`
