---
type: adr
summary: "A pin is BLACKHOLE_PLUGIN_ROOT set before Claude Code starts, and the SessionStart hook always exports it, so it survives a resume; the build writes the root into the plugin-root calls of the checkout's own .claude playbooks, so a missing script is reported with its root; a registry of pinned clones and a bun shell function are rejected"
status: accepted
review_trigger: "on unattended runs on a pinned checkout becoming the normal case, or on a change to how Claude Code reads CLAUDE_ENV_FILE"
created: 2026-12-29
last_updated: 2026-12-29
related:
  - documentation/decisions/ADR-030-plugin-cache-version-bump-gate.md
---

# ADR-149: A pinned plugin root survives a resume

## Status

accepted. The design was approved on 2026-12-28 by the Chief of Staff under the owner's standing delegation; the owner did not answer personally.

## Context

Blackhole also runs on its own repository. The playbooks of the checkout then ask for scripts that the installed plugin may not have yet, or has in an older version. A run on 2026-12-28 failed with `Module not found "scripts/issue-text.ts"`, and nothing said which directory was searched.

A run can be pinned to a checkout: `BLACKHOLE_PLUGIN_ROOT` is set before Claude Code starts. The SessionStart hook then wrote nothing. Every Bash call runs the session's env file first, so an export left there by an earlier start of the same session won over the pin.

## Decision

1. The hook always exports the root the start was given: the pin when there is one, else the installed root.
2. The build of the checkout's `.claude` tree writes the quoted root into the script path of the calls that run in the plugin root. Bun prints that path when the script is missing. `--cwd` stays, because without it Bun runs a `bunfig.toml` preload of the working directory. The sources, the calls without a root and the trees for the other tools do not change.
3. The hook and the build never derive the root from the working directory, the branch, the origin or the package name. A pin is a value somebody set in the environment of Claude Code.
4. A script missing under the root is reported. No copy from another directory runs in its place.

## Alternatives Considered

- **A registry of pinned clones, with a snapshot of the scripts for each.** The strongest alternative: one line per clone works without a launcher variable, also for a scheduled task that has no place for one. Rejected for now, because it adds state, a cache and rules for its age to answer two criteria that need none of them. It is the better model if unattended runs on a pinned checkout become the normal case.
- **A `bun` shell function that explains a missing script.** Rejected. It sits in every shell of every user. In probes it left background processes running and lost variables in PowerShell. It also reaches a run only after a plugin update.
- **Finding out from the working directory that Blackhole runs on itself.** Rejected. A pull request branch and a worker's worktree look the same as the checkout.

## Consequences

- A pinned run needs the variable at every start and every resume. A start without it goes back to the installed plugin.
- An older script that still exists under an unpinned root runs without a warning.
- A committed `.claude/settings.json` can set the root in a folder the user trusts, and that file travels with a branch. It could already declare hooks that run any command, so this gives it no new power.
- The calls without a root, about 370 in the playbooks, still run the scripts of the working directory, so those of the branch checked out there. A pin does not cover them.
- zsh and macOS are not tested yet. The first pinned run there has to confirm the hook.
