---
type: plan
summary: "model-routing: the Agent tool now takes effort - decide whether spawns pass the tier effort"
status: archived
outcome: implemented
review_trigger: "on issue-close #2683"
created: 2026-12-22
last_updated: 2026-12-22
issue: "#2683"
track: quick
supersedes_adr: null
adopted_pr: 2816
---

# Plan - Issue #2683

## Objective
This plan is retroactive: it was written on 2026-12-23, after PR #2816 was implemented, and it describes the diff of that pull request rather than a plan that preceded it.

`src/references/model-routing.md` said that no Claude Code spawn surface sets effort, and that a Workflow `agent()` call cannot set it. Both stopped being true: the `Agent` tool has an `effort` parameter and `agent()` has an `effort` option. The pull request takes option 1 of the issue: the agent frontmatter `effort` stays the one source, a campaign spawn passes neither, and the playbook says why. The "cannot pin effort" sentences go, and each instruction to pass or pin effort is qualified for Claude Code; the other harnesses keep theirs. It also names the host variable `CLAUDE_CODE_EFFORT_LEVEL`, which overrides both. No spawn changes behavior.

The issue asked for a decision between two options. A maintainer comment on the issue dated 2026-12-22 states that the question is outside the owner gate and returns it to the agents. The issue also mentions `CLAUDE_CODE_SUBAGENT_EFFORT`, which the new paragraph does not name.

## Touch-Paths
- `src/references/model-routing.md`
- `src/references/claude-code-native.md`
- `scripts/checks/agents.check.ts`
- `scripts/verify.model-routing-effort.test.ts`

Generated copies of the two references:
- `.agents/build/skills/blackhole/references/model-routing.md`
- `.claude/skills/blackhole/references/claude-code-native.md`
- `.claude/skills/blackhole/references/model-routing.md`
- `.cursor/skills/blackhole/references/model-routing.md`
- `codex-skills/blackhole/references/model-routing.md`
- `plugins/blackhole-agent-plugins/skills/blackhole/references/model-routing.md`
- `plugins/blackhole-claude/skills/blackhole/references/claude-code-native.md`
- `plugins/blackhole-claude/skills/blackhole/references/model-routing.md`
- `plugins/blackhole-minimal/references/model-routing.md`
- `plugins/blackhole-pi/skills/blackhole/references/model-routing.md`
- `plugins/blackhole/skills/blackhole/references/model-routing.md`
- `references/model-routing.md`
- `skills/blackhole/references/model-routing.md`

## Documentation Impact
`src/references/model-routing.md`, `src/references/claude-code-native.md` and their generated copies, all in the diff.

## Issue acceptance criteria
The issue lists no acceptance criteria; its fix direction is covered by steps 1 and 3 below.

## Task Steps
1. Rewrite the "Agent effort" paragraph of `src/references/model-routing.md`, remove the "cannot pin effort" sentences there and in `src/references/claude-code-native.md`, qualify the pass and pin instructions for Claude Code, and regenerate the copies. **AC**: the paragraph names both spawn surfaces and says a campaign spawn passes effort on neither.
2. Update the comment above the frontmatter policy in `scripts/checks/agents.check.ts`. **AC**: comment-only change.
3. Add a test in `scripts/verify.model-routing-effort.test.ts` that pins the rule and rejects the stale sentences in both references. **AC**: `bun test scripts/verify.model-routing-effort.test.ts` passes.

The pull request body reports that spec (11 passing) and `bun run verify` passing; the full suite and e2e are left to CI. Those runs were not repeated, and the cited Claude Code documentation was not re-read, while writing this plan.

## Quality Gate Results
Checked on 2026-12-23, after implementation.

- touch_paths_declared: PASS (path comparison: every path of the pull request diff matches an entry above, apart from this plan and its index row)
- schema_baseline: PASS (judged by hand: no database or API schema change)
- ac_mapping: PASS (`plan-quality-gate.ts`; it reads `## Task Breakdown`, which a quick plan does not have, so the check had nothing to test)
- critical_files_exist: PASS (`plan-quality-gate.ts`; no `## Critical Files` section, nothing to test)
- mitigation_concrete: PASS (`plan-quality-gate.ts`; no stop-conditions section, nothing to test)
- ADVISORY: plan exceeds max_domains
