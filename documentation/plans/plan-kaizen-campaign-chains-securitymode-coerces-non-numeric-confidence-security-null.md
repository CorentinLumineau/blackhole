---
type: plan
summary: "[Kaizen] campaign-chains securityMode coerces non-numeric confidence.security (null, '', false, strings) into true"
status: archived
outcome: implemented
review_trigger: "on issue-close #3997"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#3997"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan #3997 — Keep Cautious Security-Mode Dispatch on Non-Numeric `confidence.security`

## Objective

Fix `securityMode` in `workflows/src/campaign-chains/dispatch.js` so `route.confidence?.security` no longer relies on implicit JavaScript `<` coercion, while preserving fail-closed security review semantics (`review-core.md` § Security-mode review): any recorded `confidence.security` that is not a numeric value `>= ROUTER_CONFIDENCE_THRESHOLD` (including `null`, `false`, `true`, `''`, `'55'`, `'95'`, `NaN`, `'low'`, `[]`, `{}`) triggers `security-mode`, whereas an absent (`undefined`) value leaves `route.security_review_required === true` to decide. Keep `lowDesignConfidence` unchanged in `workflows/src/campaign-chains/helpers.js` without introducing single-caller abstractions.

## Touch-Paths

- `workflows/src/campaign-chains/dispatch.js`
- `workflows/campaign-chains.js`
- `.claude/workflows/campaign-chains.js`
- `plugins/blackhole-claude/workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`
- `documentation/INDEX.md`
- `documentation/plans/plan-kaizen-campaign-chains-securitymode-coerces-non-numeric-confidence-security-null-.md`

## Documentation Impact

- `docs_governance.enabled` is `true`; stages this plan and carries it into `documentation/plans/` and `documentation/INDEX.md`.

## Verification

- `bun test workflows/campaign-chains.test.ts`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
