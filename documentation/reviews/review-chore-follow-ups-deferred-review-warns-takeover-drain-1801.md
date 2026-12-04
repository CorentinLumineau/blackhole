---
type: review
summary: "Verification disposition for deferred takeover-drain WARNs (issue #1801)"
status: current
review_trigger: "on file change"
created: 2026-12-04
last_updated: 2026-12-04
issue: 1801
---

# Follow-ups: deferred review WARNs (#1801)

Verification on `origin/main` at implement time. Evidence commands: `rg CLOSED scripts/campaign-status.ts` (no matches); `rg dispatchErrors scripts/validate-worker-json.ts` (shared helper at ~208); `rg dispatch_refused src/references/orchestrator-dispatch.md` (§ branch at ~150); `rg lifecycle_debt src/references/doc-governance.md` (sixth-field paragraph ~213–217); `bun run verify` (114/114).

## Per-finding disposition

| ID | V-code | Disposition | Evidence / rationale |
|----|--------|-------------|----------------------|
| F-01004 | V-YAGNI-01 | **wontfix** | CLOSED filter already removed on main (#1851). Forge → queue → ledger cascade is intentional when `readOpenIssues` is unavailable (`documentation/investigations/lifecycle-task-and-debt.md`); not queue-only by design. |
| F-01005 | V-SCOPE-02 | **fixed** (partial) | `doc_lifecycle` tests in `scripts/campaign-status.test.ts` ~1282+ and `run-state.test.ts` ~204+ provide coverage; separate `doc-lifecycle.test.ts` not warranted. **Fixed:** status-page coverage row for `docs_governance.enabled` now lists `Docs lifecycle` alongside `Doc carry` in `src/references/config-template.md`. |
| F-01006 | V-API-01 | **obsolete** | Counting semantics documented in `src/references/doc-governance.md` § Doc-Tree Health Signal (issue #1851); `scripts/lib/doc-lifecycle-sweep.ts` unchanged and matches doc. |
| F-01009 | V-INT-01 | **obsolete** | `src/references/findings-ledger.md:50` already pins `--cwd "${BLACKHOLE_PLUGIN_ROOT:-vendor/blackhole}"` (issue #1850). |
| F-01010 | V-DRY-02 | **obsolete** | Shared `dispatchErrors()` (~207–216) used by `runCli` and `runRecoverTranscript`; no duplicated guard. |
| F-01011 | V-SCOPE-02 | **wontfix** | `route-artifacts.ts` edits were required for the dispatch BLOCK fix (F-00990); historical plan touch-path miss, no further action. |
| F-01012 | V-PARETO-02 | **obsolete** | `dispatch_refused` branch documented at `src/references/orchestrator-dispatch.md` ~150–161 (issue #1850). |