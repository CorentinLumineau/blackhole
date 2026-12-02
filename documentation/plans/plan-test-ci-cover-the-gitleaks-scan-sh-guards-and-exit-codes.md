---
type: plan
summary: "Test-only coverage of the gitleaks-scan.sh usage, merge-base and allowlist-tamper guards and their exit codes"
status: archived
outcome: implemented
review_trigger: "on issue-close #1711"
created: 2026-12-02
last_updated: 2026-12-02
---

# Plan - Issue #1711

## Objective
Add `scripts/gitleaks-scan.test.ts`, pinning the offline guards of `scripts/gitleaks-scan.sh` (usage, merge-base, allowlist-tamper refusal) and their exit codes (2 usage or no merge-base, 1 refusal). Test only, no behaviour change.

## Touch-Paths
- `scripts/gitleaks-scan.test.ts`

## Documentation Impact
None — test-only addition; no public behaviour or companion doc changes.

## Task Steps
1. Spawn `sh scripts/gitleaks-scan.sh` in a hermetic temp git repo (`withTempDir` from `scripts/lib/test-fixtures.ts`, git config isolated via env).
2. Cases: wrong arg count -> exit 2 + usage; unknown base -> exit 2 + no merge-base; adding `.gitleaksignore`, `.gitleaks.toml`, `sub/dir/.gitleaks.toml` -> exit 1 + refused; add-then-remove across two commits -> exit 1.
3. Negative cases pass the guards and are stopped by a `curl` stub exiting 9 (no network): allowlist file already on base is outside the range; lookalike `docs/.gitleaksignore.bak` is not refused.
4. CI is the only verifier (no local test runs).
