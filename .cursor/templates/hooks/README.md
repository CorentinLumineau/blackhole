# Cursor hooks — blackhole campaign

No blocking `PreToolUse` hook ships in any harness build (ADR-065, `documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md`): the fragments below only validate worker JSON and write the resume signal after a subagent stops.

Install fragments from this directory into your project's `.cursor/hooks.json`.

## Order (required)

1. **Validate** — [`subagent-stop-validate.json`](subagent-stop-validate.json) (`failClosed: true`)
2. **Resume** — [`subagent-stop-resume.json`](subagent-stop-resume.json) (`failClosed: false`)

Validate must appear **first** in the `subagentStop` array so worker JSON is validated before `resume-request.json` is written.

## Example merged `hooks.json`

```json
{
  "version": 1,
  "hooks": {
    "subagentStop": [
      {
        "command": "bun run \"${BLACKHOLE_PLUGIN_ROOT:-.cursor}\"/scripts/validate-worker-json.ts --hook",
        "matcher": "planner|implementer|reviewer|router|investigator|hunter|auditor",
        "failClosed": true
      },
      {
        "command": "bun run \"${BLACKHOLE_PLUGIN_ROOT:-.cursor}\"/scripts/campaign-resume-signal.ts --hook",
        "matcher": "orchestrator|router|planner|implementer|reviewer|investigator|hunter|auditor",
        "failClosed": false,
        "loop_limit": 4
      }
    ]
  }
}
```

No hooks available? Run the same scripts by hand: see § Without hooks or subagent events in [`src/references/hook-schemas.md`](../../skills/blackhole/references/hook-schemas.md).

See [`src/references/hook-schemas.md`](../../skills/blackhole/references/hook-schemas.md) for resume contract, gates, and manual test runbook.

Policy helpers for a future PreToolUse restoration (`templates/hooks/pretooluse/utils/campaign-scope.js`, `orchestrator-linked-worktree-grants.js`, issue #1640) are tested by `bun test scripts/orchestrator-linked-worktree-grants.test.ts`. They do not register hooks while ADR-065 holds.
