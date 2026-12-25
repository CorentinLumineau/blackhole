# Blackhole — Agent Roster & Quick Start

Quick reference for invoking the backlog campaign across agent platforms.

Campaign protocol state (queue, ledger, plans) lives only under `.blackhole/` — see [blackhole-state.md](.cursor/skills/blackhole/references/blackhole-state.md).

## Work claims (all agents)

Claim, skip, `Closes #N`, and abandon rules live in the monorepo skill
[work-state-machine](https://github.com/CorentinLumineau/monorepo/blob/main/tools/bots/skills/work-state-machine/SKILL.md)
(section Work claims). Do not restate them here. `.github/workflows/agent-claim.yml` enforces the
same rules on this repo (label from branch prefix, fail a lane PR without `Closes #N`).
`claimIssue` skips an issue that already has an open linked PR.

## Checks

Narrow local command per change type; CI runs the full suites. Durations measured once through `with-test-lock`, lock wait excluded. What `pr-lint` enforces: [pr-lint.yml](.github/workflows/pr-lint.yml).

| Change type | Narrow command | Duration |
|---|---|---|
| `.ts` script or lib | `bun test <file>` | <1 s |
| Build source (`src/`, hooks, templates) | `bun run build` | ~1 s |
| `documentation/` index | `bun run scripts/generate-doc-index.ts --check` | <1 s |
| Whole repo (`bun run verify`, full `bun test`) | push, read CI | CI only |
| PR body | closing keyword (`V-GIT-01`) | n/a |

## Triggers

| Command | Action |
|---------|--------|
| `/blackhole run` | Start or resume the campaign loop |
| `@blackhole status` | Sync forge, show queue dashboard, refresh the status page (`bun run "$BLACKHOLE_PLUGIN_ROOT"/scripts/campaign-status.ts --json` / `--html`, [status-page.md](.cursor/skills/blackhole/references/status-page.md)) |
| `@coordinator run the campaign` | Multitask Mode entry (Cursor, Gemini) |
| `/blackhole:blackhole run` | Claude Code entry (the skill is owner-invoked, so prose cannot load it) |
| `/goal run blackhole until empty` | Optional native loop (Claude Code), set after the skill is loaded |
| `/skill:blackhole run` | Unharnessed entry (Pattern C, workers via `scripts/unharnessed-worker.ts`; `run until empty` creates the goal loop) |

## Skill namespace

**`blackhole`** — modes: `run`, `catchup`, `status`, `handle`, `plan`, `implement`, `review`, `hunt [kind]`, `stop`, `decide`, `campaign-audit`

Skill entry: [`SKILL.md`](SKILL.md) (skills.sh) or [`.cursor/skills/blackhole/SKILL.md`](.cursor/skills/blackhole/SKILL.md) (Cursor).

The plugin also ships the official **shadcn** skill (`skills/shadcn/`, vendored
at `vendor/shadcn/`) for UI work in projects that have `components.json`. Policy:
[`src/references/shadcn-skill.md`](src/references/shadcn-skill.md).

## Opportunistic hygiene (always on)

Warnings, misconfiguration, and log / console / runner noise are never dropped:
**file a forge issue at minimum**, and **fix in the same pass when reasonably possible**.
SSOT: [`.cursor/rules/opportunistic-fix.mdc`](.cursor/rules/opportunistic-fix.mdc) (`alwaysApply`).
Claude Code companion: [`.claude/rules/opportunistic-fix.md`](.claude/rules/opportunistic-fix.md).
Yields to Blackhole never-drop / V-HUNT — do not duplicate those policies, and do not treat
this duty as a license to run the full suite locally.

## Plugin agnosticism & product principles

Binding owner rulings live in [`documentation/reference/product-principles.md`](documentation/reference/product-principles.md)
and are enforced by `reviewer` (`V-RULE-01`, BLOCK). Before planning or opening a PR, verify that
shipped plugin code, schemas, defaults, and `src/` references stay 100% generic across every
developer, team, and repository (`R-008`): never hardcode owner logins, repository slugs, per-repo
default overrides (such as `SESSION_PILOT_REPOS`, `#3151`/`#3207`), or setup-specific profile or
domain names (`perso` / `pro` / `hybride`, `#3155`, `#3163`). Every repository receives the same
default; repo-specific choices belong only in the consumer's `.blackhole/config.json`.

## Agent roster

| Agent | Role | Trigger |
|-------|------|---------|
| `coordinator` | User intake, blocker routing, Multitask Mode entry | Multitask Mode entry point (Pattern B); manages the background orchestrator and triages chat feedback |
| `orchestrator` | Five-phase loop, worker scheduling, forge sync | Spawned by `coordinator` (or the native `/goal` loop) to run Handle → Plan → Implement → Review → Loop |
| `router` | Issue classification into the `route{}` object (ADR-004) | Spawned by Handle immediately after Dedup (initial pass); re-invoked at re-route checkpoints `clarify-resolved`, `research-landed`, `investigation-landed` |
| `planner` | Touch-paths, plan artifacts | Spawned by the orchestrator's Plan phase for a routed, unblocked issue |
| `implementer` | TDD implementation in isolated worktrees | Spawned by the orchestrator's Implement phase against an approved plan |
| `reviewer` | PR quality and plan-conformance audit | Spawned by the orchestrator's Review phase against an open PR |
| `investigator` | Evidence-gathering for router re-route checkpoints | Handle spawns `investigator` for `research` when `route.needs_research`, or `investigate` when `route.needs_investigation` |
| `hunter` | Read-only kaizen improvement scanner (ADR-006) | Spawned for one hunt wave of one kind (`quickwins`, `best-practices`, `coverage`, `refactor`, `bug`, `retrospective`, `parity`, `ux-coherence`, `docs`, `backlog`, `ci`, `deps`, `perf`) per spawn during a kaizen campaign |
| `auditor` | Read-only dimension audit of a claimed `[audit]` issue; writes a report and `findings.json` into the audited repo and opens a DRAFT docs PR there (never merged) | Spawned by the orchestrator in place of plan/implement for an issue the audit-route predicate (`scripts/audit-route.ts route`) routes to `audit` (`audit-route.md`) |

## Cloud Agent plugins

Cursor Cloud VMs on this repo install Mercure and Blackhole from GitHub (not the marketplace
cache) via `scripts/cloud-agent-plugins.sh`, driven by `.cursor/environment.json` (`install` +
`start`). Edit the SSOT at `templates/cursor-cloud/`, then `bun run build`. Runbook:
[`documentation/runbooks/cloud-agent-plugins.md`](documentation/runbooks/cloud-agent-plugins.md).

## Installation

See [README.md](README.md#-installation-paths) for Cursor submodule, Claude marketplace, and skills.sh setup.

## Maintainer — releases & milestones

The every-10-merged-PR cadence is the default release path ([ADR-060](documentation/decisions/ADR-060-cadence-primary-release-policy.md)); there is no manual release path (ADR-063). Each semver milestone (`v0.4.1`, `v0.4.2`, …) is closed **only** after its matching release is published; a hotfix lands as an `immediate` commit plus a forced cut, per [`.claude/skills/prj-create-release/SKILL.md`](.claude/skills/prj-create-release/SKILL.md). Project rule: [`.github/rules/release-milestone-governance.mdc`](.github/rules/release-milestone-governance.mdc). Cadence runbook (owner-gated): [documentation/runbooks/release-cadence.md](documentation/runbooks/release-cadence.md) — do not set `RELEASE_CADENCE_ENABLED` or `CLAUDE_CODE_OAUTH_TOKEN`.

## Maintainer — upstream sync

Periodically review new mercure plugin releases and decide what, if anything, blackhole should adopt via [`.claude/skills/prj-mercure-sync/SKILL.md`](.claude/skills/prj-mercure-sync/SKILL.md). Every candidate is filtered through blackhole's own Adoption Lens (autonomous, single-skill-many-modes, agent-agnostic) before it can be filed as a `[Upstream]` issue — mercure is a source of ideas, never a template to copy. Living tracking doc: [`documentation/audits/mercure-sync.md`](documentation/audits/mercure-sync.md).
