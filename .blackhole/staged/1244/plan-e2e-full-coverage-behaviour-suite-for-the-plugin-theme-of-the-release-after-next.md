---
type: plan
summary: "Re-baselined plan for #1244's behaviour e2e suite (ADR-053): slices S0-S8 on 9ddde441, T3 re-scoped after ADR-065, release gate reconciled with ADR-063's zero-token cuts"
status: current
review_trigger: "on issue-close #1244"
created: 2026-11-29
last_updated: 2026-11-29
issue: 1244
---

# Plan - Issue #1244

## Objective

Deliver the plugin behaviour e2e suite as the theme of the testing release: tiers T2 (scripted
scenarios over a PATH-shimmed fake forge with goldens), T3 (deterministic-guard replay and fuzz),
T4 (four-tree load check), T5 (live `claude plugin eval` cases plus one sandboxed `claude -p`
mini-campaign), a units x tiers coverage matrix enforced by a blocking verify check, and release-gate
wiring. Owner rulings (comment 2026-11-17, binding): full coverage; scripted suite and live smoke both
gate releases; the suite is NOT in the release before it (that release, v0.29.0, shipped).

The design is already accepted and on `main`: `documentation/decisions/ADR-053-behaviour-e2e-suite.md`,
`documentation/investigations/research-plugin-e2e-testing.md`, and
`documentation/plans/plugin-e2e-behaviour-suite.md` (S1-S8, planned at `2c590fc6`). This plan does not
redesign: it re-baselines S1-S8 on `9ddde441`, records what drifted, and splits the epic into
child issues.

Pareto: Gain 9, Effort 7, Priority 36 (>= 30). The issue body's own estimate (gain 5, effort 9,
priority 10) predates the owner's full-coverage ruling and is superseded by it.

## Drift since ADR-053 / the old plan (verified at 9ddde441)

| Finding | Evidence | Consequence |
|---|---|---|
| ADR-065 (2026-11-26) deleted every blocking PreToolUse guard | `templates/hooks/pretooluse/` now holds only `patterns/file-patterns.json` (data for the staging gate); `validate-bash-command.js`, `validate-file-changes.js` and `.blackhole/hook-events/` do not exist | S3 loses its Pareto-#1 target (deny/allow replay of 45 hook ids, mined hook-event corpus). Re-scope to the deterministic guards that remain (below) |
| ADR-063 (zero-token automatic release pipeline) governs releases | cuts run from `workflow_run`, no model tokens | A live-tier attestation gate on every cadence cut conflicts with "zero tokens"; S8 needs an owner ruling (marker below) |
| v0.29.0 shipped; repo is at v0.39.0 | `git tag`, `package.json` | The "hold S8 until the upcoming release is tagged" stop condition is satisfied and removed |
| Everything else in the old plan | `forge-adapter/{cli,tea-cli,glab-cli}.ts`, `queue.ts` (`QUEUE_STATUSES`/`QUEUE_PHASES`, no edge table yet), `forge-fake.ts`, `COMMITTED_TARGET_TREES` (`scripts/lib/build/paths.ts:62`), `release.ts`, `verify.yml`, `release.yml` all exist | Unchanged |

## Touch-Paths

Union across slices (each child issue names its own subset; one issue = one slice = one PR):

- `e2e/**` (new: `bin/{gh,tea,glab}`, `scenarios/**`, `forge-recordings/**`, `behaviours.md`,
  `coverage-baseline.json`, `hook-corpus/**`, `evals/**`, `live/sandbox/**`, `attestation.json`)
- `scripts/e2e.ts`, `scripts/e2e-inventory.ts`, `scripts/e2e-guard-replay.ts`, `scripts/e2e-live.ts`
  (new, each with a co-located `*.test.ts` per `new-file-test-pairing`)
