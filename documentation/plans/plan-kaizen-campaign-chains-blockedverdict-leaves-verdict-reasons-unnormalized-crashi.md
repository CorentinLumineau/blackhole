---
type: plan
summary: "[Kaizen] campaign-chains blockedVerdict leaves verdict.reasons unnormalized, crashing afterPromote when promote is blocked"
status: archived
outcome: implemented
review_trigger: "on issue-close #3998"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#3998"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan #3998 — Normalize `verdict.reasons` and `scorer_results` in `blockedVerdict`

## Objective

Ensure `blockedVerdict(verdict)` in `workflows/src/campaign-chains/design.js` normalizes both `reasons` and `scorer_results` to arrays (`Array.isArray(...) ? ... : []`), so `afterPromote` never throws a `TypeError` when spreading `design_verdict.reasons` on a blocked design-promote outcome with omitted, `null`, or non-array fields.

## Touch-Paths

- `workflows/src/campaign-chains/design.js`
- `workflows/campaign-chains.js`
- `.claude/workflows/campaign-chains.js`
- `plugins/blackhole-claude/workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`
- `documentation/INDEX.md`
- `documentation/plans/plan-kaizen-campaign-chains-blockedverdict-leaves-verdict-reasons-unnormalized-crashi.md`

## Documentation Impact

- `docs_governance.enabled` is `true`; stages this plan and carries it into `documentation/plans/` and `documentation/INDEX.md`.

## Verification

- `bun test workflows/campaign-chains.test.ts`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
