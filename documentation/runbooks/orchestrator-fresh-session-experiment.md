---
type: runbook
summary: "Opt-in orchestrator fresh-session experiment — checkpoint handoff every 100–150 turns and compare tokens per merged PR"
status: current
review_trigger: "on file change"
created: 2026-12-04
last_updated: 2026-12-04
issue: 1916
---

# Orchestrator fresh-session experiment

Issue: [blackhole#1916](https://github.com/CorentinLumineau/blackhole/issues/1916). Baseline
numbers: `documentation/audits/work-environment-audit.md`.

This is **opt-in**. Unset `experiment.fresh_session_every_turns` keeps the current long-session
orchestrator behavior.

## Arm the experiment

In `.blackhole/config.json`:

```json
{
  "experiment": {
    "fresh_session_every_turns": 125
  }
}
```

Valid integers: **100–150** inclusive (`readFreshSessionEveryTurns` in `scripts/lib/fresh-session-experiment.ts`).

## Protocol

1. **Turn start** (first turn after coordinator spawned a fresh orchestrator session):

   ```bash
   bun run scripts/fresh-session-experiment.ts --session-resumed --orchestrator-turn-id <n>
   ```

2. **Turn end** (after `checkpoint-protocol.md` write order, `## In-flight workers` empty):

   ```bash
   bun run scripts/fresh-session-experiment.ts --turn-end --orchestrator-turn-id <n>
   ```

   - Exit **0** — continue normally.
   - Exit **10** — **handoff required**: add a checkpoint `## Notes` line
     `fresh-session handoff: epoch …` and end the orchestrator turn; coordinator starts a **new**
     orchestrator session that resumes from `.blackhole/` (same path as compaction recovery).

3. **State file**: `.blackhole/experiment-fresh-session.json` records session epochs and
   segment boundaries.

## Measurement and comparison table

Refresh the markdown table (baseline audit rows plus experiment measurements when present):

```bash
bun run scripts/fresh-session-experiment.ts --comparison-table
```

Optional worker quality proxy (not orchestrator tokens):

```bash
bun run scripts/worker-context-report.ts --transcripts <dir> --record
```

Write the table into a doc or PR body:

```bash
bun run scripts/fresh-session-experiment.ts --write-comparison-table documentation/audits/fresh-session-experiment-results.md
```

| Column | Baseline source | Experiment source |
| --- | --- | --- |
| Tokens per merged PR | Audit estimate + future usage export | Owner-scheduled usage pass + segments |
| Cache-read share | Audit (`~0.995` long sessions) | Usage export after experiment slice |
| Median session turns | Audit (`~590` across two samples) | `experiment-fresh-session.json` segments |
| Quality signals | Review/fix-round proxies | `worker-context.json`, review iterations |

## Adoption gate

Populate the comparison table on a comparable campaign window, review quality signals (review
rounds, merge defects, coordinator interrupts), then the **owner** chooses whether to adopt the
default. Until then, leave `experiment.fresh_session_every_turns` unset in production campaigns.