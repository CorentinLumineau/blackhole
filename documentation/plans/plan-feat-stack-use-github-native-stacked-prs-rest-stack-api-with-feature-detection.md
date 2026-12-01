---
type: plan
summary: "Slice 1 of #1626: per-repo REST feature detection for GitHub native stacked PRs via scripts/lib/native-stack.ts recorded in run-context.json, fail-closed manual fallback, ADR-078, and U1-U4 analysis for Slice 2 (#1742)."
status: archived
outcome: implemented
review_trigger: "on issue-close #1626"
created: 2026-12-01
last_updated: 2026-12-01
related:
  - documentation/decisions/ADR-078-native-stacked-prs-feature-detection.md
  - documentation/audits/analysis-issue-1626.md
  - documentation/investigations/research-github-native-stacked-prs-rest-api.md
---

# Plan — Issue `#1626` (Slice 1: Feature Detection & Seam)

## Objective

Introduce `scripts/lib/native-stack.ts` as the single seam for GitHub native stacked PRs, wire read-only per-repo feature detection (`stack_api`) into `scripts/run-context.ts`, preserve fail-closed manual fallback, and record ADR-078 plus unknowns `U1`–`U4` for Slice 2 (`#1742`).

## Touch-Paths

- `scripts/lib/native-stack.ts`, `scripts/lib/native-stack.test.ts`
- `scripts/run-context.ts`, `scripts/run-context.test.ts`
- `documentation/decisions/ADR-078-native-stacked-prs-feature-detection.md`, `documentation/decisions/INDEX.md`
- `documentation/audits/analysis-issue-1626.md`, `documentation/investigations/research-github-native-stacked-prs-rest-api.md`
- durable plan + regenerated `documentation/INDEX.md`

## Task Breakdown

1. Implement `probeStackApi`, `classifyStackApiResponse`, and `useNativeStack` in `scripts/lib/native-stack.ts` using `runGhApi`.
2. Add unit tests in `scripts/lib/native-stack.test.ts` covering 200, 404/410, 403, 401, 5xx, `ENOENT`, `ETIMEDOUT`, non-GitHub forges, invalid/missing slugs, and non-REST channels.
3. Wire `stack_api` into `scripts/run-context.ts` and test both `unknown` (missing repo) and `unavailable` (`forge: 'gitlab'`) in `scripts/run-context.test.ts`.
4. Author ADR-078, `analysis-issue-1626.md` (`U1`–`U4`), the REST availability investigation note, and regenerate `documentation/INDEX.md`.
5. Run `bun run build` twice (idempotent) and `bun run verify`.
