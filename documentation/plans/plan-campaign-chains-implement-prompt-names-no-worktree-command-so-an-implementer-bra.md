---
type: plan
summary: "Add a worktree command and a no-branching-in-cwd rule to the campaign-chains implementer prompt (issue #2676)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2676"
created: 2026-12-21
last_updated: 2026-12-21
---

# Plan - Issue #2676

## Objective
`implementPrompt` in `workflows/campaign-chains.js` tells the implementer to work "in its own worktree" but names no command, so an implementer branched in the orchestrator checkout. Add a worktree clause to the prompt: create the worktree with `git -C <repoRoot> worktree add --no-track <scratchpad>/wt-<issue> -b <branch> origin/<target_branch>`, run every git command as `git -C <worktree>`, and never check out, switch or create a branch in the starting cwd, the repo root or the plugin root. A new test pins these clauses.

## Touch-Paths
- `workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`
- `.claude/workflows/campaign-chains.js` (synced copy of the workflow)
- `plugins/blackhole-claude/workflows/campaign-chains.js` (synced copy of the workflow)

## Documentation Impact
None — prompt text inside a workflow script; no doc describes the implementer worktree wording.

## Task Steps
1. In `workflows/campaign-chains.js`, extend `implementPrompt` with a comment line and three prompt strings placed before the existing "Keep the worktree on its named branch" sentence: the `git -C ${repoRoot} worktree add --no-track <scratchpad>/wt-${it.issue} -b <branch> origin/<target_branch>` command (referencing phase-implement.md), the "run every git command as `git -C <worktree>`" instruction, and the "Never check out, switch or create a branch in your starting cwd, the repo root (${repoRoot}) or the plugin root (${pluginRoot})" prohibition. **AC**: `workflows/campaign-chains.test.ts` new test passes.
2. In `workflows/campaign-chains.test.ts`, add one test in the dispatch describe block (after the existing implementer-prompt tests) that runs `mode: dispatch` with `issues: [{ issue: 15, route: {} }]`, takes the implementer prompt via `byRole(calls, "implementer")[0].prompt`, and asserts it contains the three expected substrings (`git -C /r worktree add --no-track <scratchpad>/wt-15 -b <branch> origin/<target_branch>`, `git -C <worktree>`, and the "Never check out, switch or create a branch ... repo root (/r) or the plugin root (/p)" clause). No new imports. **AC**: the test fails before step 1 and passes after (`bun test workflows/campaign-chains.test.ts`, run by CI).
3. Sync the edited workflow into `.claude/workflows/campaign-chains.js` and `plugins/blackhole-claude/workflows/campaign-chains.js` (same 4-line change). **AC**: `git diff origin/main --name-only` lists exactly these four files and the two copies are byte-identical to `workflows/campaign-chains.js`.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change)

