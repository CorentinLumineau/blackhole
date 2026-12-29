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

# Analysis - Issue #3968

## Conventions Catalog

| Pattern | Source | Use |
|---|---|---|
| The root expression with its failure text is one constant, `PLUGIN_ROOT_SHELL_EXPR` | `scripts/lib/build/claude-plugin-runtime.ts` | The plugin bundle and its checks; the rewrite of the `.claude` tree uses the same constant |
| A build step rewrites every markdown file under a directory with the files of `rewritableFiles` | `scripts/lib/build/plugin-runtime.ts` | Three bundles; the walk is now `rewriteDir`, which both rewrites use |
| A call that runs in the plugin root has `--cwd "$BLACKHOLE_PLUGIN_ROOT"` | `scripts/lib/script-invocations.ts` (`CWD_CLAUSE`) | 30 calls in 16 files of `.claude`; about 371 other calls are bare and run the working directory's script |
| The doctor counts the scripts that the playbooks run with the same patterns the build uses | `scripts/lib/doctor/harness-checks.ts` (`D-SCRIPTS-01`) | The new form needs its own pattern there, because `INVOCATION_RE` also drives the rewrite |

## Architecture Coherence
- The change stays in the build step that owns the `.claude` tree. The sources and the trees for Cursor, Antigravity and skills.sh do not change.
- It adds no state and no new way to find a root.
- `.claude/rules` counts against the size budget of `claude-dist.check.ts`; one sentence is added there.

## Drift of an installed plugin, for scale
- Version 1.24.0 lacks none of the 121 scripts that the playbooks run, but 110 of them differ from the checkout once their imports are followed. Version 1.20.0 lacks 9, version 1.18.0 lacks 14.
- The version numbers of 1.24.0 and the checkout are equal, so a comparison of versions cannot see this.
