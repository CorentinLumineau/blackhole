---
type: plan
summary: "Replace the 20-minute wall-clock kill on unsharded macOS test passes with a 3-minute idle-output watchdog and a 35-minute fixed upper bound (issue 4137)"
status: current
review_trigger: "on issue-close #4137"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: macOS test pass idle-output watchdog and 35-minute upper bound

Issue #4137. Under shared Mac mini contention, an active unsharded `verify-macos` parallel pass can exceed 20 minutes while still printing test output.

- `scripts/lib/test-ci.watchdog.ts`: synchronous fd 1 / fd 2 output writer (`writeAllSync` handling partial writes, `EINTR`, and `EAGAIN`/`EWOULDBLOCK` retries without touching `process.stdout`/`process.stderr`) and `attachIdleWatchdog` (silence timer reset on stdout/stderr, stream and sink write error reporting, and fixed-deadline post-exit drain to EOF).
- `scripts/lib/test-ci.process.ts`: add optional `idleTimeoutMs` (plus `stdout`/`stderr`/`drainTimeoutMs` hooks) to `SpawnBoundedOptions`. When set, pipe stdout/stderr through `attachIdleWatchdog`, kill the process tree with exit `124` (`PASS_TIMEOUT_EXIT`) on silence or wall-clock expiry, and drain with a fixed post-exit deadline on normal exit before returning.
- `scripts/lib/test-ci.ts`: raise `UNSHARDED_PARALLEL_TIMEOUT_MS` to `2_100_000` (35 minutes), add `UNSHARDED_PARALLEL_IDLE_TIMEOUT_MS = 180_000` (3 minutes) and `passIdleTimeoutMs`, and wire it into `runTestCi` for unsharded parallel passes only. Sharded parallel and serial passes keep `PASS_TIMEOUT_MS` (10 minutes) with no idle watchdog.
- `.github/workflows/verify.yml`: raise `verify-macos` `timeout-minutes` from `25` to `50`.
- `scripts/lib/test-ci.test.ts` and `scripts/lib/test-ci.watchdog.test.ts`: cover `passIdleTimeoutMs`, default `runTestCi` spawn idle-watchdog enforcement, mechanical verification that `verify-macos` `timeout-minutes` stays strictly above `UNSHARDED_PARALLEL_TIMEOUT_MS`, separate stdout-only and stderr-only slow-but-active completion past `idleTimeoutMs`, silent kill at `idleTimeoutMs`, noisy-forever kill at the wall-clock upper bound, `writeAllSync` partial-write/EAGAIN retries, stream and sink write error reporting, post-exit drain capturing late output while bounding noisy leftover grandchildren, and 200,000-line slow-reader piping with 0 lines lost.
