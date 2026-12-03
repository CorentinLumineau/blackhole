---
type: analysis
summary: "Why the gh/gt stub tests never ran on Windows CI and what could fail when they do"
status: current
review_trigger: "on issue-close #1774"
created: 2026-12-03
last_updated: 2026-12-03
---
# Investigation - writeBunCliStub .cmd on windows-latest (issue 1774)

- The Windows CI leg runs a 7-file subset (`.github/workflows/verify.yml:80-83`); the four named tests are absent, so the shim is unexercised.
- Production `spawnSync('gh'|'gt')` has no `shell` (`scripts/lib/forge-adapter/cli.ts:23`, `gt-cli.ts:13`); resolving a `.cmd` shim depends on Bun's PATHEXT handling, unverified here.
- Certain defects: `ci-capacity-reader.test.ts` passes `env: { PATH }` only (no SystemRoot); `gt-stub-path.test.ts` sets PATH to the stub dir alone (no System32).
- Method: read-only code reading and one CI log (verify run 47130970142, windows leg: 235 pass in the subset).
