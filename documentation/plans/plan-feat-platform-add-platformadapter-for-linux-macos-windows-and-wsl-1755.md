---
type: plan
summary: "Implementation plan for PlatformAdapter (linux, macos, windows, wsl) behind collectHostSample"
status: archived
outcome: implemented
review_trigger: "on issue-close #1755"
created: 2026-12-02
last_updated: 2026-12-02
---

# Plan - Issue #1755

## Objective
Retro-plan for open PR #1766 (branch `antigravity/issue-1755`). Introduce a `PlatformAdapter` (`scripts/lib/platform-adapter.ts`) with capability detection for `linux | macos | windows | wsl` (WSL named explicitly via `WSL_DISTRO_NAME`, `WSL_INTEROP` or a Microsoft `/proc/version`), route `collectHostSample` in `scripts/lib/resource-gate.ts` through it (adding an OS is a new `PLATFORM_ADAPTERS` entry), keep the Linux `/proc` and darwin paths and the `--proc-root` no-fallback rule, add a named Windows sample, make the unit suite free of `#!/bin/sh` stubs and Unix-only symlinks, add `eol=lf` for `*.sh`/`*.py`, and document the Windows install and SessionStart caveats. No change to pace STOP-NEW policy; #1357 not absorbed. Part of #1752 (phase B, size m). Pareto: gain 6, effort 4, priority 42 (>= 30).

## Touch-Paths
- `scripts/lib/platform-adapter.ts` (new)
- `scripts/lib/platform-adapter.test.ts` (new)
- `scripts/lib/resource-gate.ts`
- `scripts/lib/resource-gate.test.ts`
- `scripts/lib/test-fixtures.ts`
- `.gitattributes`
- `README.md`
- `plugins/blackhole/scripts/lib/platform-adapter.ts` (generated)
- `plugins/blackhole/scripts/lib/resource-gate.ts` (generated)
- `plugins/blackhole-claude/scripts/lib/platform-adapter.ts` (generated)
- `plugins/blackhole-claude/scripts/lib/resource-gate.ts` (generated)
- Test files de-POSIXed (stub/symlink helpers via `scripts/lib/test-fixtures.ts`): `scripts/backlog-hygiene.test.ts`, `scripts/campaign-resume-signal.test.ts`, `scripts/cloud-agent-plugins.test.ts`, `scripts/companion-file-sync.test.ts`, `scripts/doctor.test.ts`, `scripts/install-verify.test.ts`, `scripts/pareto-score.test.ts`, `scripts/peer-campaigns.test.ts`, `scripts/verify.control-char.test.ts`, `scripts/lib/build/claude-plugin-runtime.test.ts`, `scripts/lib/campaign-status/keep-awake.test.ts`, `scripts/lib/carry-staged-artifacts.test.ts`, `scripts/lib/ci-capacity-reader.test.ts`, `scripts/lib/forge-adapter/gt-stub-path.test.ts`, `scripts/lib/frontend-paths.test.ts`, `scripts/lib/fs.test.ts`, `scripts/lib/worker-json/enum-source.test.ts`

Owner-gated paths: none (no `contributor-contract.json` exists at the base commit; `.gitattributes` and `README.md` are not protected policy/CI/release files). Sources are `scripts/**` (not `src/**`); the `plugins/*/scripts/lib/` copies are committed generated trees refreshed by `bun run build` per `scripts/lib/build/targets.ts`.

## Documentation Impact
README.md: Windows note for the Claude SessionStart hook (`BLACKHOLE_PLUGIN_ROOT` set in the environment when no bash) and a PowerShell directory-junction alternative to `ln -s` for the Antigravity install. No ARCHITECTURE.md or ADR change.

## Codebase Conventions
- `resource-gate.ts` already holds the Linux `/proc`, darwin (`vm_stat`, `ps`) and os-fallback readers; the adapter receives them through `PlatformSampleContext` (no import cycle: type-only import of `HostSample`/`DarwinMetrics`), so there is one implementation per OS (V-INT-02, V-DRY-01).
- Platform backends are a closed `Record<PlatformId, PlatformAdapter>` (`PLATFORM_ADAPTERS`); call sites never branch on `process.platform` (V-SOLID-02).
- Tests are `bun:test` and share fixtures through `scripts/lib/test-fixtures.ts`; `makeTempDir` from `scripts/lib/fs.ts` is reused, not reimplemented.
- Generated plugin trees are never hand-edited: `bun run build` only (generation, no tests run locally per owner rule); CI is the only verifier.
- One canonical rationale comment per concept, no issue numbers in source comments (V-DOC-05, V-DOC-06).

## Task Steps
1. Red first: `scripts/lib/platform-adapter.test.ts` covers `detectPlatform` with mocked `platform`/`env`/`procVersion` for linux, macos, windows and wsl, and each adapter's `sampleKind`/capabilities.
   **AC**: tests assert `detectPlatform({platform:'darwin'})==='macos'`, `'win32'==='windows'`, linux with `WSL_DISTRO_NAME` or a Microsoft procVersion `==='wsl'`, plain linux `==='linux'`; each of the four adapters has a distinct `sampleKind` and `windows.capabilities.posixShell===false`; CI runs them green.
2. Create `scripts/lib/platform-adapter.ts` exporting `PlatformAdapter`, `PLATFORM_ADAPTERS`, `detectPlatform`, `detectPlatformAdapter`, `getPlatformAdapter`, `isSupportedPlatform`, `WindowsMetrics`.
   **AC**: `collectHostSample` on linux and wsl reads `/proc` then the os fallback; macos delegates to the darwin reader; windows uses `readWindows` unless an injected `osFallback` is given; each export has a docstring (V-DOC-01).
3. Route `collectHostSample` in `scripts/lib/resource-gate.ts` through `detectPlatformAdapter`, adding a Windows reader; keep `--proc-root` winning without fallback.
   **AC**: an explicit empty `--proc-root` still yields `unavailable` at the requested batch size; existing linux and darwin cases in `scripts/lib/resource-gate.test.ts` pass unchanged; new tests cover the windows and wsl paths; STOP-NEW policy code is untouched (`git diff` shows no change to pace verdict thresholds).
4. Replace `#!/bin/sh` stubs and Unix-only symlink assumptions in the listed tests with helpers in `scripts/lib/test-fixtures.ts` (bun-native stub writer, or an explicit skip reason when a capability is missing).
   **AC**: `grep -rn '#!/bin/sh' scripts --include='*.test.ts'` (scope: `scripts/**/*.test.ts`; exemption: the helper in `scripts/lib/test-fixtures.ts` and `scripts/lib/platform-adapter.test.ts` fixtures that assert shebang handling) returns no other hits; no test calls `fs.symlinkSync` outside the capability-guarded helper; CI is green on Linux.
5. Add `*.sh` and `*.py` `text eol=lf` to `.gitattributes`; add the two README Windows notes.
   **AC**: `git check-attr eol -- scripts/x.sh` reports `lf`; `*.png binary` is preserved (`V-CTRLCHAR-01` exemption intact); README contains the `New-Item -ItemType Junction` block and the `BLACKHOLE_PLUGIN_ROOT` Windows note.
6. Run `bun run build` so the four generated `plugins/*/scripts/lib/{platform-adapter,resource-gate}.ts` match their sources.
   **AC**: each generated file is byte-identical to its `scripts/lib/` source; CI build/drift check is green on the pushed head.

