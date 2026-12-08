---
type: research
summary: "Research on the macOS Keychain fallback for usage-probe --from-oauth, covering the per-config-dir service name derivation and the evidence that the file-only read path leaves catchup without usage on Keychain-only hosts"
status: current
created: 2026-12-08
last_updated: 2026-12-08
review_trigger: "on file change"
issue: 2088
confidence: 95
computed_at_revision: null
---

# Research: usage-probe --from-oauth on macOS Keychain

## Executive Summary

`usage-probe --from-oauth` reads the Claude OAuth token only from `$CLAUDE_CONFIG_DIR/.credentials.json` (`scripts/lib/claude-oauth-usage.ts` `credentialsPath` and `readOAuthCredentials`). On this macOS host that file is absent for both the default dir and the non-default `~/.claude-ejo` dir, while the login Keychain holds a `Claude Code-credentials` item (attributes confirmed with `security find-generic-password -s`, secret not read). The issue's proposed fallback is supported by an external reverse-engineering source: the Keychain service name is `Claude Code-credentials` for the default config dir and `Claude Code-credentials-<8 hex>` for other dirs, where the suffix is the first 8 hex characters of SHA-256 over the config dir's absolute path. Confidence is 80 rather than higher because that derivation comes from one third-party crate's comments and is contradicted by at least one public claim that per-dir isolation does not hold.

## Findings

1. **Current read path is file-only.** `readOAuthCredentials` throws `OAuthUsageError("cannot read Claude credentials at <file>")` when the file is unreadable. The file is the only source; there is no Keychain branch (`scripts/lib/claude-oauth-usage.ts`). `usage-probe.ts` line 170 calls it and maps the refusal to exit 4.
2. **Local evidence.** `~/.claude/.credentials.json` and `~/.claude-ejo/.credentials.json` both do not exist. `.blackhole/run-context.json` reports `usage.source: rate-limit-cache` with reason `no rate-limit cache at /Users/morphism/.claude-ejo/cache/rate-limits.json`, so the statusline cache is absent too. Both fallbacks named in the issue are missing on this host, which matches the reported SKIP.
3. **Keychain item exists.** `security find-generic-password -s 'Claude Code-credentials'` returns an item with service `Claude Code-credentials`. This confirms the default-dir service name on this machine. The suffixed name for `~/.claude-ejo` was not probed in this pass.
4. **Suffix derivation (external, one source).** The ai-usagebar 0.21.0 crate (`src/anthropic/keychain.rs`, `service_name_for`) runs `/usr/bin/shasum -a 256` over the config dir path string, takes the first 8 hex characters, and formats `Claude Code-credentials-<hash>`. Its default-dir path uses the bare name with no suffix. Its module comment says this was verified empirically against a real install. The issue's open question ("how the suffix is derived") is answered by this source, but not confirmed against Claude Code's own source.
5. **Conflicting reports.** Claude Code issue 9403 (GitHub) is titled as a correction that it is not a service name mismatch, and claudeissues reports 70697 and 92252 say CLAUDE_CONFIG_DIR does not isolate Keychain credentials per directory, with 92252 describing the default path selecting a different keychain entry. Reports 90527 and 84275 describe many `Claude Code-credentials-*` items accumulating. Taken together, the hash may vary with more than the path, or with the login, so a single hard-coded derivation may miss the live item.
6. **Token handling constraints** already in code and tests: the token is never printed, cached or echoed in errors; expiry is refused; the file is never written. The Keychain branch must keep the same contract. Existing test file `scripts/lib/claude-oauth-usage.test.ts` injects paths via `CLAUDE_CONFIG_DIR` and `withTempDir`, so an injected Keychain reader fits the same seam.

## Sources

- Repo: `scripts/lib/claude-oauth-usage.ts` (credentialsPath, readOAuthCredentials); `scripts/usage-probe.ts` (--from-oauth, exit 4); `scripts/lib/claude-oauth-usage.test.ts`; `.claude/skills/blackhole/references/run-context.md` § Claude usage sources item 4.
- Local: `security find-generic-password -s 'Claude Code-credentials'` (attributes only); `.blackhole/run-context.json`; `.blackhole/queue.json` entry 2088.
- External: https://docs.rs/crate/ai-usagebar/0.21.0/source/src/anthropic/keychain.rs (suffix derivation, third-party, claims empirical verification).
- External: https://github.com/anthropics/claude-code/issues/9403 (service name report, marked as not a mismatch).
- External: https://claudeissues.com/issue/70697-bug-claude-config-dir-does-not-isolate-macos-keychain-credentials-per-config-dir and https://claudeissues.com/issue/92252-claude-config-dir-set-to-the-default-path-home-claude-selects-a-different-keycha (conflicting isolation reports, unverified).

## Uncertainty

- The 8-hex derivation is from one third-party crate. It is not confirmed against Claude Code source. Planner should verify on a live `~/.claude-ejo` Keychain item before hard-coding.
- Whether the suffixed item exists on this host was not probed.
- Route revision: the queue entry for 2088 carries no `route` object, so `computed_at_revision` could not be read and is recorded as null.

## Local confirmation (orchestrator, 2026-12-08)

The suffix derivation was checked on this host against every suffixed Keychain item, using attribute names only (no secret read):

| Config dir (absolute, no trailing slash) | `printf '%s' <dir> \| shasum -a 256 \| cut -c1-8` | Keychain service present |
|---|---|---|
| `/Users/morphism/.claude-bcu` | `062ad636` | `Claude Code-credentials-062ad636` |
| `/Users/morphism/.claude-ejo` | `bbec672c` | `Claude Code-credentials-bbec672c` |
| `/Users/morphism/.claude-kgi` | `518a0fc7` | `Claude Code-credentials-518a0fc7` |

All three suffixed items match. The default dir (`~/.claude`) uses the bare `Claude Code-credentials`. A trailing slash changes the hash (`/Users/morphism/.claude-ejo/` gives `48ee1995`, with no matching item), so the path must be normalised (resolved, trailing slash stripped) before hashing. With this confirmation the derivation is no longer single-source; the conflicting reports in finding 5 do not hold on this host.
