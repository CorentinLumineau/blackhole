---
type: plan
summary: "Post-merge lifecycle_debt ledger step per campaign.repos[] root (slice 3 of #1698)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1731"
created: 2026-12-03
last_updated: 2026-12-03
related: [documentation/decisions/ADR-075-doc-status-lifecycle-owned-by-blackhole.md]
---

# Plan - Issue #1731

## Objective
Add a prose-only post-merge step that records one deferred ledger row per `campaign.repos[]` root when that root's `doc-health.json` `lifecycle_debt > 0`, so an implementer opens one docs PR split by folder band. Slice 3 of #1698. Blocked by #1730 (apply mode, still open at plan time): the step only files the work; no script behavior changes here, so it can land as prose, but the filed issue's implementer needs #1730 merged to apply.

## Touch-Paths
- `src/references/phase-loop.md`
- `src/references/blackhole-state.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

No owner-gated paths (no `contributor-contract.json` in the repo).

## Documentation Impact
`src/references/blackhole-state.md` Doc-Health Signal (named `lifecycle_debt` as an actionable, ledger-recording signal). No ADR, `ARCHITECTURE.md` or `documentation/INDEX.md` change.

## Task Steps
1. In `src/references/phase-loop.md` § Ledger cleanup on merge, add a bullet directly after the `staged-promotion-sweep` bullet. It must say: gated on `docs_governance.enabled` resolving `true`; for each `campaign.repos[]` root (the single repo when no `repos[]`), read that root's `.blackhole/doc-health.json` `lifecycle_debt` (refreshed per `blackhole-state.md` § Doc-Health Signal); when `> 0`, write one findings-ledger row (`V-DOCHEALTH-03`) and defer it to a forge issue per never-drop, using the filing form of the Docs-lifecycle archival sweep bullet (`scripts/forge-scope.ts create-args`, `scripts/pareto-file.ts line|label` hoisted `x=$(...) || exit 1`); dedup: if an open issue titled `docs-lifecycle: lifecycle debt` already exists for that root, update its body instead of opening a second; the issue body asks the implementer for one docs PR split by folder band (not one PR per doc). Runs once per root per campaign: skip a root already holding a ledger row for this step (`deferred_to_issue` set or issue open).
2. In `src/references/blackhole-state.md` § Doc-Health Signal, add one sentence naming `lifecycle_debt`: it is advisory visibility only except that, post-merge, `phase-loop.md` § Ledger cleanup on merge records one deferred ledger row per root when it is `> 0`. Correct the sentence "`doc_debt: "yes"` is visibility only" scope so it does not contradict (it concerns `doc_debt` only).
3. Invoke every script by its source path (`bun run scripts/<file>.ts`), never a package alias (`V-INVOKE-01`).
4. Run `bun run build` to regenerate the dist trees (generation, not testing). No local tests; push and read CI on the pushed head.

## Acceptance Criteria
- **AC1**: `grep -n 'lifecycle_debt' src/references/phase-loop.md` matches a bullet located within the lines following the `staged-promotion-sweep.ts` bullet in § Ledger cleanup on merge.
- **AC2**: that bullet names `campaign.repos[]`, `lifecycle_debt > 0`, one ledger row per root, `deferred_to_issue` / never-drop, and "split by folder band".
- **AC3**: that bullet states once-per-root-per-campaign dedup (ledger row / open issue check).
- **AC4**: `src/references/blackhole-state.md` Doc-Health Signal section contains `lifecycle_debt` and does not claim "no ledger append" for it.
- **AC5**: CI check `playbook-invocation.check.ts` (`V-INVOKE-01`) passes on the pushed head; no `bun run <alias>` form added.
- **AC6**: generated dist trees are in sync (CI build-drift check green); CI content-gate checks (`V-CONTENTGATE-01`) stay green for `phase-loop.md`.

## Codebase Conventions
- Prose steps that run scripts use `bun run scripts/<file>.ts` source paths (`V-INVOKE-01`); `$(...)` substitutions are hoisted `name=$(...) || exit 1` assignments (#1490).
- Filing follows the Docs-lifecycle archival sweep bullet in `phase-loop.md` (Continuous Discovery): `forge-scope.ts create-args`, `pareto-file.ts line/label`; score gain=4 effort=2 priority=36 per the issue.
- Never-drop: ledger row first, then forge issue, then `deferred_to_issue` (`blackhole-protocol.md`). Orchestrator is the sole ledger writer (`blackhole-state.md` § Single-writer invariant).
- Edit `src/` only; never hand-edit generated trees.
- Companion-file lookup, V-code severity: `V-DOCHEALTH-03` is WARN (advisory).

## Out of Scope
Any script behavior change (including `doc-lifecycle-sweep.ts`, `doc-health-signal.ts`).
