---
type: review
summary: "Review artifact for issue #3968 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-29
last_updated: 2026-12-29
issue: 3968
---

# Review: `claude/issue-3968` (4f4bfba)

**Verdict: LGTM** — 0 BLOCK, 2 WARN at merge-readiness.

Diff: PR #3980, branch `claude/issue-3968`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 2 BLOCK/WARN row(s) for issue #3968 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/build/claude-plugin-runtime.ts:63` | V-FIX-01 | **WARN** | The SessionStart hook runs peer-campaigns.ts with bun and no --cwd, so a bunfig.toml preload of the project directory is executed at session start. |
| 2 | `scripts/lib/plugin-drift.ts:88` | V-DRY-01 | **WARN** | The installed plugin is looked up in ~/.claude only (also scripts/lib/multi-harness-drift.ts:188 and scripts/lib/doctor/repo-checks.ts:173), so on a machine that sets CLAUDE_CONFIG_DIR the version warning and two doctor checks read another configuration directory or none. claudeConfigDir in scripts/lib/rate-limit-cache.ts already resolves it. |
