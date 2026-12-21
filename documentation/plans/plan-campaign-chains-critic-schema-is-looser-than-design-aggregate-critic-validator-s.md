---
type: plan
summary: "Tighten campaign-chains CRITIC_SCHEMA to mirror design-aggregate isCriticScore, with exported enum constants and a parity test (issue #2671)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2671"
created: 2026-12-21
last_updated: 2026-12-21
---

# Plan - Issue #2671

## Objective

`CRITIC_SCHEMA` in `workflows/campaign-chains.js` accepts critic returns that `isCriticScore` in `scripts/design-aggregate.ts` then refuses as `malformed-input`, so every `needs_design` issue parks with no verdict. Make `CRITIC_SCHEMA` mirror `isCriticScore`, and pin the parity with a test. Adopts the fix already open as PR #2672.

## Touch-Paths

- `workflows/campaign-chains.js` — tighten `CRITIC_SCHEMA`: column scores numbers only (`additionalProperties: {type: number}`), findings requiring `{option, tag, severity, note}` with the tag and severity enums, `adr_citations` in the `AdrCitation` shape. The workflow is plain JavaScript and cannot import the script, so it repeats the enum literals and a parity test pins them to the `design-aggregate.ts` constants.
- `scripts/design-aggregate.ts` — export `DESIGN_FINDING_TAGS` and `DESIGN_FINDING_SEVERITIES` (single source for `isCriticScore` and the workflow schema).
- `workflows/campaign-chains.test.ts` — parity test that asserts the schema's structure (numeric-only column scores, required finding fields, enums equal to the exported constants) and that a critic built from those enums passes `aggregateDesign`. No JSON-schema validator is in the harness, so no rejection is executed.
- plus all generated dist trees per `scripts/lib/build/targets.ts` (the PR carries `.claude/workflows/campaign-chains.js`, `plugins/blackhole-claude/workflows/campaign-chains.js`, and the `design-aggregate.ts` mirrors under `.cursor/`, `codex-skills/`, `plugins/*/scripts/`).

## Task Steps

1. Export `DESIGN_FINDING_TAGS` (`discriminating`, `domain-inherent`) and `DESIGN_FINDING_SEVERITIES` (`CRITICAL`, `NOTABLE`, `MINOR`) from `scripts/design-aggregate.ts`; `isCriticScore` (design-aggregate.ts:124-143) consumes them.
2. Rewrite `CRITIC_SCHEMA` in `workflows/campaign-chains.js` to mirror `isCriticScore`.
3. Add the parity test in `workflows/campaign-chains.test.ts`.
4. Sync the generated copies (byte copies of their sources).

## Acceptance criteria

- **AC**: `CRITIC_SCHEMA` only admits numeric column scores and findings inside the tag/severity enums — schema structure asserted by a test in `workflows/campaign-chains.test.ts`.
- **AC**: the tag and severity enums come from one exported constant in `scripts/design-aggregate.ts`, with a parity test against the workflow schema (`workflows/campaign-chains.test.ts`).

## Quality Gate Results

- touch_paths_declared: PASS
- schema_baseline: PASS (no public schema change; internal validator mirror)

