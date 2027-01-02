---
type: plan
summary: "Replace the 20-minute wall-clock kill on unsharded macOS test passes with a 3-minute idle-output watchdog and a 35-minute fixed upper bound (issue 4137)"
status: current
review_trigger: "on file change"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: macOS test pass idle-output watchdog and 35-minute upper bound

Issue #4137. Under shared Mac mini contention, an active unsharded `verify-macos` parallel pass can exceed 20 minutes while still printing test output.

- `scripts/lib/test-ci.process.ts`: add optional `idleTimeoutMs` (plus `stdout`/`stderr` forwarding hooks) to `SpawnBoundedOptions`. When set, pipe stdout/stderr, stream every chunk immediately, reset the idle timer on any output, kill the process tree with exit `124` (`PASS_TIMEOUT_EXIT`) on silence or wall-clock expiry, and destroy pipes on exit/kill so nothing keeps the event loop alive.
- `scripts/lib/test-ci.ts`: raise `UNSHARDED_PARALLEL_TIMEOUT_MS` to `2_100_000` (35 minutes), add `UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS = 180_000` (3 minutes) and `passIdleTimeoutMs`, and wire it into `runTestCi` for unsharded parallel passes only. Sharded parallel and serial passes keep `PASS_TIMEOUT_MS` (10 minutes) with no idle watchdog.
- `.github/workflows/verify.yml`: raise `verify-macos` `timeout-minutes` from `25` to `50`.
- `scripts/lib/test-ci.test.ts`: cover `passIdleTimeoutMs`, mechanical verification that `verify-macos` `timeout-minutes` stays strictly above `UNSHARDED_PARALLEL_TIMEOUT_MS`, slow-but-active completion past `idleTimeoutMs`, silent kill at `idleTimeoutMs`, and noisy-forever kill at the wall-clock upper bound.
