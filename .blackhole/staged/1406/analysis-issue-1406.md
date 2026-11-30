---
type: analysis
summary: "Evidence pass for issue 1406: where the mercure reviewed-against fact lives, which shipped surfaces can carry a drift warning, and what changed on main since the concept design"
status: current
review_trigger: "on issue-close #1406"
created: 2026-11-30
last_updated: 2026-11-30
---

# Issue #1406 analysis: mercure contract drift

Base commit 0eb9c6be (origin/main, v1.0.0). Evidence only; the decision is in the staged ADR.

## Conventions Catalog
- Version readers: `scripts/lib/plugin-drift.ts` (`readInstalledPluginRows`, `parseVersion`, `compareVersions`, `listCachedVersions`, `readPluginVersion`), hardcoded to `blackhole-marketplace`.
- Campaign-start advisory surface: `scripts/run-context.ts` prints `warn:` lines, writes `run-context.json`, exit code unchanged; `src/references/launch-gate.md` step 2 restates warn lines verbatim.
- Forge writes: `createForgeAdapter` in `scripts/lib/forge-adapter/index.ts` (`issueList`, `issueCreate`).
- Reviewed-against fact today: `documentation/audits/mercure-sync.md` frontmatter and `documentation/audits/mercure-vcode-snapshot.json`, neither shipped (`documentation/` and `scripts/checks/` are absent from the plugin bundle).

## Changes since the concept design (base 9ddde441)
- `plugin-drift.ts` and its `run-context.ts` use survive the hook-signal retirement (#1645); the design's reuse claim holds.
- ADR-066 is now taken on main (Gitea on gt); ADR-067, 070 and 072 are claimed by other plans, so the number is chosen at implement time.
- `scripts/lib/doc-contract.ts` (#1402) is still absent on main, so the contract half stays deferred.

## Not verified
- Cursor local plugin layout beyond `scripts/cloud-agent-plugins.sh`; the implementer reads a real `~/.cursor/plugins/local/mercure` manifest if present, else treats it as absent.
