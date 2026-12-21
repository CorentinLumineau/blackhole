---
type: plan
summary: "Document how the orchestrator loads the campaign-chains workflow, with a one-refusal stop rule (issue #2669)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2669"
created: 2026-12-21
last_updated: 2026-12-21
---
# Plan - Issue #2669: document how the orchestrator loads the campaign-chains workflow, with a one-refusal stop rule

## Objective
`src/references/claude-code-native.md` § Claude Code names the shipped `workflows/campaign-chains.js` but never says how to hand it to the `Workflow` tool; a session that passed the plugin-cache path as `scriptPath` was refused 68 times in one campaign. State the load step (Read the shipped file, then pass its text as `script`; `scriptPath` only for a path this session already read) and a stop rule (after one refusal, never retry the same `scriptPath`: load inline, else take the Agent fallback). Pareto: gain=5 effort=1 priority=50.

## Touch-Paths
- `src/references/claude-code-native.md` (§ Claude Code, the campaign-chains paragraph)
- `scripts/verify.campaign-chains-load.test.ts` (new: the reference states the inline load and the stop rule)
- Build copies of the changed reference (`bun run build`)
- `documentation/plans/plan-document-the-campaign-chains-workflow-load-step.md` (this plan, carried) and `documentation/INDEX.md`

## Documentation Impact
The reference is the documentation. `orchestrator-dispatch.md` only cites the workflow's `designOne` and needs no edit (V-DOC-05: the rule lives once, in claude-code-native.md).

## Task Steps
1. Test first (red): the claude-code-native.md source states the inline load through `script` and the one-refusal stop rule naming the Agent fallback.
2. Edit the paragraph; run `bun run build`.

## Acceptance Criteria (machine-verifiable)
- **AC1**: `bun test scripts/verify.campaign-chains-load.test.ts` passes (red before step 2).
- **AC2**: every built copy of claude-code-native.md that carries the Claude Code section contains the stop rule (asserted in the same test over the built trees).

## Quality Gate Results (Quick)
- touch_paths_declared: PASS
- schema_baseline: PASS (docs only)
