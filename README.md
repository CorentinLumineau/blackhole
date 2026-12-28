# Blackhole — Agent-Agnostic Backlog Auto-Solver

Blackhole takes an open issue backlog and drives it to zero, autonomously — one PR per issue,
reviewed, merged, looped — without running the same rigid pipeline on every issue regardless of
what it actually needs.

A **router agent** classifies each issue once and the orchestrator derives everything downstream
from that classification: whether it needs a full plan or just a rationale record, whether it
needs a design decision or an investigation first, how strictly Implement re-verifies behavior,
whether a human has to sign off before anything proceeds. A one-line fix and a genuine
architectural decision no longer pay the same cost.

**100% agent-agnostic**: state lives in a project-local `.blackhole/` ledger and markdown
instruction manuals — any agentic system can run the loop. Native, pre-compiled targets ship for
Claude Code, Cursor, Antigravity, and the `skills.sh` registry.

---

## Start here

| I want to... | Go to |
|---|---|
| Run the campaign right now | [Quickstart](#quickstart) below |
| Understand how routing decisions get made, and what workflows are covered | [Adaptive Routing](documentation/architecture/adaptive-routing.md) |
| See the repo layout, build pipeline, source-vs-generated boundary | [Architecture map](documentation/architecture.md) |
| Read the design rationale for the routing system | [ADR-004](documentation/decisions/ADR-004-adaptive-phase-routing.md) |
| Read what Blackhole is for and where it stops | [PHILOSOPHY.md](PHILOSOPHY.md) |
| Install on a specific platform | [Installation Paths](#-installation-paths) below |
| Contribute or run the build locally | [Development & Compilation](#-development--compilation) below |

---

## Quickstart

```bash
# Claude Code (optional: /goal run blackhole until empty, typed after the skill is loaded)
/blackhole:blackhole run

# Cursor (Multitask Mode)
@coordinator run the campaign
# Antigravity: the plugin registers no agents, so start the skill
/blackhole run

# Cursor — skill shorthand
/blackhole run

# Unharnessed
/skill:blackhole run

# Sync forge, show backlog dashboard, refresh the status page
# (bun run "$BLACKHOLE_PLUGIN_ROOT"/scripts/campaign-status.ts --html writes
#  .blackhole/.tmp/status.html; --json for the raw report)
@blackhole status
```

That's it. The coordinator bootstraps `.blackhole/` state, syncs your forge's open issues, spawns
a background orchestrator, and the loop runs until the backlog is empty — surfacing a chat gate
only when something is genuinely ambiguous or architecturally significant.

Full platform-specific setup: [Installation Paths](#-installation-paths).

### Multi-forge campaigns (GitHub, Gitea, GitLab)

Blackhole's forge adapter (ADR-027) supports three backends via their native CLIs:

| `config.json` `forge` | CLI | Auth setup |
|----------------------|-----|------------|
| `github` (default) | [`gh`](https://cli.github.com/) | `gh auth login` |
| `gitea` | [`gt`](https://gitea.com/gitea/cli) (Gitea's CLI, not Graphite's `gt`) | `gt auth login --host URL` |
| `gitlab` | [`glab`](https://gitlab.com/gitlab-org/cli) | `glab auth login` |

Set `"forge"` explicitly in `.blackhole/config.json`, or omit it to auto-detect from
`git remote get-url origin`. A mismatch between the configured `forge` and the detected origin
host **fails bootstrap loudly** — this prevents a `gh` session authenticated to github.com from
silently targeting a Gitea-hosted repo.

Run `bun run "$BLACKHOLE_PLUGIN_ROOT"/scripts/doctor.ts` from the campaign repo to verify the
configured backend's CLI is installed and authenticated (`bun run doctor` works in a blackhole
checkout only). In a checkout whose `.claude/` playbooks are newer than the installed plugin, it
also warns about every script those playbooks run that `$BLACKHOLE_PLUGIN_ROOT` lacks
(`D-SCRIPTS-01`): the plugin cache is version-keyed, so refresh the installed plugin before the
run hits `Module not found`. The same check warns when an install folder is untracked and
`$BLACKHOLE_PLUGIN_ROOT` is not an absolute path.

#### Running a checkout's own scripts (Claude Code)

The playbooks in a checkout's `.claude` run most scripts from the working directory (`bun run scripts/doctor.ts`): those are the
scripts of the branch that is checked out there, with or without a pin. The calls with `$BLACKHOLE_PLUGIN_ROOT` run the
installed plugin's scripts. To run a checkout's scripts there too, pin the root before Claude Code starts:

```bash
BLACKHOLE_PLUGIN_ROOT=/absolute/path/to/blackhole claude
```

- Set it for every start and every resume. A start without it goes back to the installed plugin.
- The path is absolute and names a checkout that no worker writes to. Never pin a review worktree or
  a branch of an outside author: the agents run its code.
- `env` in a `.claude/settings.json` or `.claude/settings.local.json` of the project wins over the variable you start with
  (seen with Claude Code 2.1.358). Do not set the root in your user settings, where it also applies to your other repositories.
- Sub-agents get the same root. When it lacks a script, Bun's error names the root and the script.
- Without a plugin and without a pin these calls stop with `blackhole plugin root unset`.

---

## What it actually does

```mermaid
flowchart LR
  Ingest[Reconcile forge issues] --> Route[Router: classify]
  Route --> Chain[Orchestrator: derive the right chain]
  Chain --> Implement[Isolated worktree, TDD]
  Implement --> Review[Audit review]
  Review --> Merge[Auto-merge + linkage]
  Merge --> Ingest
```

- **Adaptive, not fixed.** The router decides per-issue whether a design step, an investigation,
  external research, or none of those is needed — see [Adaptive Routing](documentation/architecture/adaptive-routing.md)
  for the full mechanics and the complete workflow-coverage table.
- **Parallel workers.** Non-overlapping issues run concurrently in isolated git worktrees.
- **TDD enforced** for the default execution mode; refactor and docs-only issues get their own
  matched discipline (zero-regression test-suite invariant, staleness/drift checks).
- **Plan-conformance gates.** Workers are blocked from editing outside their declared Touch-Paths
  or introducing undeclared schema drift.
- **PR hygiene.** Every PR carries `Closes #N`, is audited for AI-slop and security findings, and
  merges only when green.

---

## Human-in-the-loop, briefly

Two kinds of gate, by design: most routing flags act autonomously above a confidence threshold
and fall back to a cautious default below it — no round-trip needed for the common case.
Architectural decisions and genuine ambiguity always block on an async `AskQuestion`, resolved
whenever you next engage — never a live synchronous wait. You can also drop new requests or
corrections directly in chat at any time; they get triaged and filed as issues automatically.

Full detail: [Adaptive Routing § Human-in-the-loop](documentation/architecture/adaptive-routing.md#human-in-the-loop).

---

## 🚀 How to Run Natively on Each Agent

| Platform | Invoke command |
|----------|----------------|
| **Claude Code** | `/blackhole:blackhole run` (the skill is owner-invoked, so the model cannot load it from prose; `/goal run blackhole until empty` is an optional loop set after it) |
| **Cursor** | `@coordinator run the campaign` or `/blackhole run` |
| **Antigravity** | `/blackhole run` or `antigravity run /blackhole run` |
| **Unharnessed** | `/skill:blackhole run` (add `until empty` for a goal loop) or `/skill:blackhole status` |
| **skills.sh** | `npx skills add CorentinLumineau/blackhole --skill blackhole -y`, then attach `blackhole` |

See [AGENTS.md](AGENTS.md) and [.claude/CLAUDE.md](.claude/CLAUDE.md) for the agent roster and Claude-specific
triggers.

---

## 📦 Installation Paths

Installing Blackhole also ships the official [shadcn/ui skill](https://ui.shadcn.com/docs/skills)
(`skills/shadcn/`, pinned at `vendor/shadcn/`). Campaign workers load it for UI work when the
project has `components.json`; `DESIGN.md` stays authoritative — see
[the shadcn skill runbook](documentation/runbooks/shadcn-skill.md).

### Requirements

- [Bun](https://bun.sh): every campaign script runs on it (CI runs 1.4.5; older versions are not tested).
- git, and the forge CLI of your repository signed in ([Multi-forge campaigns](#multi-forge-campaigns-github-gitea-gitlab)).

### Cursor
Run at the root of your repository. It copies the built `.cursor/` bundle, scripts included, and also works when your repository already tracks a `.cursor/` folder (only same-named files are overwritten):
```bash
tmp=$(mktemp -d) &&
git clone --depth 1 https://github.com/CorentinLumineau/blackhole "$tmp" &&
rm -f "$tmp/.cursor/rules/release-milestone-governance.mdc" &&
mkdir -p .cursor &&
cp -R "$tmp"/.cursor/{agents,rules,skills,scripts,templates,hooks,schemas} .cursor/ &&
{ [ -e .cursor/package.json ] && ! grep -q '"name": "blackhole"' .cursor/package.json || cp "$tmp/package.json" .cursor/; } &&
rm -rf "$tmp"
```
For the optional resume doorbell and worker-JSON validation, merge `.cursor/templates/hooks/subagent-stop-validate.json`, then `subagent-stop-resume.json`, into `.cursor/hooks.json` (order and example: `.cursor/templates/hooks/README.md`).

Check `git diff .cursor` after copying. Run the same commands again to update; files removed upstream stay behind. A `.cursor/package.json` of your own is left alone, and the reported plugin version is then not Blackhole's.

The installed folder is untracked, so worktrees do not have it: commit `.cursor/`, or run this at the repository root before starting the agent:

```bash
export BLACKHOLE_PLUGIN_ROOT="$PWD/.cursor"
```

Cursor auto-discovers `.cursor/agents/`, `.cursor/rules/` and `.cursor/skills/`. A `.cursor` git submodule of this repository loads root files whose commands do not resolve: remove it (`git submodule deinit -f .cursor && git rm -f .cursor`) and copy instead.

Cursor Cloud Agents on **this** repository clone Mercure and Blackhole from GitHub (never a
stale marketplace cache) via `scripts/cloud-agent-plugins.sh`. See
[Cloud Agent plugins](documentation/runbooks/cloud-agent-plugins.md).

### Claude Code (marketplace)
```bash
/plugin marketplace add https://github.com/CorentinLumineau/blackhole
/plugin install blackhole@blackhole-marketplace
```
`.claude-plugin/marketplace.json` is the catalog the first command reads; its `source` resolves
to the committed `plugins/blackhole-claude/` bundle, which is what gets installed (ADR-009).
Both trees are committed, so no local build is needed to install.

**Updating**: the plugin cache is keyed by version, so an installed copy keeps its old hooks (including the blocking PreToolUse guards removed in v0.37.3, ADR-065) until you run `/plugin marketplace update`, then reinstall `blackhole`. Alternatively clear `~/.claude/plugins/cache`, restart Claude Code and reinstall.

**Attribution**: blank Claude Code's `attribution` setting for the repo you run a campaign in, with `{"attribution":{"commit":"","pr":"","sessionUrl":false}}` in its `.claude/settings.local.json` or your `~/.claude/settings.json` (`"attribution": false` does the same on Claude Code v2.1.281 and later; an earlier version skips the whole file that holds it). Under the default, the harness tells every session to add `Co-Authored-By: Claude`, `Generated with Claude Code` and, from a cloud or Remote Control session, a `Claude-Session` link; a plugin cannot turn that off, and the review gate blocks a PR that carries them (`V-GITATTR-01`), so each fix round would re-add the line and be blocked again. `bun run doctor` warns until it is blank (`D-ATTRIB-01`). The campaign never writes your settings to do this: the setting is yours, so the doctor reports and you decide.

**Windows note**: the Claude `SessionStart` hook exports `BLACKHOLE_PLUGIN_ROOT` (and prepends `${BUN_INSTALL:-$HOME/.bun}/bin` to `PATH` when bun is installed there but missing from `PATH`) via `$CLAUDE_ENV_FILE` using POSIX shell syntax; on native Windows without bash, set `BLACKHOLE_PLUGIN_ROOT` in your environment.

### skills.sh registry
```bash
npx skills add CorentinLumineau/blackhole --skill blackhole -y
```
Project-scoped by default; add `-g`/`--global` for a user-level install, then export `BLACKHOLE_PLUGIN_ROOT="$HOME/.agents/skills/blackhole"` in your shell profile (the skill's commands default to the project path). A project-scoped install is untracked, so worktrees do not have it: commit `.agents/skills/blackhole/`, or run `export BLACKHOLE_PLUGIN_ROOT="$PWD/.agents/skills/blackhole"` at the repository root before starting the agent.

The repo slug and skill
id are both `blackhole` — always pass `--skill blackhole` explicitly. Version pinning via
`@X.Y.Z` on the repo slug is not supported by the current CLI; check out a release tag instead.

### Antigravity / Gemini
`plugins/blackhole/` (redistributable plugin bundle — co-located `plugin.json` + `skills/` +
`rules/`, no `agents/` per the Antigravity plugin schema; the role prompts ship as
`skills/blackhole/references/agents/<role>.md`, passed to each spawn) is committed in-repo, so a fresh clone
installs with no build step:
```bash
git clone https://github.com/CorentinLumineau/blackhole
ln -s /path/to/blackhole/plugins/blackhole ~/.gemini/config/plugins/blackhole
```
On Windows (PowerShell), create a directory junction instead of `ln -s` (or copy the directory when symlinks are unavailable):
```powershell
New-Item -ItemType Junction -Path "$HOME\.gemini\config\plugins\blackhole" -Target "C:\path\to\blackhole\plugins\blackhole"
```
Maintainers: after editing `src/`, run `bun run build` and commit the changed outputs — the same
flagless build also refreshes `.agents/build/` (workspace customization — 9 agent prompts, rules,
skills; see [AGENTS.md](AGENTS.md) for the roster) and the `.gemini-plugin/` root manifest. Every
git-tracked target is regenerated by plain `bun run build` (tracked ⇒ built by default);
`--gemini` is a deprecated no-op alias kept for one release. `.gemini-plugin/` sits outside the
symlink target above and is a maintainer-surface manifest, not part of the install (ADR-038).

### Unharnessed
Unharnessed discovers skills in `~/.agents/skills/`, `~/.unharnessed/skills/` and a workspace's
`.agents/skills/` / `.unharnessed/skills/`. Its workers are headless `unharnessed -p` child
sessions that need the agent files and scripts beside the skill, so link a full clone rather than
the skills.sh copy:
```bash
git clone https://github.com/CorentinLumineau/blackhole ~/src/blackhole
mkdir -p ~/.agents/skills && ln -s ~/src/blackhole ~/.agents/skills/blackhole
export BLACKHOLE_PLUGIN_ROOT="$HOME/.agents/skills/blackhole"   # add to your shell profile
```
Requires `bun` and `unharnessed` on `PATH` (or `UNHARNESSED_BIN`). The skill is owner-invoked
(`disable-model-invocation`), so start it with `/skill:blackhole run`; `run-context.ts` detects
the host and routes Pattern C with fan-out through `scripts/unharnessed-worker.ts`
([claude-code-native.md § Unharnessed](src/references/claude-code-native.md#unharnessed)).
`bun run install:verify` reports the install on its **Unharnessed** row. Update with `git -C
~/src/blackhole pull`.

### Ended install paths
The Codex CLI plugin, Pi package, agent-plugins.org bundle and minimal harness ship no further
updates. v1.18.0 is the last release that has them
([ADR-144](documentation/decisions/ADR-144-remove-pi-minimal-agent-plugins-and-codex-targets.md)).

---

## 💻 Development & Compilation

Campaign source lives under `src/`; the official shadcn skill is vendored at `vendor/shadcn/`.
Every platform tree below those inputs is a `bun run build` output, never hand-edited.

`bun run build` also emits `plugins/blackhole-claude/` — the isolated Claude Code marketplace
bundle (ADR-009): a co-located `.claude-plugin/plugin.json` + `agents/` + `skills/` + `rules/` +
`templates/`, compiled the same way as the Antigravity `plugins/blackhole/` bundle above but
shipping `agents/` (Claude marketplace plugins ship the 9 campaign agents; Gemini's AC4
no-agents rule is platform-schema-scoped only). `.claude-plugin/marketplace.json`'s `source`
points at this bundle, not the repo root, so repo-root `.claude/` is now free for
maintainer-only, auto-discovered content that never reaches consumers.

```bash
bun run build            # regenerates every git-tracked target: Cursor, Claude, skills.sh,
                          # Antigravity/Gemini — tracked ⇒ built by default; --gemini/--all
                          # are deprecated no-op aliases kept for one release
bun test
bun run verify           # structural + V-code checks across all built targets
bun run typecheck        # strict type check of scripts/ (needs `bun install`)
bun run doctor            # campaign bootstrap preflight
bun run install:verify   # read-only workstation install audit (Cursor/Claude/Gemini/skills.sh/Unharnessed)
```

| Layer | Path(s) | Role |
|-------|---------|------|
| Source | `src/` | Edit here — the only edit surface |
| Build outputs | `.cursor/`, `.claude/`, `skills/`, `.agents/build/`, `plugins/` | Generated — `bun run build`, never hand-edit |
| Claude marketplace bundle | `plugins/blackhole-claude/` | Isolated, redistributable Claude Code plugin — ships `agents/` unlike the Gemini bundle (ADR-009); `marketplace.json` `source` points here |
| Maintainer-only Claude content | `.claude/` (repo root) | Auto-discovered locally, never redistributed — freed up by the bundle split (ADR-009, issue #262) |
| Campaign runtime | `.blackhole/` (`queue.json`, `findings-ledger.json`, `config.json`, `plans/`) | Live state, sole protocol SSOT; bootstrap adds `.blackhole/*` to `.git/info/exclude` when no rule ignores it and nothing under it is tracked, and removes that line once it is tracked |
| Ephemeral handoff | `.agents/orchestrator/`, `.agents/worker_*/` | Per-session, gitignored, not protocol state |

Full repository map and build-pipeline diagram: [documentation/architecture.md](documentation/architecture.md).

Optional pre-commit build hook: `bash scripts/install-hook.sh`

### Optional pre-push check

`sh scripts/setup-git-hooks.sh` sets `core.hooksPath` to `.githooks` for this clone and all its worktrees. Nothing is on before
you run it. Turn it off with `git config --local --unset core.hooksPath`.

> [!WARNING]
> With this setting git runs every hook in the `.githooks/` of the branch that is checked out, not only the ones you have read.
> Do not opt in on a clone where you check out branches of people you do not trust.

On each push, `.githooks/pre-push` asks the remote for its branches, and looks at the pushed commits that none of them has:

| Check | The push is refused when | It says `NOT RUN` and lets the push go when |
|---|---|---|
| Secret scan (`scripts/gitleaks-scan.sh --revs`) | a commit holds a secret, even one that a later commit deletes; a commit adds or changes a gitleaks allowlist file; or the scan could not run | the repository has no such script |
| `typecheck` script of `package.json`, with the package manager the lockfile names | it fails | the pushed commit is not checked out, the tree has uncommitted or untracked files, dependencies are not installed, or there is no such script, lockfile or package manager |

`NOT RUN` means unchecked, not passed. A push without new commits, or whose commits change no file, passes without a message.
`git push --no-verify` skips the hook; that is a decision for the person who pushes.

- **Needs**: git 2.36 or newer, Linux x64 or macOS arm64, and access to github.com, from where the pinned scanner is downloaded on each
  push that changes files. Where one of them is missing, those pushes are refused, so do not opt in there.
- **Also refused**: a pushed ref that is not a commit, a commit that touches a file whose name ends with a backslash (gitleaks cannot read
  it), and a push URL that an `insteadOf` rule reads from another place.
- **Not checked**: a checkout without `.githooks/`, a push started from inside `.git`, and one that names the repository with
  `git --git-dir` from another directory push with no check and no message. Commit and tag messages, UTF-16 text, and the paths that the default ruleset of gitleaks allows (lockfiles, images) are not scanned.
- **Campaign pushes** on such a clone run the hook too. A recovered push (`scripts/push-recovered.ts`) is then scanned twice, and one that
  fails the typecheck is reported as `push-failed`. Git commands of a campaign end after two minutes, checks included.
- **Setup refuses**, and changes nothing, when another hooks path is set or a hook in `.git/hooks` is active, because that hook would stop
  running. For the same reason it excludes the pre-commit hook above. A hooks path that a git config include sets only for other branches is
  not seen, and is overridden.
- **In another repository**: copy `.githooks/pre-push`, `scripts/setup-git-hooks.sh` and `scripts/gitleaks-scan.sh` together, and keep the
  first two executable.

---

## Maintainer: Creating a release

Automated every-10-merged-PR cadence (on by default; owner kill switch `RELEASE_CADENCE_ENABLED=false`) is documented in
[documentation/runbooks/release-cadence.md](documentation/runbooks/release-cadence.md). Agents must
not set that variable or the optional `CLAUDE_CODE_OAUTH_TOKEN` secret.

There is no manual release path. The cron cuts at the threshold; a hotfix lands as an `immediate`
commit, then a forced cut (see the
[`release skill`](.claude/skills/prj-create-release/SKILL.md)):

```bash
gh workflow run release-cadence.yml --ref main -f force=true
gh release view vX.Y.Z
```

`.github/workflows/release.yml` is the sole GitHub Release publisher. Blocked: manual
`gh release create`, retagging/force-pushing without explicit approval.
