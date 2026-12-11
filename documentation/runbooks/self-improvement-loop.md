---
type: runbook
summary: "Protocol, measurable signals, Pareto/dedup/label rules, and day-2 operations for blackhole's standalone autonomous self-improvement loop"
status: current
review_trigger: "on self-improve workflow or scripts/self-improve-loop.ts change"
created: 2026-12-11
last_updated: 2026-12-11
---

# Autonomous Self-Improvement Loop

Blackhole self-audits its own repository (`CorentinLumineau/blackhole`) completely independently,
with zero dependency on any consumer repository. The loop runs on a schedule (Mon–Sat `07:23 UTC`)
and via manual `workflow_dispatch` (with `dry_run` and `max_issues` inputs) in
`.github/workflows/self-improve.yml`, executing `bun run self-improve` (`scripts/self-improve-loop.ts`).

## Loop Protocol & Audit Collectors

Each run executes six native, deterministic collectors against the checkout:

1. **Build sync (`build-sync`)**: runs `bun run build` and `detectBuildOutputDrift` (`scripts/checks/build.check.ts`) to catch build failures or uncommitted harness drift across Cursor, Claude, Codex, and Gemini outputs.
2. **Protocol & parity verify (`verify`)**: runs `runVerifyChecks()` (`scripts/verify.ts`, with `VERIFY_SKIP_BUILD=1`), surfacing every failing check plus high-signal Kaizen advisories (`V-WATCH-01` ADR watch breaches, `V-CONTENTGATE-02` >= 98% LOC ceiling hotspots, `V-DOCHEALTH-03` documentation tree debt).
3. **Checkout doctor (`doctor`)**: runs `runDoctorChecks()` (`scripts/doctor.ts`), skipping expected `D-CONFIG-01` when `.blackhole/config.json` is absent in a fresh CI checkout and deduplicating `D-VERIFY-01`.
4. **Multi-harness artifact parity (`install-verify`)**: runs `checkCursorRow`, `checkClaudeRow`, and `checkCodexRow` (`scripts/install-verify.ts`).
5. **Documentation health (`doc-health`)**: runs `computeDocHealthSignal()` (`scripts/doc-health-signal.ts`) to track `doc_debt` and `lifecycle_debt`.
6. **Test coverage & reliability (`test-coverage` / `reliability`)**: scans `scripts/*.ts` for co-located `*.test.ts` pairing coverage (floor `80%`) and scans `scripts/**/*.test.ts` for disabled `.skip(` tests.

## Pareto Filtering, Deduplication & Labeling

- **Scoring**: Every finding uses blackhole's single Pareto SSOT (`Priority = Gain * (11 - Effort)`, `scripts/lib/pareto.ts`). Findings below `PARETO_FILING_FLOOR` (`30`) are skipped (`V-PARETO-03`). Remaining findings are ranked descending by priority and capped by `--max-issues` (default `5`).
- **Issue & PR deduplication**:
  - Open issues are matched by hidden HTML marker (`<!-- blackhole-self-improve:key=<key> -->`) or case-insensitive exact title. Existing open matches receive an in-place status update via `upsertStateComment` (no comment spam).
  - Open PRs are matched by marker, title, or explicit check ID (`V-*` / `D-*`). Findings already covered by an open PR are recorded as `skip-open-pr` instead of filing a duplicate issue.
  - Managed open issues whose finding key is no longer active are automatically commented on and closed (`completed`). Unmanaged issues are never closed.
- **Labels**: Newly created `[Kaizen]` issues follow `src/references/hunt/filing.md` and carry `blackhole/backlog`, `ready` (satisfying `pr-lint.yml`'s `READY_LABEL: ready` gate; disable with `--no-ready-label`), and `pareto:P*`.

## Reflection & Summary Output

Every run emits a Markdown report (written to `$GITHUB_STEP_SUMMARY` in CI) containing:
- **Measurable Health Signals** table (build sync, verify, doctor, install parity, doc health, test pairing & skipped tests, open issues/PRs checked).
- **Issue Reconciliation Actions** (`CREATE`, `UPDATE`, `SKIP-OPEN-PR`, `CAPPED`, `SKIPPED`, `CLOSE`).
- **Reflection & Next Priorities** (overall `HEALTHY` / `DEGRADED` / `FAILING` verdict, action breakdown, top 3 ranked priorities with `filing.md` bands, and next focus recommendation).

## Owner Kill Switch & Permissions

- Top-level workflow permissions are `permissions: {}`; the `self-audit` job requests only `contents: read`, `issues: write`, and `pull-requests: read`.
- Owner pause: set repository variable `SELF_IMPROVE_ENABLED` to `'false'`. While disabled, `disabled-notice` emits a `::warning` so skips are never silent. Delete the variable to re-enable.
- Local dry-run without GitHub credentials: `bun run self-improve --dry-run --offline`.
