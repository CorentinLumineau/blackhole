---
type: plan
summary: "Plan: preserve unknown row fields in owner-decisions.json and pending-decisions.json writers"
status: archived
outcome: implemented
review_trigger: "on issue-close #1747"
created: 2026-12-01
last_updated: 2026-12-01
---

# Plan - Issue #1747

## Objective
Preserve unknown row fields in `owner-decisions.json` and `pending-decisions.json` writers (`scripts/lib/campaign-status/record.ts` and `scripts/lib/campaign-status/pending-decisions.ts`) so older or skewed plugin builds never strip fields such as `concept_approval` or future keys.

## Touch-Paths
- `scripts/lib/campaign-status/record.ts`
- `scripts/lib/campaign-status/pending-decisions.ts`
- `scripts/lib/campaign-status/record.test.ts`
- `scripts/lib/campaign-status/pending-decisions.test.ts`
- Built plugin outputs regenerated via `bun run build`
- `documentation/plans/plan-campaign-record-passthrough-unknown-row-fields.md`
- `documentation/INDEX.md`

## Approach
1. In `readDecisions` (`scripts/lib/campaign-status/record.ts`), shallow-clone the input row (`{ ...d, date: d.date, text: d.text.trim() }`) instead of constructing a whitelisted object, normalizing known fields (`refs`, `concept_approval`) without dropping unknown keys (including unknown keys nested in `concept_approval` when valid).
2. In `pending-decisions.ts`, verify `readPendingDecisions`, `addPendingDecision`, `resolvePendingDecision`, and `writePendingDecisions` preserve all unknown fields on untouched rows and merged twin rows.
3. Add TDD unit/CLI tests asserting `{ concept_approval: {...}, future_key: 1 }` survives `campaign-record.ts decision`, and unknown fields on unrelated rows survive `park` and `resolve` in both stores.