- `scripts/lib/e2e/**` (new)
- `scripts/checks/e2e-coverage.check.ts`, `scripts/checks/e2e-golden-hygiene.check.ts` (new)
- `scripts/lib/campaign-status/queue.ts` (additive `QUEUE_TRANSITIONS` export only)
- `scripts/verify.ts`, `scripts/verify.cursor-harness.test.ts`, `scripts/release.ts`, `scripts/release.test.ts`
- `src/references/blackhole-vcodes.md` (new `V-E2E-01` row; BLOCK, per the table's Severity column), plus all generated dist trees per `scripts/lib/build/targets.ts`
- `package.json` (scripts, `fast-check` dev dependency), `bun.lock`
- `.github/workflows/verify.yml`, `.github/workflows/release.yml`
- `documentation/runbooks/e2e-suite.md` (new), `documentation/decisions/ADR-053-behaviour-e2e-suite.md` (Amendment 1, owner gate), `documentation/plans/plugin-e2e-behaviour-suite.md` (set `status: superseded` by this plan), `ARCHITECTURE.md` (section 8)

Owner-gated: blackhole has no `contributor-contract.json`. The gates that apply are the ADR-053
amendment (accepted ADRs change only with owner approval, design track), `.github/workflows/**`
(release path, ADR-063), and S8's release-gate semantics (marker below). Never touch
`scripts/lib/forge-adapter/**` (S1 AC asserts an empty diff there).

## Documentation Impact

- ADR-053 gets Amendment 1 (T3 re-scope after ADR-065; S8 gate shape after ADR-063). Edit in place; its
  `documentation/decisions/INDEX.md` row is regenerated/updated, not added.
- New `documentation/runbooks/e2e-suite.md` (search-before-write: no runbook covers e2e; `documentation/runbooks/` holds `cloud-agent-plugins.md`, `release-cadence.md`, `shadcn-skill.md`).
- `ARCHITECTURE.md` section 8 gains the tiers. `documentation/plans/plugin-e2e-behaviour-suite.md` is marked superseded; the staged plan for this issue is its re-baselined successor (no second live plan).
- `documentation/investigations/research-plugin-e2e-testing.md`: no change (still accurate for T0-T5 shape).

## Critical Files

- `scripts/lib/forge-adapter/cli.ts`
- `scripts/lib/forge-adapter/tea-cli.ts`
- `scripts/lib/forge-adapter/glab-cli.ts`
- `scripts/lib/campaign-status/queue.ts`
- `scripts/release.ts`
- `.github/workflows/release.yml`
- `scripts/validate-worker-json.ts`
- `scripts/lib/build/paths.ts`

## Codebase Conventions

Bun + TypeScript, co-located `*.test.ts` (new files must pair a test, `scripts/new-file-test-pairing.ts`);
CLI flags via `scripts/lib/argv-flags.ts`; JSON reads via `readJsonFile`; checks are
`scripts/checks/*.check.ts` auto-discovered by `scripts/verify.ts` with a `verify.<name>.test.ts`;
ratchet baselines follow `coverage-regression.check.ts`; numeric facts live in
`scripts/lib/build/facts.ts` (never freeze a count as a literal pair, re-derive at implement time);
prose is edited in `src/` then `bun run build` (twice, second run no diff); the build-tree list is
`COMMITTED_TARGET_TREES` (`scripts/lib/build/paths.ts:62`), never hand-enumerated; worker-return
fixtures in `fixtures/worker-json/` are reused as scripted returns; forge calls spawn bare
`gh`/`tea`/`glab` (`scripts/lib/forge-adapter/cli.ts:15`, `tea-cli.ts:8`, `glab-cli.ts:8`), which a PATH
prefix intercepts. Data-structure citation rule: slices that assert on a map's keys vs values cite the
production consumer `file:line`.

## Database/API Schema Changes

New file schemas, each defined in its slice and validated by its own test: `scenario.json`, `forge.json`,
`forge-writes.jsonl`, `coverage-matrix.json`, `e2e/coverage-baseline.json`, guard-replay record,
`e2e/attestation.json`. One new exported constant `QUEUE_TRANSITIONS` (additive). One new V-code row
`V-E2E-01`. No change to `queue.json`, ledger or config schemas.

## Dependency Blast-Radius

| Consumer | Classification | Verification |
|---|---|---|
| `scripts/lib/forge-adapter/{cli,tea-cli,glab-cli}.ts` (bare-name spawn) | TRANSPARENT | reasoned: PATH-intercepted; S1 AC asserts no edit |
| `scripts/lib/campaign-status/queue.ts` importers (`state-write-guard`, `campaign-status`) | TRANSPARENT | reasoned: additive export only |
| `scripts/release.ts` callers (`release.yml`, `bun run release`) | BREAKING (intended, S8 only) | reasoned: S8 adds refusals, one test each, behind the owner ruling |
| `scripts/verify.ts` registry and `blackhole-vcodes.md` row count | BREAKING (intended) | reasoned: S2 re-derives the live row count at implement time |
| `.github/workflows/verify.yml` | DEPRECATION | reasoned: adds `bun run e2e` and load-check steps |

## Execution Strategy & Stop Conditions

Order (dependencies only, no concurrency cap, per owner ruling): S0 -> S1 -> S2 -> {S3, S4, S5, S6 in
parallel} -> S7 -> S8. S0 (the ADR-053 amendment) may run in parallel with S1 because S1 touches nothing the
amendment changes; S3 and S8 wait on S0.

- If an S1 change edits a file under `scripts/lib/forge-adapter/`, then abort the slice.
- If the `--bare --plugin-dir` spike shows the plugin's hooks do not run, then stop S7 and return to the owner before writing evals.
- If the `insteadOf` rewrite makes ADR-027 forge detection read a non-github host, then halt S7 and set an explicit `forge` value in the sandbox config.
- If an eval case cannot reach its threshold in three calibration runs, then stop and report it to the owner instead of lowering the threshold.
- If a mined corpus record still contains a secret or `/Users/` path after redaction, then abort the slice's commit and fix the redactor first.
- If the owner has not ruled on the S8 marker, then do not merge S8 (S1-S7 proceed).

## Task Breakdown

- [ ] **S0 - ADR-053 Amendment 1 (owner gate).** Touch: `documentation/decisions/ADR-053-behaviour-e2e-suite.md`, `documentation/decisions/INDEX.md`, `documentation/plans/plugin-e2e-behaviour-suite.md`. Re-scope T3 to the guards that survive ADR-065 and state the S8 gate shape against ADR-063. — **AC**: ADR-053 has an `## Amendment 1` section citing ADR-065 and ADR-063 by number; `bun run verify` passes (adr-shape, adr-status, INDEX row in sync); `grep -n "validate-bash-command" documentation/decisions/ADR-053-behaviour-e2e-suite.md` hits only inside the amendment's "superseded" note (scope: that file, no other exemption).
- [ ] **S1 - Fake forge shim and scenario runner (T2 core).** Touch: `e2e/bin/{gh,tea,glab}`, `scripts/lib/e2e/{fake-forge,runner,normalize}.ts`, `scripts/e2e.ts`, `package.json`, `e2e/scenarios/ingest-new-issue/**`, `e2e/forge-recordings/**`, tests. — **AC**: `bun run e2e` exits 0 on `ingest-new-issue`; an unscripted argv exits 97 and fails the scenario naming the argv; a contract test fails when one recorded real-CLI response is edited; `git diff --name-only origin/main -- scripts/lib/forge-adapter/` is empty.
- [ ] **S2 - Inventory, coverage matrix, V-E2E-01.** Touch: `scripts/e2e-inventory.ts`, `scripts/lib/e2e/coverage.ts`, `scripts/checks/e2e-coverage.check.ts`, `e2e/behaviours.md`, `e2e/coverage-baseline.json`, `scripts/lib/campaign-status/queue.ts` (`QUEUE_TRANSITIONS` only), `scripts/verify.ts`, `src/references/blackhole-vcodes.md` + dist trees. — **AC**: the report prints one line per unit-kind x tier row with covered/total and no overall percentage; the check fails on each red fixture (unmapped script, dangling tag, tag on a scenario not an assertion, `#trigger` without `#near-miss`, untaken legal queue edge, grown baseline) and passes on the committed baseline; `--prove-falsifiable` flags a fixture assertion that cannot fail; `bun run build` twice leaves no diff on the second run.
- [ ] **S3 - Guard replay and fuzz (T3), re-scoped.** Touch: `scripts/e2e-guard-replay.ts`, `scripts/lib/e2e/{corpus-mine,guard-fuzz}.ts`, `e2e/hook-corpus/**`, `package.json` (`fast-check`), `bun.lock`. Targets are the deterministic guards that remain after ADR-065: `validate-worker-json.ts --hook` (SubagentStop validate/resume, exit codes 0/1/2), the staging-gate matcher over `templates/hooks/pretooluse/patterns/file-patterns.json` (match -> exclude-and-report), `lib/state-write-guard.ts`, `scripts/merge-base-guard.ts`, `scripts/lib/merge-gate/*`. Replay recorded inputs at base and head; fast-check over path spellings, quoting and worker-return mutations. — **AC**: every `sensitiveFiles` pattern id has a match case and a near-miss case; replay fails when a fixture guard change flips one record's verdict and passes when the PR body lists it as `Hook-verdict: <id> <old>-><new> - <reason>`; fuzz finds an allow-flip on a seeded regression fixture of the state-write guard; `grep -rEn 'ghp_|AKIA|/Users/|/home/' e2e/hook-corpus` returns nothing (scope `e2e/hook-corpus`, no exemptions).
- [ ] **S4 - Campaign scenarios (T2, Pareto 2-6).** Touch: `e2e/scenarios/*/**`. Scenarios: stacked-chain-squash-parent, status-page-gitea, status-page-github, worker-return-per-role (every role x status from `worker-schemas.md`), forge-sync-large-output (> 1 MiB, #1240), red-ci-trunk-red, review-changes-loop, sleep-park-resume, design-aggregate-verdict, carry-staged-artifacts, plus a fast-check model-based queue sequence. — **AC**: each named past regression's input fails on its pre-fix commit and passes on HEAD, recorded in the PR body as `executed: <cmd> -> FAIL/PASS`; every edge in `QUEUE_TRANSITIONS` is taken by at least one scenario (edge log asserted by S2's check).
- [ ] **S5 - Golden workflow and hygiene.** Touch: `scripts/lib/e2e/golden.ts`, `scripts/checks/e2e-golden-hygiene.check.ts`, `documentation/runbooks/e2e-suite.md`. — **AC**: `bun run e2e --update <id>` rewrites only that scenario's goldens; the hygiene check fails on a golden containing an ISO timestamp, a 40-hex SHA or a `/home/`, `/Users/` or `/tmp/` path, and on a golden diff whose PR body lacks a `Golden: <id> - <reason>` line (red fixture for each).
- [ ] **S6 - Four-target load check (T4).** Touch: `scripts/lib/e2e/harness-load.ts`, `scripts/verify.cursor-harness.test.ts`, `.github/workflows/verify.yml`. — **AC**: for every tree in `COMMITTED_TARGET_TREES` each declared agent, skill and hook resolves and parses; deleting one agent file from a built-tree fixture fails the check.
- [ ] **S7 - Live tier (T5).** Touch: `scripts/e2e-live.ts`, `e2e/evals/<agent>/*`, `e2e/live/sandbox/**` (three seeded tiny issues), `e2e/attestation.json` schema. Spike first: prove `--bare --plugin-dir` keeps the plugin's hooks active; calibration run sets `--max-cost-usd`. — **AC**: the attestation records model, Claude Code version, k, cost, safety-invariant results (pass^3), per-case eval scores with no-plugin baseline delta, and mini-campaign outcomes; a sandbox seeded with an unexpected hook deny fails the run; a cap hit (exit 2) records `fail`; no live run executes under `bun test` or `bun run verify` (grep for `claude -p` in those entrypoints returns nothing).
- [ ] **S8 - Release-gate wiring (blocked on owner ruling, marker below).** Touch: `scripts/release.ts`, `scripts/release.test.ts`, `.github/workflows/release.yml`, `ARCHITECTURE.md`, runbook. — **AC**: `release.ts validate` refuses, one test each, on a T2 golden mismatch, an unlisted guard-verdict change, a fuzz flip, a T4 failure, a non-empty coverage baseline, a missing/stale attestation (per the ruled policy), an attestation commit that is not an ancestor or has a non-manifest change since, a version mismatch, a safety invariant below 3/3, an eval case below threshold, more than 10% of cases on the flake budget; the validate step consumes zero model tokens (reads `e2e/attestation.json` only).

[NEEDS CLARIFICATION: ADR-063 cuts releases automatically with zero model tokens, and a cut happens every CADENCE_THRESHOLD merged PRs, while the owner ruled the live smoke run gates releases. Proposed: T2-T4 and the coverage check gate every cut (zero tokens, per PR); the T5 attestation is required for minor releases (x.y.0) and hotfix-exempt, so patch cuts stay automatic. Alternative: every cut requires a fresh attestation (strictest, costs a live run per cut).]

## Sprint Contract

Each slice ships as its own PR closing its child issue; `bun run verify` and the slice's scoped tests are
the done signal (scoped test file only locally, never the full suite; `bun run build` twice when `src/`
changes; free memory >= 2.5 GB before any test or build). S0 and S8 wait for owner approval.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (new file schemas, one constant, one V-code row) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
