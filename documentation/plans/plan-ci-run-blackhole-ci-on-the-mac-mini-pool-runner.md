---
type: plan
summary: "Move blackhole CI to the Mac mini pool for trusted events; aggregate, releases and forks stay hosted"
status: archived
outcome: implemented
review_trigger: "on issue-close #1814"
created: 2026-12-02
last_updated: 2026-12-03
---

# Plan: run blackhole CI on the Mac mini pool (issue #1814)

## Objective

Move every ubuntu-only CI job plus the macOS verify leg to `[self-hosted, mba]` for trusted events only, keeping Windows/Linux verify legs, fork PRs, the `always()` protocol-conformance aggregate, release-notes-gate, and the secret-bearing release workflows on GitHub-hosted runners. Retro plan: PR #1815 (`blackhole/issue-1814`) already implements the owner-direct request and is in a fix round; this plan fixes the contract that round is judged against.

Owner answers (2026-12-02, binding): ubuntu-only jobs + macOS verify leg -> `[self-hosted, mba]`; Windows and Linux verify legs hosted; fork PRs hosted; `release.yml`/`release-cadence.yml` hosted (secret-bearing, monorepo ADR-045). Capacity: lane max 1 today (monorepo#6474 raises to 3), so a queued pool job must never block a required aggregate.

Finding vs PR #1815 head: its `Protocol Conformance` job (`needs: [verify, claude-plugin-validate]`, `always()`) selects the pool. It must stay `ubuntu-latest`: with a lane of 1 it would queue behind the very jobs it aggregates, and if the Mac mini is offline the required check never reports. This is the one change the fix round owes.

## Touch-Paths

PR #1815's changed files plus the new test:
- `.github/actions/setup-bun/action.yml` (owner-gated, comment only)
- `.github/workflows/agent-claim.yml` (owner-gated)
- `.github/workflows/pr-lint.yml` (owner-gated)
- `.github/workflows/secret-scan.yml` (owner-gated)
- `.github/workflows/verify.yml` (owner-gated)
- `scripts/gitleaks-scan.sh`
- `scripts/gitleaks-scan.test.ts` (new)
- `scripts/verify.plugin-validate-ci.test.ts`

No `src/**` build input is touched, so `bun run build` is not needed. Not touched: `release.yml`, `release-cadence.yml` (stay hosted, asserted by test).

Owner-gated paths: `.github/workflows/**` (and `.github/actions/**`) - the owner approves the merge; no `contributor-contract.json` exists in this repo, so the gate is the owner ruling, not a contract file. The `owner-approved` label is never added by a worker.

## Codebase Conventions

- Workflow YAML pins actions by SHA; comments state the runner rationale next to `runs-on`.
- Workflow shape is pinned by `bun:test` files that read the YAML as text (`scripts/verify.plugin-validate-ci.test.ts`, resolved via `import.meta.dirname`, not a check-utils consumer, V-BLASTRADIUS-01). Follow that pattern; no YAML parser dependency.
- Shell scripts under `scripts/*.sh` are `set -eu`, exit 2 for usage/unsupported platform, exit 3 for checksum mismatch.
- Single trust expression, reused verbatim in each job (V-DRY-01 is accepted here: Actions has no shared expression; the test asserts one canonical string so copies cannot drift).
- NO LOCAL TESTS (owner rule): CI on the pushed head is the only verifier.

## Task Steps

1. **verify.yml**: keep `verify` matrix on `matrix.os` (stable check names); macOS leg -> pool when trusted; `claude-plugin-validate` -> pool when trusted; **`protocol-conformance` -> plain `runs-on: ubuntu-latest`** (revert PR head's expression); `release-notes-gate` stays `ubuntu-latest`.
2. **agent-claim.yml / pr-lint.yml / secret-scan.yml**: every job (`check`, `apply`, `pr-lint`, `secret-scan`) uses the trust expression. Trust = event is neither `pull_request` nor `pull_request_target`, or `github.event.pull_request.head.repo.full_name == github.repository`. A null/deleted fork head compares false -> hosted.
3. **gitleaks-scan.sh**: per-platform pinned archive + sha256 (`Linux-x86_64`, `Darwin-arm64`), unsupported -> exit 2, mismatch -> exit 3, `sha256sum` or `shasum -a 256` fallback.
4. **Tests** (write first): extend `verify.plugin-validate-ci.test.ts`; add `gitleaks-scan.test.ts`.
5. Push to `blackhole/issue-1814`, update PR body via `gh api -X PATCH repos/CorentinLumineau/blackhole/pulls/1815 -F body=@<file>`, read CI via `gh pr checks 1815 -R CorentinLumineau/blackhole`.

## Acceptance Criteria

- **AC1 (pool scope)** - **AC**: a test in `verify.plugin-validate-ci.test.ts` reads `agent-claim.yml`, `pr-lint.yml`, `secret-scan.yml`, `verify.yml` and asserts each of `agent-claim:check`, `agent-claim:apply`, `pr-lint`, `secret-scan`, `claude-plugin-validate`, and the macOS `verify` leg contains the canonical trust expression selecting `["self-hosted","mba"]` with `"ubuntu-latest"` fallback; fails if any is missing.
- **AC2 (aggregate stays hosted)** - **AC**: the same test slices the `protocol-conformance` job block in `verify.yml` and asserts it has `runs-on: ubuntu-latest` exactly, contains neither `self-hosted` nor `mba`, and still has `always()` and `needs: [verify, claude-plugin-validate]`. Falsifiable: PR #1815's current head (pool expression) fails it.
- **AC3 (fork/trust gate per job)** - **AC**: for each job in AC1, the test extracts the job's `runs-on` string and evaluates the trust expression in a small pure JS evaluator for four fixtures: `push`, `pull_request` same-repo, `pull_request` fork (`head.repo.full_name` differs), `pull_request_target` fork; asserts pool labels for the first two and `ubuntu-latest` for both fork cases; for the verify matrix additionally asserts ubuntu and windows legs resolve to `["ubuntu-latest"]`/`["windows-latest"]` for every fixture and macOS to `["macos-latest"]`... never `self-hosted` on fork. Gate assertion is per job, not one global grep, so removing the gate from a single job fails exactly that case.
- **AC4 (hosted-only workflows)** - **AC**: test asserts `release.yml`, `release-cadence.yml` and `release-notes-gate` contain no `self-hosted`/`mba`, and the Windows and Linux verify legs never resolve to the pool.
- **AC5 (gitleaks branches)** - **AC**: `scripts/gitleaks-scan.test.ts` runs the script with a stubbed `PATH` (fake `uname`, `curl`, `sha256sum`/`shasum`, git repo fixture) and asserts: Linux-x86_64 selects `gitleaks_8.28.0_linux_x64.tar.gz` with the linux SHA; Darwin-arm64 selects `darwin_arm64` with its SHA; any other `uname` pair exits 2 with `unsupported platform`; a wrong checksum exits 3 with `gitleaks checksum mismatch`; `shasum -a 256` fallback is exercised when `sha256sum` is absent. The test reads the pinned SHAs from the script, and a mutation (altered SHA constant) must flip the mismatch case.
- **AC6 (CI proof)** - **AC**: on the pushed head, `gh pr checks 1815 -R CorentinLumineau/blackhole` shows verify (all 3 OS legs), Claude Plugin Validate, Protocol Conformance, pr-lint, secret-scan, agent-claim green; quote job names and states in worker_json. If the pool is offline and a pool job queues, report it; Protocol Conformance must still report.
- **AC7 (docs)** - **AC**: workflow comments name the runner rationale; `setup-bun` description mentions the pool; no other docs change.

## Deviations from the shipped PR

`agent-claim.yml` stays GitHub-hosted (the shipped test asserts it never names the pool), so AC1 and Task Step 2 do not apply to `agent-claim:check` and `agent-claim:apply`. The pool set is `pr-lint`, `secret-scan`, `claude-plugin-validate` and the macOS `verify` leg.

## Dependency Notes

- Pool lane max 1 (monorepo#6474 -> 3): queuing is accepted by the owner; hence AC2.
- Label stays `mba` (rename tracked monorepo #5849/#5853); the test centralizes the label in one constant to make the rename a one-line change.

## Threat Screen (STRIDE-lite, security_review_required)

1. auth/authz touched? CI trust boundary only: fork code must never reach the pool (AC3). 2. user data? No. 3. endpoint? No. Residual: `pull_request_target` jobs (`agent-claim`) never check out PR head (existing comment); AC3 covers its fork fallback. Secret-bearing release workflows stay hosted (AC4). Checksum-pinned gitleaks download keeps its integrity check on both platforms (AC5).

## Quality Gate Results

- touch_paths_declared: PASS
- schema_baseline: PASS (no schema)
- ac_mapping: PASS (AC1-AC7 machine-verifiable)
- critical_files_exist / mitigation_concrete: not applicable (Quick track)
