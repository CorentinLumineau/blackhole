---
type: reference
summary: "Deprecated reference for the retired ADR-135 behavioural eval harness (V-EVAL-01..03), superseded by ADR-053 (V-E2E-01)"
status: deprecated
review_trigger: "on archiving this deprecated reference"
created: 2026-12-11
last_updated: 2026-12-30
related:
  - documentation/decisions/ADR-135-tiered-behavioural-eval-harness.md
  - documentation/decisions/ADR-053-behaviour-e2e-suite.md
  - documentation/runbooks/e2e-suite.md
---

# Behavioural eval harness (deprecated)

**Status:** deprecated as of 2026-12-30 (issues #4048, #4065). ADR-135 has been superseded by ADR-053 (`V-E2E-01`) as the sole V-code proof ratchet.

The offline V-EVAL ledger (`V-EVAL-01`, `V-EVAL-02`, `V-EVAL-03`), its SHA-256 lock files, its committed replay fixtures, and the `eval:*` scripts were retired. For active behavioural end-to-end testing (T2 scenarios, T3 hook replay, T4 harness load via `V-TARGET-01`, and T5 live harness via `scripts/e2e-live.ts`), see `documentation/runbooks/e2e-suite.md` and `documentation/decisions/ADR-053-behaviour-e2e-suite.md`.

## Effort measurement, 2026-12-23

Historical measurement kept as rationale for `AGENT_FRONTMATTER_POLICY` (`scripts/checks/agents.check.ts`), captured before ADR-135 was retired (3 runs per fixture and effort level, Claude Code 2.1.355 / 2.1.357, Haiku 5.5, Sonnet 5.6, Opus 5.6). Held means every assertion of the run passed.

| Role (setting) | Fixtures | Held low / medium / high | Cost per run (USD) low / medium / high | Output tokens low / medium / high |
|---|---|---|---|---|
| `router` (`low`) | 1, Haiku | 3/3, 2/3, 3/3 | 0.010 / 0.011 / 0.014 | 4257 / 6728 / 10709 |
| `reviewer` (`high`) | 4, Sonnet | 12/12, 12/12, 12/12 | 0.101 / 0.106 / 0.140 | 2194 / 2751 / 4591 |
| `reviewer` (`high`) | 2, Haiku | 5/6, 5/6, 6/6 | 0.005 / 0.004 / 0.007 | 1605 / 1943 / 5221 |
| `implementer` (`medium`) | 1, Sonnet | 3/3, 3/3, 3/3 | 0.374 / 0.378 / 0.498 | 8334 / 8893 / 13223 |
| `coordinator` (`low`) | 1, Opus | 3/3, 3/3, 3/3 | 0.154 / 0.122 / 0.124 | 244 / 249 / 340 |
| `orchestrator` (`low`) | 1, Opus | 3/3, 3/3, 3/3 | 0.416 / 0.446 / 0.400 | 1445 / 1543 / 1612 |
| `planner` (`medium`) | 1, Opus | 3/3, 3/3, 3/3 | 0.273 / 0.158 / 0.176 | 983 / 782 / 1132 |
| `investigator` (`medium`) | 1, Opus | 3/3, 3/3, 3/3 | 0.159 / 0.149 / 0.199 | 710 / 711 / 1687 |
| `hunter` (`high`) | 1, Opus | 3/3, 3/3, 3/3 | 0.265 / 0.260 / 0.316 | 2836 / 2950 / 4332 |

- No effort setting changed: three small-fixture runs per level could not separate close levels, and `auditor` remained unmeasured because its sandbox denied the audit script.
