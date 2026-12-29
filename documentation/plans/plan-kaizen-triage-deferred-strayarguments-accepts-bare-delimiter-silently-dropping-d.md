---
type: plan
summary: "[Kaizen] triage-deferred strayArguments accepts bare -- delimiter, silently dropping --dry-run/--offline into live writes"
status: archived
outcome: implemented
review_trigger: "on issue-close #4004"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#4004"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan #4004 — Reject Bare `--` and Trailing Tokens in `triage-deferred` Argument Parsing

## Objective

Fix `strayArguments` in `scripts/lib/triage-deferred/pattern-mode.ts` (and its callers in `parsePatternArgs` and `scripts/triage-deferred-findings.ts` `main()`) so a bare `--` delimiter and any tokens following it are never silently ignored while `parseFlags` stops at `--`. Passing `-- --dry-run` or `-- --offline` must be rejected with an error instead of silently executing live triage or forge issue promotion.

## Touch-Paths

- `scripts/lib/triage-deferred/pattern-mode.ts`
- `scripts/lib/triage-deferred/pattern-mode.test.ts`
- `scripts/triage-deferred-findings.ts`
- `scripts/triage-deferred-findings.test.ts`
- `documentation/INDEX.md`
- `documentation/plans/plan-kaizen-triage-deferred-strayarguments-accepts-bare-delimiter-silently-dropping-dry-.md`
- Generated dist copies rebuilt via `bun run build` (`.cursor/scripts/`, `plugins/blackhole/scripts/`, `plugins/blackhole-claude/scripts/`)

## Documentation Impact

- `docs_governance.enabled` is `true`; stages this plan and carries it into `documentation/plans/` and `documentation/INDEX.md`.

## Verification

- `bun test scripts/lib/triage-deferred/pattern-mode.test.ts scripts/triage-deferred-findings.test.ts`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
