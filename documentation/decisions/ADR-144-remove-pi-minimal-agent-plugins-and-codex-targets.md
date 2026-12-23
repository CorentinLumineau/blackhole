---
type: adr
summary: "The Codex CLI, Pi, agent-plugins.org and minimal-harness distribution targets are removed; blackhole ships Claude Code, Cursor, Antigravity/Gemini and the skills.sh registry; v1.18.0 is the last release that has the removed install paths"
status: accepted
review_trigger: "on a request to distribute blackhole to a host that no shipped target serves"
created: 2026-12-23
last_updated: 2026-12-23
related:
  - documentation/decisions/ADR-025-agent-plugins-skills-only-shell.md
  - documentation/decisions/ADR-038-unknown-build-tree-dispositions.md
  - scripts/lib/build/paths.ts
---

# ADR-144: Remove the Pi, minimal, agent-plugins and Codex targets

## Status

accepted. The owner approved removing all four.

## Context

Each committed target tree is a generated copy of `src/` that every source change rewrites and every review carries, with its own manifest, shape validator and V-code.

## Decision

1. The build no longer emits, and the repository no longer tracks, these install paths:
   - Codex CLI: `codex-marketplace.json`, `.codex-plugin/`, `codex-skills/`, `codex-agents/`
   - Pi package: `plugins/blackhole-pi/`
   - agent-plugins.org bundle: `plugins/blackhole-agent-plugins/`
   - minimal harness: `plugins/blackhole-minimal/`
2. Claude Code, Cursor, Antigravity/Gemini and the skills.sh registry stay.
3. Runtime support for running under, or beside, another tool is not a distribution target and stays: the `--host pi` and `--host generic` run contexts, and `codex` lane and holder names in peer campaigns.

This supersedes ADR-025 and replaces the D3 disposition of ADR-038.

## Alternatives Considered

- **Keep them and stop verifying them.** Rejected: an unverified tree ships drift to whoever installs it.
- **Generate them at release time only.** Rejected: the Codex marketplace resolves the repository itself, and the build and validator code would remain.

## Consequences

- A user of a removed path has no updates after v1.18.0. To stay on Pi, minimal or agent-plugins, pin the tag v1.18.0. A Codex user must also add `"ref": "v1.18.0"` to the plugin source in the marketplace file, which names no version; to keep receiving releases, install through Claude Code, Cursor, Antigravity or skills.sh.
- A Codex marketplace added from the default branch stops resolving once this merges.
- `--no-codex` is no longer a recognised flag of `scripts/build.ts`; like any unknown argument it is ignored.
