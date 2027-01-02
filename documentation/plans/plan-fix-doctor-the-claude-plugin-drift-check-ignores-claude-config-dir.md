---
type: plan
summary: "Read the Claude plugin install from CLAUDE_CONFIG_DIR when it is set, so the doctor and the version warnings stop reporting another profile"
status: archived
outcome: implemented
review_trigger: "on issue-close #4151"
created: 2027-01-02
last_updated: 2027-01-02
issue: "#4151"
track: quick
task_type: bugfix
---

# Plan - Issue #4151

## Objective
With `CLAUDE_CONFIG_DIR` set, every reader of the Claude plugin install reads `$CLAUDE_CONFIG_DIR/plugins`. Without it, or when it is empty, they read `~/.claude/plugins`.

Root cause: `readClaudeInstalledVersions` (`scripts/lib/multi-harness-drift.ts`) and `pluginVersionCandidates` (`scripts/lib/plugin-drift.ts`) both joined `homeDir` with `.claude/plugins`. The doctor then compared the vendored copy with another profile and printed a false `D-DRIFT-CLAUDE`.

## Touch-Paths
- `scripts/lib/multi-harness-drift.ts`, `scripts/lib/plugin-drift.ts`, `scripts/lib/mercure-drift.ts`
- `scripts/lib/doctor/harness-checks.ts`, `scripts/doctor.ts`
- `scripts/run-context.ts`, `scripts/plugin-update-signal.ts`, `scripts/lib/campaign-status/launch-cli.ts`
- The specs next to these files
- `documentation/milestones/_active/catchup-mode/milestone-1.md`
- The mirrors `bun run build` writes

## Documentation Impact
One doc line states the old path: assumptions A2 and A3 in the catchup-mode milestone. No `src/` playbook describes which directory these checks read.

## Design
The source types take an optional `claudeConfigDir`. One helper, `claudePluginsDir`, turns it into the plugins directory and falls back to `<homeDir>/.claude`. The readers never read the environment. Each entry point passes the directory it resolved. A caller that was given a test home passes none.

## Task Breakdown
1. Red first: one spec for each reader and one for each entry point (doctor check, run context, plugin update signal, launch summary), plus one that runs the doctor CLI.
   **AC**: each new spec fails before the change.
2. Add `claudePluginsDir` and the optional field; pass the directory from the callers.
   **AC**: the new specs pass with `CLAUDE_CONFIG_DIR` set and unset on the host.
3. Keep specs away from the host profile: one spec ran the plugin update signal against the real home and now passes a temporary one; one spec that spawns the CLI with a temporary home now also clears the variable.
   **AC**: `bun run typecheck` and the touched specs pass.
4. `bun run build` and commit the mirrors.
