---
type: plan
summary: "Add a pinned, checksum-verified gitleaks secret-scan PR job to blackhole CI"
status: current
review_trigger: "on release"
created: 2026-11-26
last_updated: 2026-11-26
---

# Plan: secret-scan CI job (issue #1646)

## Objective

Add a PR-triggered `secret-scan` job to blackhole CI that fails on a gitleaks finding in the PR's own added lines, using a gitleaks binary pinned by version and SHA-256. Issue #1646: ADR-065 (#1644/PR #1647) removes the PreToolUse sensitive-file guard, so CI becomes the only secret backstop.

## Touch-Paths

- `.github/workflows/secret-scan.yml` (new)
- `scripts/gitleaks-scan.sh` (new, about 40 lines)

No `src/**` source is touched, so no generated dist tree changes and no build is needed. `.gitleaks.toml` is not created (YAGNI: default ruleset); add it, scoped to one rule, one file and the exact fake value, only if the scan reports a real false positive on this PR's range.

## Codebase Conventions

- Workflows pin actions by full SHA with a version comment (`actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`), declare least-privilege `permissions`, a `concurrency` group and `timeout-minutes` (`pr-lint.yml`).
- Mechanical checks live in `scripts/*.sh` and the workflow only invokes them (`pr-lint.yml` -> `scripts/pr-lint.sh`), so the check is runnable locally.
- Existing pattern in the monorepo: `scripts/gitleaks-scan.sh` plus `secret-scan.yml` (gitleaks 8.28.0, per-platform SHA-256, redacted output, range = base..HEAD so findings main already has are not blamed on the PR). Reuse the version, linux_x64 hash and range rule; do not port its Playwright-PNG, lock and attributes machinery (V-KISS-01).

## Task Steps

1. Write `scripts/gitleaks-scan.sh <base-sha> <head-sha>` (POSIX sh, `set -eu`): resolve `BASE=$(git merge-base base head)` and fail closed (exit 2) when empty; download `gitleaks_8.28.0_linux_x64.tar.gz` from the GitHub release into a temp dir (`${RUNNER_TEMP:-$(mktemp -d)}`), verify SHA-256 `a65b5253807a68ac0cafa4414031fd740aeb55f54fb7e55f386acb52e6a840eb` and exit 3 on mismatch, extract; refuse (exit 1) an added line carrying the inline allow marker (built as `"gitleaks:""allow"` so the script never matches itself), because the scanner runs from the PR's own tree and a PR could otherwise hide its own secret; run `gitleaks git --redact --no-banner --log-opts="$BASE..$HEAD" .`, exit 1 on findings.
2. Write `.github/workflows/secret-scan.yml`: `on: pull_request` (opened, synchronize, reopened), `permissions: contents: read`, concurrency per PR, job `secret-scan` on `ubuntu-latest`, `timeout-minutes: 10`, checkout with `fetch-depth: 0` and `persist-credentials: false`, one step running the script with the base and head SHAs passed through `env:` (never interpolated into the shell). No secrets used.
3. Confirm the linux_x64 hash against the upstream `gitleaks_8.28.0_checksums.txt` before committing (the hash above is copied from the monorepo pin, not independently re-derived).
4. PR body: `Closes #1646`; note that ADR-065 does not exist on main yet (PR #1647 open at plan time), so its residual-risk line is not edited here and the follow-up is "update ADR-065's residual-risk line to name the `secret-scan` job once #1647 merges"; note that registering `secret-scan` as a required status check is a repo-admin setting outside this diff. If #1647 has merged when the implementer starts, add the one-line ADR-065 edit as a task and extend Touch-Paths.

## Acceptance Criteria (machine-verifiable)

- **AC1**: `sh -n scripts/gitleaks-scan.sh` exits 0 and the workflow parses (`python3 -c 'import yaml,sys;yaml.safe_load(open(".github/workflows/secret-scan.yml"))'`).
- **AC2** (red-before-green, V-UNFALSIFIABLE-01): in a scratch git repo inside the worktree, a commit adding an AWS-access-key-shaped fake token (assembled at runtime, never committed to blackhole) makes the script exit 1 with redacted output; a following clean commit range exits 0. Run once, through `with-test-lock`, after `free -m` MemAvailable >= 2500 MB.
- **AC3**: a range adding a line with the allow marker exits 1; a wrong checksum (edit the pin in a scratch copy) exits 3; an empty merge-base exits 2.
- **AC4**: `grep -c 'uses: .*@[0-9a-f]\{40\}' .github/workflows/secret-scan.yml` equals the count of `uses:` lines (every action SHA-pinned), and no `${{ github.event` expression appears inside a `run:` block.
- **AC5**: CI on the pushed head: job `secret-scan` is green on the PR's own range (this is the CI-first evidence; no local full suite).

## Threat Screen (route.security_review_required)

Auth/authz touched: no. User data read or written: no. Endpoint added or modified: no. Residual: the job downloads a binary at run time; mitigated by the SHA-256 pin and fail-closed mismatch. The scan only covers the PR range, so a secret already in history is out of scope (stated, not hidden).

## Documentation Impact

ADR-065 residual-risk line: deferred to a follow-up (PR #1647 not merged; ADR file absent on main `f71993ba1f62ce1f666fde4a54dea9e9e1d25bb7`). No other companion docs affected.

## Risks

- A fixture in this repo's tests shaped like a credential could trip the default ruleset on a future PR. Mitigation: if finding appears, add a `.gitleaks.toml` allowlist scoped to one rule, one path and the exact value; never a path-wide allow.
- Pareto: Gain 7, Effort 2, Priority 63 (>= 30).
