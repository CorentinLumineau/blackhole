---
type: adr
summary: "Campaign-state write protection for worker sessions moves to the Claude Code built-in OS sandbox (kernel-enforced denyWrite on single-writer state files in .blackhole/, set through user or managed settings with matching Edit/Write deny rules) on sandbox-capable hosts, gated by a one-day spike; Slice 1 ships doctor awareness (D-SANDBOX-01) across every host and harness first, no PreToolUse hook returns, and unsupported hosts keep ADR-065's detect-and-recover posture"
status: accepted
review_trigger: "on the one-day spike result, on Claude Code adding per-agent sandbox config or changing denyWrite precedence, on a campaign incident of state tampering, or on native Windows srt-win spike verification"
created: 2026-12-07
last_updated: 2026-12-07
related:
  - documentation/decisions/ADR-047-hook-containment-scoped-to-campaign-workers.md
  - documentation/decisions/ADR-057-peer-campaign-detection-registry.md
  - documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md
---

# ADR-081: OS-level sandbox for campaign-state write protection

## Status

accepted — 2026-12-07 (owner decision on issue #1357, `/blackhole decide` round 2026-11-29: "Concept approved: doctor awareness line first, then a one-day sandbox spike decides enabling"). Does not supersede ADR-065: a sandbox is process configuration, not a PreToolUse guard, and ADR-065 decision 1 stands untouched. It narrows ADR-065's Residual risk ("tampering with campaign state is Accepted (detect + recover)") on sandbox-capable hosts.

## Context

Three security-review loops on the PreToolUse Bash guard (#1346, #1349, #1347) kept surfacing shell writers and quoting spellings that a Bash parser did not model, and ADR-065 deleted the parser and every blocking PreToolUse guard. What remained open was the residual risk ADR-065 explicitly accepted: a prompt-injected or buggy worker can overwrite or truncate `queue.json`, `findings-ledger.json`, `config.json`, or decision-ledger files, detected only on the orchestrator's next validated install.

Issue #1357 asked whether an OS-level sandbox can close the whole shell-writer class at once across campaigns. Because workers legitimately write plans, designs, and staged artifacts inside `.blackhole/`, making `.blackhole/` read-only as a directory would break planners and investigators; protection must target the single-writer state files (`queue.json`, `findings-ledger.json`, `config.json`, `owner-decisions.json`, `pending-decisions.json`, `decide-baseline.json`, and `archive/`).

### Claims table (from owner research 2026-11-19 and Claude Code 2.1.330 inspection)

| # | Claim | Status |
|---|-------|--------|
| 1 | The built-in sandbox is enforced by the kernel on the whole process tree, covering every shell spelling (`python`, `cp`, `dd`, redirects) | verified: Claude Code sandboxing docs + 2026-11-19 research; runtime edge cases in spike |
| 2 | Platforms: macOS Seatbelt, Linux `bwrap`, WSL2; native Windows (`srt-win` backend) exists in Claude Code 2.1.330 strings and needs `srt-win install` | verified: Claude Code 2.1.330 strings (updates 2026-11-19 "not native Windows" claim); runtime unverified (`assumption: spike`) |
| 3 | Sandbox is off by default | verified: `~/.claude/settings.json` has no `sandbox` key and `$CLAUDE_CODE_SANDBOXED` is unset |
| 4 | Controls exist: `sandbox.enabled`, `failIfUnavailable`, `allowUnsandboxedCommands: false`, `excludedCommands: []`; `allowNestedUserns` and disabling filesystem enforcement must stay off | verified: Claude Code 2.1.330 sandbox schema strings |
| 5 | `sandbox.filesystem.denyWrite` accepts concrete absolute paths outside `cwd`; globs without a literal directory or metacharacters fail or skip on Linux | verified: Claude Code 2.1.330 strings ("Glob pattern has no literal directory below the root") |
| 6 | `.claude` settings/hooks/skills/agents are denied automatically in `cwd` and parents; coverage under `<main>/.claude/worktrees/` needs verification | assumption: spike (verify nested worktree + `~/.claude/settings.json` protection) |
| 7 | `sandbox.excludedCommands` is restricted to user/managed/`--settings` tiers under strict mode; subagents share the parent session's sandbox | verified: Claude Code 2.1.330 strings ("excludedCommands restricted to trusted settings tiers") |
| 8 | Built-in `Edit`/`Write` tools, command hooks, and MCP servers are outside the Bash sandbox and require matching `permissions.deny` rules | verified: Claude Code sandboxing docs (2026-11-19) |
| 9 | Sandbox config is per session, so the orchestrator (sole writer via `state-write-guard.ts` / `campaign-record.ts`) needs either an exempt validated entrypoint or a separate session | verified: design C3–C4 (`scripts/lib/state-write-guard.ts`, `scripts/campaign-record.ts`) |
| 10 | On Linux with `apparmor_restrict_unprivileged_userns=1`, `bwrap` fails with `setting up uid map: Permission denied` until an owner-installed AppArmor profile exists | assumption: spike (inferred from Ubuntu/AppArmor behaviour; owner step) |
| 11 | Managed or user launch settings are tamper-resistant where repo `.claude/settings.json` is not; desktop "read-only folder" does not enforce Bash in local Code sessions | verified: Claude Code 2.1.330 strings ("Bash does **not** yet enforce it") |
| 12 | `denyWrite` takes precedence over `allowWrite`; precedence over `permissions.additionalDirectories` remains to be confirmed | verified: Claude Code 2.1.330 strings (`allowWrite`); `additionalDirectories` precedence is `assumption: spike` |

## Decision

1. **Awareness ships first (Slice 1, every host and harness).** A pure resolver (`scripts/lib/state-protection.ts`) collects the concrete single-writer `.blackhole/` state paths across the anchored campaign and live ADR-057 clone peers, evaluates active sandbox settings and environment posture (`kernel-protected`, `detect-only`, or `unavailable`), and surfaces an advisory `WARN` check (`D-SANDBOX-01`) in `scripts/doctor.ts` plus documentation in `src/references/blackhole-state.md`.
2. **Primary control on sandbox-capable hosts (Slice 3, gated on the spike).** Where the built-in OS sandbox can start, worker protection uses user/managed settings (`sandbox.enabled: true`, `allowUnsandboxedCommands: false`, concrete `sandbox.filesystem.denyWrite` paths for the single-writer state files, and matching `permissions.deny` rules of the form `Edit(//<absolute path>)`, which cover every tool that edits files) rather than a PreToolUse hook.
3. **One-day spike gates rollout (Slice 2, owner-present).** Before generating or recommending live enforcement fragments, a one-day spike verifies on the real multi-worktree layout: git operations on tracked `.blackhole/` state, `excludedCommands` compound-command safety, network allowlists (`gh`, `git push`, `bun`), `denyWrite` on missing files and precedence over `additionalDirectories`, and `$CLAUDE_CODE_SANDBOXED` propagation. If compound commands escape `excludedCommands`, fall back to Option B (split unsandboxed orchestrator / sandboxed worker processes) or Option C (`detect-only` fingerprinting).
4. **Zero PreToolUse hooks return (ADR-065 stands).** Hosts or harnesses where a kernel sandbox is unavailable (Cursor, Antigravity, Unharnessed, native Windows without `srt-win`, Linux without AppArmor userns) keep ADR-065's detect-and-recover posture and report `detect-only` or `unavailable` via `D-SANDBOX-01`.
5. **Owner-only boundary.** No agent writes managed settings, modifies `/etc/apparmor.d/`, or lowers `allowUnsandboxedCommands`.

## Alternatives Considered

| Option | Why not |
|---|---|
| Split processes now (unsandboxed orchestrator + sandboxed `claude -p` workers) | Cleanest isolation (no exempt writer), but rewrites the `Agent`/`Workflow` spawn model and loses in-session schemas and pacing hooks; kept as fallback if the spike disproves `excludedCommands` containment |
| `detect-only` fingerprinting everywhere (no kernel sandbox) | Works on all harnesses with zero owner setup, but only detects after the fact and a worker on disk can also rewrite local fingerprints; awareness ships from this idea, while enforcement stays Option A where supported |
| Hand-rolled `bwrap` or Landlock wrapper | Linux-only (no macOS Seatbelt coverage) and introduces a custom binary to maintain |
| Separate OS user for workers | Heavy per-host root provisioning |
| Restoring the PreToolUse Bash parser | Deleted by ADR-065; three security loops showed unmodeled spellings keep appearing |

## Consequences

- Every campaign on every host immediately gains visibility into which `.blackhole/` single-writer state files exist and whether they are `kernel-protected`, `detect-only`, or `unavailable` (`D-SANDBOX-01` in `scripts/doctor.ts`, advisory `WARN` only, never blocks).
- ADR-065's residual risk remains `detect-only` until the owner runs the one-day spike and installs the user/managed settings fragment (Slice 3).
- Unsupported harnesses and unconfigured hosts never silently claim protection: `D-SANDBOX-01` surfaces `detect-only` or `unavailable` explicitly.
- Follow-ups (deferred to owner-present execution after this ADR + Slice 1 land): (1) the one-day sandbox spike on the live layout, (2) Linux AppArmor userns profile if needed on the Linux host, and (3) Slice 3 CLI settings-fragment generator gated on spike pass.
