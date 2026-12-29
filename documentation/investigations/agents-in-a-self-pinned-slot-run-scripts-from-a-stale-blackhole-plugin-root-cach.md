---
type: analysis
summary: "Agents in a self-pinned slot run scripts from a stale BLACKHOLE_PLUGIN_ROOT cache (issue-text.ts: Module not found)"
status: current
created: 2026-12-28
last_updated: 2026-12-29
review_trigger: "on file change"
issue: 3968
confidence: 80
computed_at_revision: 1
---

# Investigation - Issue #3968

## Symptoms
- In an unattended run on this repository, `BLACKHOLE_PLUGIN_ROOT` was the installed plugin 1.20.0. That version has no `scripts/issue-text.ts`.
- `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" scripts/issue-text.ts` failed with `Module not found "scripts/issue-text.ts"`. The message names no root. Reproduced against 1.23.2, exit 1.
- The other calls of that form ran the older script and said nothing.

## Hypotheses

| Hypothesis | Verdict | Evidence |
|---|---|---|
| The run was pinned and the pin was ignored | Refuted as written | The repository has no record of a pin. A pin is a `BLACKHOLE_PLUGIN_ROOT` set before Claude Code starts |
| A pin set before the start loses against an earlier export | Confirmed | Each Bash call runs the session's env file first. The SessionStart hook writes nothing when the variable is set, so an export of an earlier start of the same session stays and wins. One session here had two exports in that file, 1.23.2 and 1.24.0 |
| A sub-agent gets another root than the main session | Refuted | Seen on Claude Code 2.1.358: a sub-agent's Bash has the value of the env file. The Claude Code documentation does not state it |
| A version warning should have reached the agent | Confirmed as a gap, not used | `pluginVersionWarning` compares version numbers and is printed by two commands of the main session only |

## Root Cause
Two causes:
1. `SESSION_START_EXPORT_COMMAND` in `scripts/lib/build/claude-plugin-runtime.ts` writes an export only when no root is set. A pin is therefore never written, and an older export in the env file overrides it.
2. The compiled `.claude` playbooks run 30 calls as `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" scripts/x.ts`. Bun prints the path as it was written, so the error cannot name the root.

## Resolution
Option A of the design note: always export the root the start was given, and write the root into the script path of those 30 calls. Not known: how the run on the Mac mini was started, and why its root was 1.20.0.
