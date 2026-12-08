---
type: plan
summary: "Plan for a macOS Keychain fallback in usage-probe --from-oauth, with the per-config-dir service name derivation and a STRIDE threat model"
status: archived
outcome: implemented
review_trigger: "on issue-close #2088"
created: 2026-12-08
last_updated: 2026-12-08
related: [documentation/investigations/research-usage-probe-keychain-fallback.md]
---

# Plan - Issue #2088

## Objective
`usage-probe --from-oauth` reads the Claude OAuth token only from `$CLAUDE_CONFIG_DIR/.credentials.json` (`scripts/lib/claude-oauth-usage.ts` `readOAuthCredentials`). On macOS the credentials live in the login Keychain, so the file is absent and the probe exits 4, leaving catchup without usage. Add a macOS Keychain fallback that runs only when the file cannot be read. Root cause: the single read path assumes a file-only credential store. Service name: bare `Claude Code-credentials` for the default dir (`~/.claude`), else `Claude Code-credentials-<first 8 hex of SHA-256 over the resolved config dir path, no trailing slash>`. Confirmed on this host for `.claude-bcu`, `.claude-ejo` and `.claude-kgi` (research note, "Local confirmation"). The token contract is unchanged: never printed, cached, echoed or written; expiry refused.
Pareto: Gain 7, Effort 3, Priority 7 x (11 - 3) = 56 (>= 30, proceed).
Design challenge: the strongest alternative is "scan every `Claude Code-credentials*` item and pick one". Rejected: it would read secrets from unrelated config dirs (cross-account token use) and the research note's isolation-conflict reports make a silent wrong-account pick worse than a clear refusal. Derive the one expected service name, fail closed.

## Touch-Paths
- `scripts/lib/claude-oauth-usage.ts`
- `scripts/lib/claude-oauth-usage.test.ts`
- `src/references/run-context.md` (§ Claude usage sources item 4), plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
- `src/references/run-context.md` item 4: state the Keychain fallback, the service-name derivation, and that exit 4 now also covers "neither file nor Keychain item usable". Update in the same PR (stale docs block).
- New file `documentation/investigations/research-usage-probe-keychain-fallback.md` is the already-staged research entry (manifest `route: research`); the implementer carry-step delivers it. Search-before-write was considered: no existing doc covers this concern. No second doc is created.
- `ARCHITECTURE.md`, `DESIGN.md`, ADRs: None — a single-module fallback, no cross-cutting constraint (Cross-Cutting Heuristic: breadth 1/3).

## Critical Files
- `scripts/lib/claude-oauth-usage.ts`
- `scripts/usage-probe.ts`

## Codebase Conventions
- Credential module is the only toucher of the token; refusals are `OAuthUsageError` with fixed strings, paths, HTTP status or allowlisted codes, never contents (`claude-oauth-usage.ts` header comment, `errorCode`).
- Test seam: `CLAUDE_CONFIG_DIR` plus `withTempDir` and injected collaborators (`fetchImpl` precedent in `fetchOAuthUsage`); add an injectable Keychain reader the same way so no test touches the real Keychain.
- Config dir comes from `claudeConfigDir(env)` in `scripts/lib/rate-limit-cache.ts`; reuse it (`V-INT-02`), do not re-derive.
- Subprocess precedent: `spawnSync` with an argv array (`scripts/lib/agy-usage.ts`, injected `spawn` param). Follow that shape.
- Exit mapping stays in `usage-probe.ts` `probeExitCode` (`OAuthUsageError` -> 4); no change needed there.

## Database/API Schema Changes
None. Public surface in `claude-oauth-usage.ts`: `readOAuthCredentials(now, env)` keeps its signature and gains an optional third options argument `{ platform?, readKeychain? }` (defaults: `process.platform`, the real reader), so `runOAuthProbe` and `usage-probe.ts` need no change. New export `keychainServiceName(env)`. `V-API-01` baseline: the existing signature is a strict subset of the new one.

## Threat Model
Trigger: `route.security_review_required: true`. The change reads a bearer credential from a new store.

| STRIDE | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | A Keychain item for a different config dir/account is read, so usage is reported for the wrong account | Medium | Derive exactly one service name from the resolved config dir; never enumerate or glob `Claude Code-credentials*`; no match means refusal | Mitigated |
| Tampering | Another process plants a lookalike Keychain item or a config dir path that injects shell | Medium | `spawnSync('security', [...argv])` with no shell; service name is `[A-Za-z -]` plus 8 hex only; the token is sent only to the fixed `OAUTH_USAGE_URL` (unchanged) | Mitigated |
| Repudiation | A Keychain read happens with no trace | Low | Accepted: macOS records Keychain access itself; the probe logs no secret and the source is recorded as `oauth_usage` | Accepted Risk |
| Information Disclosure | The secret (`security ... -w` stdout) leaks into stderr, an error message, the cache, test output or the plan/log | Critical | Capture stdout in memory only; parse it once and return only `accessToken`; errors use fixed strings plus the service name (not secret); never include stdout/stderr or a caught error's message; the child's stderr is discarded; a sentinel-token test asserts the token and refresh token appear in no error message, no cache file and no console output | Mitigated |
| Denial of Service | `security` blocks on a Keychain unlock/ACL prompt and hangs the campaign turn | High | 5 s `spawnSync` timeout; timeout, non-zero exit or missing binary all become the one `OAuthUsageError` (exit 4) with no retry | Mitigated |
| Elevation of Privilege | The fallback reads a credential the user did not intend the probe to use, or runs on non-macOS | Medium | Fires only when `platform === 'darwin'` and the file read failed; file wins when present; read-only (`find-generic-password`, never `add`/`delete`/`-U`); refresh token never read; the file is never written | Mitigated |

No Open items. Planning never read or printed a Keychain secret; only attribute names were checked.

## Execution Strategy & Stop Conditions
- If the derived service name for `/Users/morphism/.claude-ejo` is not `Claude Code-credentials-bbec672c`, abort and re-verify the hash method against the research note's table before continuing.
- If any test needs the real Keychain or real network to pass, stop and inject the reader instead.
- If the sentinel-token leak test (T3) finds the token in an error message, cache file or stdout, halt and fix before any other task.
- If the Keychain secret is not JSON with `claudeAiOauth.accessToken`, refuse with the fixed "no claudeAiOauth.accessToken" message, never echo the payload.
- If `bun run build` leaves a diff in a generated tree beyond `run-context.md` mirrors, revert and investigate rather than hand-edit.

## Task Breakdown
- [ ] **T0 TDD Baseline**: run `scripts/lib/claude-oauth-usage.test.ts` and `scripts/usage-probe` tests before editing. — **AC**: pass/fail counts quoted in the completion evidence.
- [ ] **T1 Write failing tests** in `scripts/lib/claude-oauth-usage.test.ts` with an injected reader: (a) `keychainServiceName({CLAUDE_CONFIG_DIR:'/Users/morphism/.claude-ejo'})` is `Claude Code-credentials-bbec672c`; `-bcu` gives `062ad636`, `-kgi` gives `518a0fc7`; (b) unset env and an explicit `~/.claude` both give bare `Claude Code-credentials`; (c) a trailing slash gives the same name as without; (d) file present wins and the reader is not called; (e) file absent on darwin returns the reader's token; (f) non-darwin never calls the reader and keeps today's refusal; (g) reader failure, timeout, empty or non-JSON output and expired token each throw `OAuthUsageError`. — **AC**: the new tests fail before implementation for the expected reason (`keychainServiceName` missing / fallback absent), run via the lock-wrapped test command.
- [ ] **T2 Implement** in `claude-oauth-usage.ts`: extract the token-and-expiry check shared by both sources into one helper (`V-DRY-01`); add `keychainServiceName(env)` using `path.resolve` then `createHash('sha256')` first 8 hex (default dir detected by `path.resolve(dir) === path.join(os.homedir(), '.claude')`); add a default reader `spawnSync('security', ['find-generic-password','-s',service,'-w'], {timeout: 5000, encoding:'utf-8', stdio:['ignore','pipe','ignore']})`; wire the fallback only after the file read fails, darwin only. — **AC**: T1 tests pass; `git diff --stat` shows only Touch-Paths files.
- [ ] **T3 Secret-hygiene tests**: a sentinel access token and refresh token served by the injected reader never appear in any thrown message, `runOAuthProbe`'s cache file, or captured console output; the refusal message names the file path and service name only. — **AC**: tests present and green; grep of the test output for the sentinel strings returns 0 hits.
- [ ] **T4 Docs**: update `src/references/run-context.md` item 4 (Keychain fallback, derivation, exit 4 wording), then `bun run build`. — **AC**: `grep -c 'Claude Code-credentials' src/references/run-context.md` is at least 1 and every generated tree carrying that reference matches the source (`bun run verify` build-drift check clean).
- [ ] **T5 Verify Integrity**: full suite, lint and `bun run verify` clean. — **AC**: all three quoted in the completion evidence with pass counts; PR body carries `Closes #2088` and a `## Proof` section (a unit-test run plus the three-hash derivation table; no live secret read).

## Sprint Contract
Per-task ACs above are the contract. Done when: the Keychain fallback works behind an injected reader on darwin only; file-first order preserved; no token appears in any error, cache or output; run-context docs and generated trees are current; the staged research note is carried; verify passes. Residual advisory: a live end-to-end Keychain read on a darwin host is a manual proof step (`unavailable: CI is not darwin with an unlocked login Keychain`), reported as such rather than claimed.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `plan_over_budget` | PASS |
| `ac_facts_literal_bump` | PASS |
